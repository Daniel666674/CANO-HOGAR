"use server";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { assistantConvs, assistantEvents, assistantPending, assistantRules, users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { handleIncoming } from "@/lib/sofia/agent";
import { sendText, whatsappConfigured } from "@/lib/sofia/whatsapp";
import { getAllSettings, saveGroup, saveSettings, SettingError } from "@/lib/settings";
import { baseUrl } from "@/lib/whatsapp";
import { buildDigest, buildUrgent, deliver } from "@/lib/sofia/notices";
import { cancelWatch } from "@/lib/sofia/watches";
import { activeSize, cleanRule, RuleError, TOTAL_MAX } from "@/lib/sofia/rules";
import { msg } from "@/lib/params";

/** Only paths inside the Sofía page are valid places to come back to. */
const backOf = (f: FormData, fallback = "/sofia") => {
  const b = String(f.get("back") ?? "");
  return b.startsWith("/sofia") && !b.startsWith("//") ? b : fallback;
};
const isWhatsapp = (conv: string) => /^\d{8,15}$/.test(conv);
const convPath = (conv: string) => `/sofia?tab=conversaciones&c=${encodeURIComponent(conv)}`;

export async function simulate(formData: FormData) {
  const me = await requireAdmin();
  const userId = Number(formData.get("userId")) || me.id;
  const text = String(formData.get("text") ?? "").trim().slice(0, 1000);
  const dryRun = formData.get("real") !== "on";
  const conv = `sim:${userId}`;
  const back = `/sofia?tab=simulador&u=${userId}`;
  if (!text) redirect(back);
  if (!dryRun && userId !== me.id) redirect(msg(back, "error", "Para guardar de verdad, simula con tu propio usuario. Como otra persona, solo en modo ensayo."));
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role, locationId: users.locationId, active: users.active }).from(users).where(eq(users.id, userId));
  if (!u?.active) redirect(msg("/sofia?tab=simulador", "error", "Ese usuario no está activo."));
  after(() => handleIncoming({ conv, channel: "simulador", user: { id: u.id, name: u.name, role: u.role, locationId: u.locationId }, text, dryRun }));
  redirect(back);
}

/** Deletes a simulator conversation (test chats only; real WhatsApp history is never deleted). */
export async function clearSimulation(formData: FormData) {
  await requireAdmin();
  const conv = String(formData.get("conv") ?? "");
  if (!conv.startsWith("sim:")) redirect(msg("/sofia?tab=simulador", "error", "Solo se borran conversaciones del simulador."));
  await db.update(assistantPending).set({ status: "cancelled", decidedAt: new Date() }).where(and(eq(assistantPending.conv, conv), eq(assistantPending.status, "pending")));
  await db.delete(assistantPending).where(eq(assistantPending.conv, conv));
  await db.delete(assistantEvents).where(eq(assistantEvents.conv, conv));
  redirect(msg(`/sofia?tab=simulador&u=${conv.slice(4)}`, "ok", "Conversación de prueba borrada."));
}

/** An administrator takes a conversation: Sofía stays quiet there until it is handed back. */
export async function takeOver(formData: FormData) {
  const me = await requireAdmin();
  const conv = String(formData.get("conv") ?? "");
  const human = formData.get("human") === "1";
  await db.insert(assistantConvs).values({ conv, human, takenBy: human ? me.id : null, takenAt: human ? new Date() : null })
    .onConflictDoUpdate({ target: assistantConvs.conv, set: { human, takenBy: human ? me.id : null, takenAt: human ? new Date() : null } });
  revalidatePath("/sofia");
  redirect(msg(backOf(formData, convPath(conv)), "ok", human ? "Tomaste la conversación: Sofía no responde ahí hasta que se la devuelvas." : "Conversación devuelta a Sofía."));
}

/** Sends a message written by an administrator to the person (WhatsApp) and keeps it in the log. */
export async function sendHuman(formData: FormData) {
  const me = await requireAdmin();
  const conv = String(formData.get("conv") ?? "");
  const text = String(formData.get("text") ?? "").trim().slice(0, 3000);
  const back = backOf(formData, convPath(conv));
  if (!text) redirect(back);
  const [lastIn] = await db.select({ at: assistantEvents.createdAt, userId: assistantEvents.userId }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, conv), eq(assistantEvents.type, "in"))).orderBy(desc(assistantEvents.id)).limit(1);
  if (!lastIn) redirect(msg(back, "error", "Esa conversación no existe."));
  const runId = crypto.randomUUID();
  const base = { runId, conv, userId: lastIn.userId, channel: isWhatsapp(conv) ? "whatsapp" : "simulador" };
  if (isWhatsapp(conv)) {
    if (Date.now() - lastIn.at.getTime() > 24 * 3600e3) {
      redirect(msg(back, "error", "Pasaron más de 24 horas desde su último mensaje: WhatsApp no deja escribirle primero sin una plantilla aprobada. Pídele que te escriba."));
    }
    if (!whatsappConfigured()) redirect(msg(back, "error", "WhatsApp aún no está conectado."));
    const first = me.name.split(" ")[0];
    try {
      await sendText(conv, `👤 *${first}:* ${text}`);
    } catch (e) {
      await db.insert(assistantEvents).values({ ...base, type: "error", text: `No se pudo enviar el mensaje de ${me.name}: ${(e as Error).message}`.slice(0, 500) });
      redirect(msg(back, "error", "WhatsApp no aceptó el mensaje. Revisa la conexión en Ajustes."));
    }
  }
  await db.insert(assistantEvents).values([
    { ...base, type: "out", text, data: { humano: me.name, por: me.id } },
    { ...base, type: "done", text: null },
  ]);
  if (formData.get("keep") === "on") {
    await db.insert(assistantConvs).values({ conv, human: true, takenBy: me.id, takenAt: new Date() })
      .onConflictDoUpdate({ target: assistantConvs.conv, set: { human: true, takenBy: me.id, takenAt: new Date() } });
  }
  revalidatePath("/sofia");
  redirect(back);
}

/** 👍 / 👎 on a reply, with an optional note: the record of what to improve. */
export async function rate(formData: FormData) {
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  const v = Number(formData.get("v"));
  const note = String(formData.get("note") ?? "").trim().slice(0, 300) || null;
  await db.update(assistantEvents).set(v === 0 ? { rating: null, ratingNote: null, ratedBy: null } : { rating: v > 0 ? 1 : -1, ratingNote: note, ratedBy: me.id })
    .where(and(eq(assistantEvents.id, id), eq(assistantEvents.type, "out")));
  revalidatePath("/sofia");
  redirect(backOf(formData));
}

/** Turns WhatsApp access to Sofía on or off for one person (their number stays registered). */
export async function toggleUser(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const on = formData.get("on") === "1";
  await db.update(users).set({ sofiaEnabled: on }).where(eq(users.id, id));
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=equipo", "ok", on ? "Acceso a Sofía activado." : "Acceso a Sofía pausado para esa persona."));
}

/** Cancels a change that is still waiting for "sí". */
export async function cancelProposal(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  await db.update(assistantPending).set({ status: "cancelled", result: "Cancelado desde el panel", decidedAt: new Date() })
    .where(and(eq(assistantPending.id, id), eq(assistantPending.status, "pending")));
  revalidatePath("/sofia");
  redirect(msg(backOf(formData, "/sofia?tab=cambios"), "ok", "Cambio cancelado: no se guardará."));
}

/** Cancels a reminder or watch someone asked Sofía for. */
export async function cancelWatchAction(formData: FormData) {
  await requireAdmin();
  await cancelWatch(Number(formData.get("id")));
  revalidatePath("/sofia");
  redirect(msg(backOf(formData, "/sofia?tab=avisos"), "ok", "Aviso cancelado: no saldrá."));
}

export async function saveSofiaSettings(formData: FormData) {
  const me = await requireAdmin();
  let n = 0;
  try { n = await saveGroup("sofia", formData, me.id); }
  catch (e) { if (e instanceof SettingError) redirect(msg("/sofia?tab=ajustes", "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg("/sofia?tab=ajustes", "ok", n === 0 ? "No había cambios para guardar." : `${n} ${n === 1 ? "ajuste guardado" : "ajustes guardados"}.`));
}

/** Pause / resume button on the panel. */
export async function setPaused(formData: FormData) {
  const me = await requireAdmin();
  const on = formData.get("on") === "1";
  await saveSettings({ sofia_enabled: on }, me.id);
  revalidatePath("/", "layout");
  redirect(msg(backOf(formData), "ok", on ? "Sofía volvió a responder." : "Sofía en pausa: los mensajes quedan en Conversaciones para responderlos a mano."));
}

/* ───────────── Avisos ───────────── */

export async function saveNoticeSettings(formData: FormData) {
  const me = await requireAdmin();
  let n = 0;
  try { n = await saveGroup("sofia_avisos", formData, me.id); }
  catch (e) { if (e instanceof SettingError) redirect(msg("/sofia?tab=avisos", "error", e.message)); throw e; }
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=avisos", "ok", n === 0 ? "No había cambios para guardar." : `${n} ${n === 1 ? "ajuste guardado" : "ajustes guardados"}.`));
}

export async function savePilotSettings(formData: FormData) {
  const me = await requireAdmin();
  let n = 0;
  try { n = await saveGroup("sofia_piloto", formData, me.id); }
  catch (e) { if (e instanceof SettingError) redirect(msg("/sofia?tab=avisos", "error", e.message)); throw e; }
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=avisos", "ok", n === 0 ? "No había cambios para guardar." : `${n} ${n === 1 ? "ajuste guardado" : "ajustes guardados"}.`));
}

/** Morning summary / urgent alerts on or off for one person. */
export async function toggleNotice(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const on = formData.get("on") === "1";
  const f = formData.get("field");
  const field = f === "alerts" ? { sofiaAlerts: on } : f === "autopilot" ? { sofiaAutopilot: on } : { sofiaDigest: on };
  await db.update(users).set(field).where(eq(users.id, id));
  revalidatePath("/sofia");
  redirect(backOf(formData, "/sofia?tab=avisos"));
}

/** Sends the summary (or the pending urgent alerts) to one person right now, for real. */
export async function sendNoticeNow(formData: FormData) {
  await requireAdmin();
  const id = Number(formData.get("id"));
  const kind = formData.get("kind") === "alerta" ? "alerta" : "resumen";
  const back = backOf(formData, "/sofia?tab=avisos");
  if (!whatsappConfigured()) redirect(msg(back, "error", "WhatsApp aún no está conectado: puedes ver la vista previa, pero no enviar."));
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId, active: users.active }).from(users).where(eq(users.id, id));
  if (!u?.active || !u.phone) redirect(msg(back, "error", "Esa persona no tiene número de WhatsApp registrado."));
  const base = await baseUrl();
  const b = kind === "resumen" ? await buildDigest(u, { base }) : await buildUrgent(u, { base, already: new Set() });
  if (!b) redirect(msg(back, "ok", "No hay avisos urgentes para esa persona en este momento."));
  const o = await deliver(u, kind === "resumen" ? "manual" : "alerta", kind === "resumen" ? { ...b, keys: [] } : b, await getAllSettings(), undefined, true);
  revalidatePath("/sofia");
  redirect(o.status === "sent" ? msg(back, "ok", `Enviado a ${u.name}.`)
    : o.status === "queued" ? msg(back, "ok", `${u.name} no ha escrito en 24 horas: le llegó la plantilla y el texto sale cuando responda.`)
    : msg(back, "error", `No se pudo enviar: ${o.error ?? "error desconocido"}`));
}

/* ───────────── Lo que Sofía sabe ───────────── */

export async function saveRule(formData: FormData) {
  const me = await requireAdmin();
  const id = Number(formData.get("id")) || null;
  const back = id ? `/sofia?tab=saber&edit=${id}` : "/sofia?tab=saber&nuevo=1";
  let r;
  try {
    r = cleanRule({
      title: String(formData.get("title") ?? ""), body: String(formData.get("body") ?? ""),
      topic: String(formData.get("topic") ?? ""), audience: String(formData.get("audience") ?? ""), active: formData.get("active") === "on",
    });
    if (r.active && (await activeSize(id ?? undefined)) + r.title.length + r.body.length > TOTAL_MAX) {
      throw new RuleError(`Entre todas las reglas activas no deben pasar de ${new Intl.NumberFormat("es-CO").format(TOTAL_MAX)} caracteres. Acorta o desactiva alguna.`);
    }
  } catch (e) {
    if (e instanceof RuleError) redirect(msg(back, "error", e.message));
    throw e;
  }
  if (id) await db.update(assistantRules).set({ ...r, updatedBy: me.id, updatedAt: new Date() }).where(eq(assistantRules.id, id));
  else await db.insert(assistantRules).values({ ...r, createdBy: me.id, updatedBy: me.id });
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=saber", "ok", id ? "Regla actualizada. Sofía la usa desde el próximo mensaje." : "Regla creada. Sofía la usa desde el próximo mensaje."));
}

export async function toggleRule(formData: FormData) {
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  const on = formData.get("on") === "1";
  if (on) {
    const [r] = await db.select({ title: assistantRules.title, body: assistantRules.body }).from(assistantRules).where(eq(assistantRules.id, id));
    if (r && (await activeSize(id)) + r.title.length + r.body.length > TOTAL_MAX) redirect(msg("/sofia?tab=saber", "error", "Con esta regla se pasa del límite total. Acorta o desactiva otra primero."));
  }
  await db.update(assistantRules).set({ active: on, updatedBy: me.id, updatedAt: new Date() }).where(eq(assistantRules.id, id));
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=saber", "ok", on ? "Regla activada." : "Regla desactivada: Sofía ya no la tiene en cuenta."));
}

export async function deleteRule(formData: FormData) {
  await requireAdmin();
  await db.delete(assistantRules).where(eq(assistantRules.id, Number(formData.get("id"))));
  revalidatePath("/sofia");
  redirect(msg("/sofia?tab=saber", "ok", "Regla eliminada."));
}

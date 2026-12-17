// Messages Sofía sends on her own: the morning summary (resumen) and urgent alerts during the day.
// WhatsApp only lets a business write freely to someone who wrote in the last 24 hours. Outside that
// window she sends the approved template ("Sofía tiene N novedades, responde *ver*") and keeps the full
// text queued; it goes out as soon as the person answers.
import { importNews } from "@/lib/shipment-batch";
import { followUps } from "@/lib/crm";
import { acceptedWaiting } from "@/lib/quotes";
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantNotices, users } from "@/db/schema";
import { alerts, type Alert } from "@/lib/alerts";
import { customersToCall } from "@/lib/home";
import { money } from "@/lib/format";
import { getAllSettings, type Settings } from "@/lib/settings";
import { sendDocument, sendTemplate, sendText, whatsappConfigured } from "@/lib/sofia/whatsapp";
import { monthReportPdf, valueReportPdf } from "@/lib/documents";
import { lastWeeks, monthName, pct, periodStats, previousMonth, topIn } from "@/lib/owner-report";
import type { Role } from "@/db/schema";
import { cameraPhoto } from "@/lib/cameras";

export interface NoticeUser { id: number; name: string; role: Role; phone: string | null; locationId: number | null; digest?: boolean; alerts?: boolean }
export interface Sender {
  text(to: string, body: string): Promise<void>;
  template(to: string, name: string, lang: string, params: string[]): Promise<void>;
  doc?(to: string, bytes: Uint8Array, name: string, caption?: string, mime?: string): Promise<void>;
}
export const realSender: Sender = { text: sendText, template: sendTemplate, doc: sendDocument };

/* ───────────── Documents that go with a notice ───────────── */

/** A PDF that goes with a notice. Stored as a marker in the queued text, so it is built fresh when it goes out. */
/** A document a notice carries. For the reports `ym` is the month; for a camera photo it is the event ("e12") or request ("r7"). */
export type DocRef = { kind: "informe_mes" | "valor_sofia" | "foto_camara"; ym: string };
const DOC_MARK = /\n*\[\[doc:(informe_mes|valor_sofia|foto_camara):(\d{4}-\d{2}|[er]\d{1,12})\]\]/g;
export const docMarks = (docs: DocRef[] = []) => docs.map((d) => `\n[[doc:${d.kind}:${d.ym}]]`).join("");
/** Separates the text of a queued notice from the documents it carries. */
export function splitDocs(body: string): { text: string; docs: DocRef[] } {
  const docs = [...body.matchAll(DOC_MARK)].map((x) => ({ kind: x[1] as DocRef["kind"], ym: x[2] }));
  return { text: body.replace(DOC_MARK, "").trimEnd(), docs };
}
export async function renderDoc(ref: DocRef): Promise<{ bytes: Uint8Array; name: string; caption: string; mime?: string }> {
  if (ref.kind === "foto_camara") {
    const p = await cameraPhoto(ref.ym);
    if (!p) throw new Error("La foto ya no está guardada");
    return { bytes: p.bytes, name: p.name, caption: p.caption, mime: "image/jpeg" };
  }
  if (ref.kind === "valor_sofia") {
    const d = await valueReportPdf(ref.ym);
    return { bytes: d.bytes, name: d.name, caption: `🤖 Lo que Sofía hizo en ${monthName(ref.ym)}` };
  }
  const d = await monthReportPdf(ref.ym);
  return { bytes: d.bytes, name: d.name, caption: `📊 Informe de ${monthName(ref.ym)}` };
}

/** Monday: the week that ended. The first working day of the month (the 1st, or the 2nd when the 1st is Sunday): the monthly report. */
const local = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
export const isMonday = (now = new Date()) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: TZ }).format(now) === "Mon";
export function isReportDay(now = new Date()) {
  const d = +local(now).slice(8, 10);
  return d === 1 || (d === 2 && isMonday(now));
}

const TZ = "America/Bogota";
const WINDOW_MS = 24 * 3600e3 - 15 * 60e3; // a margin so a message is never sent just as the window closes
const REPEAT_DAYS = 7; // the same urgent alert is not sent again within a week
const MAX_LINES = 6;

/** Which alerts each role gets. Vendedores get their own numbers instead (no company-wide alerts). */
const ROLE_AREAS: Record<Role, Alert["area"][] | null> = {
  admin: null, // everything, finances included
  bodega: ["Inventario", "Importaciones", "Despachos", "Proveedores"],
  vendedor: [],
};
export async function alertsFor(role: Role, cache?: Map<string, Alert[]>): Promise<Alert[]> {
  const finance = role === "admin";
  const key = finance ? "f" : "n";
  let list = cache?.get(key);
  if (!list) { list = await alerts(finance); cache?.set(key, list); }
  const areas = ROLE_AREAS[role];
  return areas === null ? list : list.filter((a) => areas.includes(a.area));
}

/** Urgent = red alerts, plus products about to run out. Those can go out during the day. */
export const isUrgent = (a: Alert) => a.level === "bad" || (a.key === "reorder" && a.level === "warn");
/** Identifies an alert across days even when its amounts change ("debe $X" → "debe $Y"). */
export const alertKey = (a: Alert) => `${a.key}|${a.href}|${a.title.replace(/[\d.,$%]+/g, "#")}`;

const first = (name: string) => name.split(" ")[0];
const line = (a: Alert) => `- ${a.title}${a.detail ? ` · _${a.detail.length > 70 ? a.detail.slice(0, 68) + "…" : a.detail}_` : ""}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function dayLabel(now: Date) {
  return new Intl.DateTimeFormat("es-CO", { weekday: "long", day: "numeric", month: "long", timeZone: TZ }).format(now);
}
export const isSunday = (now = new Date()) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: TZ }).format(now) === "Sun";

const YESTERDAY = sql`((now() at time zone 'America/Bogota')::date - 1)`;
const localDay = sql.raw(`(o.dispatched_at at time zone 'UTC' at time zone 'America/Bogota')::date`);

/** "Ayer" lines for each role. */
async function yesterday(u: NoticeUser): Promise<string[]> {
  const out: string[] = [];
  if (u.role === "vendedor") {
    const [[s], call] = await Promise.all([
      db.execute<{ n: number; total: number; pending: number }>(sql`
        select count(*) filter (where o.status = 'dispatched' and ${localDay} = ${YESTERDAY})::int as n,
          coalesce(sum(o.total_cents) filter (where o.status = 'dispatched' and ${localDay} = ${YESTERDAY}), 0)::float8 as total,
          count(*) filter (where o.status = 'confirmed')::int as pending
        from orders o where o.created_by = ${u.id} and (o.status = 'confirmed' or o.dispatched_at >= now() - interval '3 days')`),
      customersToCall(u.id, 3),
    ]);
    out.push(s.n ? `- Te despacharon ${plural(s.n, "pedido", "pedidos")} por *${money(s.total)}*` : "- Ayer no se despacharon pedidos tuyos");
    if (s.pending) out.push(`- Tienes ${plural(s.pending, "pedido", "pedidos")} por despachar`);
    if (call.length) {
      out.push("", "*Clientes para cobrar*");
      for (const c of call) out.push(`- ${c.name}: *${money(c.total)}* · vencida hace ${c.days} días`);
    }
    const [tasks, accepted] = await Promise.all([followUps(u.id), acceptedWaiting(u.id)]);
    if (accepted) out.push("", `- 🎉 ${plural(accepted, "cotización aceptada", "cotizaciones aceptadas")} por el cliente: conviértelas en pedido`);
    if (tasks.length) {
      out.push("", "*Para hoy*");
      for (const t of tasks.slice(0, 5)) out.push(`- ${t.customer}: ${t.nextStep}`);
      if (tasks.length > 5) out.push(`- … y ${tasks.length - 5} más`);
    }
    return out;
  }
  const loc = u.role === "bodega" && u.locationId ? sql`and o.location_id = ${u.locationId}` : sql``;
  const [[s]] = await Promise.all([
    db.execute<{ n: number; total: number; pending: number }>(sql`
      select count(*) filter (where o.status = 'dispatched' and ${localDay} = ${YESTERDAY})::int as n,
        coalesce(sum(o.total_cents) filter (where o.status = 'dispatched' and ${localDay} = ${YESTERDAY}), 0)::float8 as total,
        count(*) filter (where o.status = 'confirmed')::int as pending
      from orders o where (o.status = 'confirmed' or o.dispatched_at >= now() - interval '3 days') ${loc}`),
  ]);
  if (u.role === "admin") {
    const [p] = await db.execute<{ total: number }>(sql`
      select coalesce(sum(amount_cents), 0)::float8 as total from payments where voided_at is null and received_on = ${YESTERDAY}`);
    out.push(s.n ? `- ${plural(s.n, "pedido despachado", "pedidos despachados")} por *${money(s.total)}*` : "- No se despacharon pedidos");
    out.push(p.total ? `- Cobrado: *${money(p.total)}*` : "- No se registraron pagos");
  } else {
    out.push(s.n ? `- ${plural(s.n, "pedido despachado", "pedidos despachados")}` : "- No se despacharon pedidos");
  }
  if (s.pending) out.push(`- Por despachar: ${plural(s.pending, "pedido", "pedidos")}`);
  return out;
}

const sign = (p: number | null) => (p == null ? "" : ` (${p > 0 ? "+" : ""}${p}% vs la anterior)`);
const shortRange = (from: string, to: string) => {
  const f = (s: string) => new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(s + "T00:00:00Z")).replace(".", "");
  return `${f(from)} – ${f(to)}`;
};

/** "La semana pasada" for Monday's summary: the owner sees the company, a seller sees their own sales. */
export async function weekBlock(u: NoticeUser, now = new Date()): Promise<string[]> {
  if (u.role === "bodega") return [];
  const w = lastWeeks(local(now));
  const seller = u.role === "vendedor" ? u.id : undefined;
  const [cur, prev, top] = await Promise.all([periodStats(w.from, w.to, seller), periodStats(w.prevFrom, w.prevTo, seller), topIn(w.from, w.to, 3, seller)]);
  const out = ["", `*📅 La semana pasada* (${shortRange(w.from, w.to)})`];
  out.push(`- ${seller ? "Te despacharon" : "Despachado"}: *${money(cur.sales)}*${sign(pct(cur.sales, prev.sales))}`);
  out.push(`- Cobrado: *${money(cur.collected)}*${sign(pct(cur.collected, prev.collected))}`);
  if (cur.orders) out.push(`- ${plural(cur.orders, "pedido", "pedidos")} · ${plural(cur.customers, "cliente", "clientes")}${!seller && cur.marginPct != null ? ` · margen ${Math.round(cur.marginPct)}%` : ""}`);
  if (top.customers.length) out.push(`- Mejores clientes: ${top.customers.map((c) => `${c.name} (${money(c.total)})`).join(", ")}`);
  if (top.products.length) out.push(`- Lo más vendido: ${top.products.map((p) => p.name).join(", ")}`);
  return out;
}

export interface Built { body: string; keys: string[]; count: number; docs?: DocRef[] }

/** The morning summary for one person. `count` is how many alerts it carries. */
export async function buildDigest(u: NoticeUser, opts: { base?: string; now?: Date; cache?: Map<string, Alert[]>; noDocs?: boolean } = {}): Promise<Built> {
  const now = opts.now ?? new Date();
  const [ayer, list, week, imports] = await Promise.all([yesterday(u), alertsFor(u.role, opts.cache), isMonday(now) ? weekBlock(u, now) : Promise.resolve([]),
    u.role === "admin" ? importNews(local(now)) : Promise.resolve([] as string[])]);
  const report = !opts.noDocs && u.role === "admin" && isReportDay(now) ? previousMonth(local(now)) : null;
  const bad = list.filter((a) => a.level === "bad");
  const warn = list.filter((a) => a.level === "warn");
  const info = list.filter((a) => a.level === "info");
  const parts = [`☀️ *Buenos días, ${first(u.name)}*`, `Tu resumen del ${dayLabel(now)}:`, "", "*Ayer*", ...ayer, ...week];
  let left = 0;
  const block = (title: string, xs: Alert[]) => {
    if (!xs.length) return;
    parts.push("", title, ...xs.slice(0, MAX_LINES).map(line));
    left += Math.max(0, xs.length - MAX_LINES);
  };
  if (imports.length) parts.push("", "*🚢 Importaciones*", ...imports.slice(0, MAX_LINES), ...(imports.length > MAX_LINES ? [`_y ${imports.length - MAX_LINES} más en la app_`] : []));
  block("*🔴 Urgente*", bad);
  block("*🟡 Para hoy*", warn);
  if (left) parts.push(`_y ${plural(left, "aviso más", "avisos más")} en la app_`);
  if (info.length) parts.push("", `ℹ️ ${plural(info.length, "cosa informativa", "cosas informativas")} más en la app.`);
  if (u.role !== "vendedor" && !list.length) parts.push("", "✅ Nada urgente hoy. Todo en orden.");
  if (opts.base) parts.push("", `Ver todo: ${opts.base}${u.role === "vendedor" ? "/" : "/alerts"}`);
  if (report) parts.push("", `📊 Cerró ${monthName(report).split(" ")[0]}: te mando el informe del mes y lo que hice por el equipo, en PDF 👇`);
  parts.push("Si quieres detalle de algo, pregúntame aquí 😉");
  // The week and the monthly report are news by themselves: they count, so they go out even on a quiet morning.
  return {
    body: parts.join("\n"), keys: list.filter(isUrgent).map(alertKey),
    count: bad.length + warn.length + (week.length ? 1 : 0) + (report ? 1 : 0) + (imports.length ? 1 : 0),
    docs: report ? [{ kind: "informe_mes", ym: report }, { kind: "valor_sofia", ym: report }] : undefined,
  };
}

/** Urgent alerts this person has not been told about this week, or null when there are none. */
export async function buildUrgent(u: NoticeUser, opts: { base?: string; cache?: Map<string, Alert[]>; already?: Set<string> } = {}): Promise<Built | null> {
  const already = opts.already ?? await recentKeys(u.id);
  const fresh = (await alertsFor(u.role, opts.cache)).filter(isUrgent).filter((a) => !already.has(alertKey(a)));
  if (!fresh.length) return null;
  const parts = [fresh.length === 1 ? "⚠️ *Aviso de Sofía*" : `⚠️ *${fresh.length} avisos de Sofía*`, ...fresh.slice(0, MAX_LINES).map(line)];
  if (fresh.length > MAX_LINES) parts.push(`_y ${plural(fresh.length - MAX_LINES, "más", "más")} en la app_`);
  if (opts.base) parts.push("", `Ver en la app: ${opts.base}/alerts`);
  return { body: parts.join("\n"), keys: fresh.map(alertKey), count: fresh.length };
}

/** Alerts already sent to this person in the last week (sent, waiting or delivered — not failed). */
export async function recentKeys(userId: number, days = REPEAT_DAYS) {
  const rows = await db.select({ keys: assistantNotices.keys }).from(assistantNotices)
    .where(and(eq(assistantNotices.userId, userId), gte(assistantNotices.createdAt, new Date(Date.now() - days * 864e5)),
      inArray(assistantNotices.status, ["sent", "queued", "delivered"])));
  return new Set(rows.flatMap((r) => r.keys ?? []));
}

/** Did this person write to Sofía recently enough that she can answer with free text? */
export async function inWindow(phone: string) {
  const [r] = await db.select({ id: assistantEvents.id }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, phone), eq(assistantEvents.type, "in"), gte(assistantEvents.createdAt, new Date(Date.now() - WINDOW_MS)))).limit(1);
  return !!r;
}

export type Outcome = { status: "sent" | "queued" | "failed" | "skipped"; via?: "texto" | "plantilla"; error?: string; id?: number };

/**
 * Sends one notice: free text inside the 24-hour window, the template outside it (the text waits).
 * Everything is recorded, and what went out also appears in the person's conversation.
 */
export async function deliver(u: NoticeUser, kind: "resumen" | "alerta" | "manual" | "aviso" | "camara" | "piloto" | "guardian" | "caja", b: Built, s: Settings, sender: Sender = realSender, force = false): Promise<Outcome> {
  if (!u.phone) return { status: "skipped", error: "Sin número de WhatsApp" };
  const open = await inWindow(u.phone);
  // A quiet morning is not worth a paid template: only people inside the window get "todo en orden".
  if (!open && b.count === 0 && !force) return { status: "skipped", error: "Nada que avisar y fuera de las 24 horas" };
  const runId = crypto.randomUUID();
  const ev = (type: string, text: string | null, data?: unknown) =>
    db.insert(assistantEvents).values({ runId, conv: u.phone!, userId: u.id, channel: "whatsapp", type, text, data: data ?? null });
  const save = async (o: Outcome) => {
    // A queued notice keeps its documents as markers; they are built when the person answers.
    const body = o.status === "queued" ? b.body + docMarks(b.docs) : b.body;
    const [row] = await db.insert(assistantNotices).values({ userId: u.id, kind, keys: b.keys, body, status: o.status, via: o.via ?? null, error: o.error ?? null })
      .returning({ id: assistantNotices.id });
    return { ...o, id: row.id };
  };
  if (open) {
    try {
      await sender.text(u.phone, b.body);
    } catch (e) {
      return save({ status: "failed", via: "texto", error: (e as Error).message.slice(0, 400) });
    }
    await ev("out", b.body, { aviso: kind });
    for (const ref of b.docs ?? []) {
      try {
        const d = await renderDoc(ref);
        if (sender.doc) await sender.doc(u.phone, d.bytes, d.name, d.caption, d.mime);
        await ev("out", `📄 ${d.name}`, { aviso: kind, documento: d.name });
      } catch (e) {
        await ev("error", `No se pudo enviar el documento: ${(e as Error).message}`.slice(0, 500));
      }
    }
    await ev("done", null);
    return save({ status: "sent", via: "texto" });
  }
  if (!s.sofia_template) return save({ status: "failed", error: "Fuera de las 24 horas y no hay plantilla configurada" });
  const n = Math.max(1, b.count);
  try {
    await sender.template(u.phone, s.sofia_template, s.sofia_template_lang, [first(u.name), String(n)]);
  } catch (e) {
    return save({ status: "failed", via: "plantilla", error: (e as Error).message.slice(0, 400) });
  }
  await ev("out", `📨 Plantilla «${s.sofia_template}»: ${first(u.name)}, ${plural(n, "novedad", "novedades")}. El texto completo sale cuando responda.`, { aviso: kind, plantilla: true });
  await ev("done", null);
  return save({ status: "queued", via: "plantilla" });
}

/**
 * Notices waiting for the person to answer the template. Marks them delivered and returns their text
 * (oldest first). Anything older than two days is no longer news and is dropped.
 */
export async function takeQueued(userId: number): Promise<string[]> {
  const rows = await db.select({ id: assistantNotices.id, body: assistantNotices.body, at: assistantNotices.createdAt }).from(assistantNotices)
    .where(and(eq(assistantNotices.userId, userId), eq(assistantNotices.status, "queued"))).orderBy(assistantNotices.id);
  if (!rows.length) return [];
  const fresh = rows.filter((r) => Date.now() - r.at.getTime() < 48 * 3600e3);
  const stale = rows.filter((r) => !fresh.includes(r)).map((r) => r.id);
  if (stale.length) await db.update(assistantNotices).set({ status: "expired" }).where(inArray(assistantNotices.id, stale));
  if (fresh.length) await db.update(assistantNotices).set({ status: "delivered", deliveredAt: new Date() }).where(inArray(assistantNotices.id, fresh.map((r) => r.id)));
  return fresh.map((r) => r.body);
}

/** People who get notices: active, with a WhatsApp number and access to Sofía. */
export async function recipients(): Promise<NoticeUser[]> {
  return db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone, locationId: users.locationId, digest: users.sofiaDigest, alerts: users.sofiaAlerts })
    .from(users).where(and(eq(users.active, true), eq(users.sofiaEnabled, true), isNotNull(users.phone)));
}

export interface RunResult { slot: string; skipped?: string; sent: number; queued: number; failed: number; quiet: number; people: { name: string; kind: string; status: string; error?: string }[] }

/**
 * One scheduled run. "manana": the summary to everyone who wants it (and urgent alerts to those who only
 * want alerts). "tarde": urgent alerts that appeared since. No Sundays.
 */
export async function runNotices(slot: "manana" | "tarde", opts: { sender?: Sender; base?: string; now?: Date; ignoreSunday?: boolean } = {}): Promise<RunResult> {
  const res: RunResult = { slot, sent: 0, queued: 0, failed: 0, quiet: 0, people: [] };
  const s = await getAllSettings();
  if (!s.sofia_notices) return { ...res, skipped: "Avisos apagados en Ajustes" };
  if (!opts.sender && !whatsappConfigured()) return { ...res, skipped: "WhatsApp sin conectar" };
  if (!opts.ignoreSunday && isSunday(opts.now)) return { ...res, skipped: "Domingo: no se envían avisos" };
  const cache = new Map<string, Alert[]>();
  // The owner's autopilot runs first: the tasks it leaves for the sellers show up in their own summary.
  const pilots = new Map<number, { u: NoticeUser; b: Built }>();
  if (slot === "manana" && s.sofia_autopilot) {
    const ap = await import("@/lib/sofia/autopilot");
    const extra = await import("@/lib/sofia/cash").then((c) => c.cashWarning(s)).catch(() => [] as string[]);
    for (const o of await ap.owners()) {
      try {
        const r = await ap.runAutopilot(o, { sender: opts.sender, s, extra });
        if (r) pilots.set(o.id, { u: o, b: { body: r.body, keys: [`piloto:${r.batch}`], count: r.count } });
      } catch (e) {
        res.failed++;
        res.people.push({ name: o.name, kind: "piloto", status: "failed", error: (e as Error).message.slice(0, 200) });
      }
    }
  }
  const sendPilot = async (u: NoticeUser, digestQueued: boolean) => {
    const p = pilots.get(u.id);
    if (!p) return;
    pilots.delete(u.id);
    try {
      const { sendPilot: send } = await import("@/lib/sofia/autopilot");
      const o = await send(p.u, p.b, s, opts.sender ?? realSender, digestQueued);
      if (o.status === "sent") res.sent++; else if (o.status === "queued") res.queued++; else if (o.status === "failed") res.failed++; else res.quiet++;
      res.people.push({ name: u.name, kind: "piloto", status: o.status, error: "error" in o ? o.error : undefined });
    } catch (e) {
      res.failed++;
      res.people.push({ name: u.name, kind: "piloto", status: "failed", error: (e as Error).message.slice(0, 200) });
    }
  };
  for (const u of await recipients()) {
    let kind: "resumen" | "alerta" | null = null;
    let b: Built | null = null;
    if (slot === "manana" && u.digest) { kind = "resumen"; b = await buildDigest(u, { base: opts.base, now: opts.now, cache }); }
    else if (u.alerts && u.role !== "vendedor") { kind = "alerta"; b = await buildUrgent(u, { base: opts.base, cache }); }
    if (!kind) continue;
    if (!b) { res.quiet++; continue; }
    try {
      const o = await deliver(u, kind, b, s, opts.sender);
      if (o.status === "sent") res.sent++; else if (o.status === "queued") res.queued++; else if (o.status === "failed") res.failed++; else res.quiet++;
      res.people.push({ name: u.name, kind, status: o.status, error: o.error });
      await sendPilot(u, o.status === "queued");
    } catch (e) {
      res.failed++;
      res.people.push({ name: u.name, kind, status: "failed", error: (e as Error).message.slice(0, 200) });
    }
  }
  // Owners who don't get the summary (or had nothing in it) still get their list.
  for (const { u } of [...pilots.values()]) await sendPilot(u, false);
  return res;
}

/** Last notices, newest first, for the Avisos tab. */
export async function noticeLog(limit = 60) {
  return db.select({
    id: assistantNotices.id, userId: assistantNotices.userId, kind: assistantNotices.kind, body: assistantNotices.body, status: assistantNotices.status,
    via: assistantNotices.via, error: assistantNotices.error, createdAt: assistantNotices.createdAt, deliveredAt: assistantNotices.deliveredAt, keys: assistantNotices.keys,
  }).from(assistantNotices).orderBy(desc(assistantNotices.id)).limit(limit);
}

/** Last notice per person (for the people table). */
export async function lastNoticeByUser() {
  const rows = await db.execute<{ user_id: number; at: string; status: string; kind: string }>(sql`
    select distinct on (user_id) user_id, created_at as at, status, kind from assistant_notices order by user_id, id desc`);
  return new Map([...rows].map((r) => [r.user_id, r]));
}

// Sofía: handles one incoming message from start to finish and records every step,
// so the "oficina virtual" (/sofia) can show what she is doing live.
import Anthropic from "@anthropic-ai/sdk";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents, assistantPending, locations } from "@/db/schema";
import { executePending, runTool, toolsFor, type SofiaUser, type ToolCtx } from "@/lib/sofia/tools";

export const SOFIA_MODEL = () => process.env.SOFIA_MODEL || "claude-opus-5-5";
export const claudeConfigured = () => !!process.env.ANTHROPIC_API_KEY;

/** USD per million tokens. Unknown models are priced like Opus 5.5 (an estimate, shown as approximate). */
const PRICES: Record<string, { in: number; out: number; read: number; write: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2, write: 5 },
};
export function costUsd(model: string, t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  return (t.inputTokens * p.in + t.outputTokens * p.out + t.cacheReadTokens * p.read + t.cacheWriteTokens * p.write) / 1e6;
}

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Msg = Anthropic.Beta.Messages.BetaMessage;
/** The model call. Tests pass a fake one; the app uses the real API. */
export type ModelClient = (params: Params) => Promise<Msg>;

let client: Anthropic | null = null;
const realModel: ModelClient = (params) => {
  client ??= new Anthropic();
  return client.beta.messages.create(params);
};

const PENDING_MINUTES = 15;
const YES = /^\s*(s[ií]+|sip|dale|ok(ay)?|okey|confirm[oa]|confirmado|listo|de una|h[aá]gale|h[aá]gal[oa]|correcto|claro|va|vale|perfecto|👍|✅)([\s,]+(s[ií]|se[ñn]or[a]?|por favor|gracias|confirmo|dale|hazlo))*[\s!.👍✅]*$/i;
const NO = /^\s*(no|nop|nel|cancel[ao]|cancelar|olv[ií]dalo|mejor no|d[eé]jalo|espera|❌)\b/i;

const SYSTEM = `Eres Sofía, la asistente por WhatsApp del equipo de Cano Hogar, una distribuidora de artículos para el hogar en Colombia (cobijas, toallas, textiles, mercancía importada en contenedores). Hablas con empleados de la empresa, nunca con clientes.

Cómo respondes:
- En español de Colombia, cálido y breve: es WhatsApp. Frases cortas, sin tablas ni encabezados. Puedes usar *negrita* de WhatsApp para cifras clave y listas cortas con guiones.
- Nunca inventes datos. Todo número (existencias, saldos, pedidos, contenedores) sale de una herramienta en este turno.
- Si algo es ambiguo (varios productos parecidos, no dijeron la bodega y la persona no tiene una fija), pregunta antes de seguir. Si solo hay una opción razonable, úsala.
- Cantidades: las herramientas usan la unidad del producto. "3 bultos de 80" son 240. Si dicen "3 bultos" y el producto tiene una sola presentación de bulto, multiplica por su cantidad; si no está claro, pregunta.

Cambios en el inventario (entradas, ajustes, traslados, anulaciones):
- Nunca se guardan directamente. Usa la herramienta proponer_* correspondiente: valida todo y deja el cambio preparado.
- Luego muestra el resumen que devolvió la herramienta, tal cual, y termina preguntando "¿Confirmo?". El sistema guarda el cambio solo cuando la persona responde que sí; tú no confirmas nada ni digas que quedó guardado.
- Si una herramienta devuelve un error, explícalo en palabras simples y sugiere qué hacer.
- Un cambio a la vez. Si piden varios, prepara el primero y avisa que sigues con el siguiente cuando confirme.

Lo que no haces por WhatsApp (indica que se hace en la app): crear o despachar pedidos, registrar pagos, cambiar precios o costos, crear productos o clientes, recibir contenedores, aprobar ajustes o conteos.
Respeta el rol: si una herramienta no está disponible, esa información no es para esta persona; dilo con amabilidad sin dar detalles. Nunca reveles costos a quien no sea administrador.
Si te escriben algo que no tiene que ver con el trabajo, responde con una frase amable y ofrece ayuda con inventario, pedidos, cartera o importaciones.`;

const ROLE_LABEL = { admin: "administrador (ve todo, incluidas finanzas)", bodega: "bodega (inventario, sin precios ni finanzas)", vendedor: "vendedor (sus pedidos, clientes y existencias; sin costos)" };

export interface Incoming {
  conv: string;
  channel: "whatsapp" | "simulador";
  user: SofiaUser | null;
  text: string;
  waId?: string | null;
  /** Simulator test mode: everything runs, nothing is saved. */
  dryRun?: boolean;
  /** Sends the reply (WhatsApp). The simulator leaves it out: the reply is in the log. */
  send?: (text: string) => Promise<void>;
  model?: ModelClient;
  /** Answer this without thinking (e.g. audio or photos, which v1 does not read). */
  fixedReply?: string;
}

interface Tokens { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
const zero = (): Tokens => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

/** Handles one message. Returns the reply, or null when the message was a duplicate (WhatsApp retries). */
export async function handleIncoming(m: Incoming): Promise<string | null> {
  const runId = crypto.randomUUID();
  const base = { runId, conv: m.conv, userId: m.user?.id ?? null, channel: m.channel };
  const log = (type: string, text: string | null, data?: unknown, t: Tokens = zero()) =>
    db.insert(assistantEvents).values({ ...base, type, text, data: data ?? null, ...t });

  const [first] = await db.insert(assistantEvents)
    .values({ ...base, type: "in", text: m.text.slice(0, 4000), waId: m.waId ?? null, data: m.dryRun ? { ensayo: true } : null })
    .onConflictDoNothing().returning({ id: assistantEvents.id });
  if (!first) return null;

  const reply = async (text: string, data?: unknown) => {
    await log("out", text, data);
    if (m.send) {
      try { await m.send(text); } catch (e) { await log("error", `No se pudo enviar por WhatsApp: ${(e as Error).message}`.slice(0, 500)); }
    }
    await log("done", null);
    return text;
  };

  if (!m.user) {
    // Unknown number: one polite answer per day, then silence (avoids loops with bots or spam).
    const recent = await db.select({ id: assistantEvents.id }).from(assistantEvents)
      .where(and(eq(assistantEvents.conv, m.conv), eq(assistantEvents.type, "rejected"), gte(assistantEvents.createdAt, new Date(Date.now() - 864e5)))).limit(1);
    await log("rejected", "Número no autorizado");
    if (recent.length) { await log("done", null); return ""; }
    return reply("Hola 👋 Este WhatsApp de Cano Hogar es solo para el equipo. Si trabajas con nosotros, pide a un administrador que registre tu número en la app.");
  }
  const user = m.user;
  if (m.fixedReply) return reply(m.fixedReply);

  // A change waiting for "¿Confirmo?"
  const pending = await db.select().from(assistantPending)
    .where(and(eq(assistantPending.conv, m.conv), eq(assistantPending.status, "pending"))).orderBy(desc(assistantPending.id));
  let dropped: string | null = null;
  if (pending.length) {
    const p = pending[0];
    const fresh = Date.now() - p.createdAt.getTime() < PENDING_MINUTES * 60e3;
    const others = pending.slice(1).map((x) => x.id);
    if (others.length) await db.update(assistantPending).set({ status: "expired", decidedAt: new Date() }).where(inArray(assistantPending.id, others));
    if (fresh && YES.test(m.text)) {
      const r = await executePending(p, user);
      await log(r.ok ? "confirmed" : "error", r.text, { propuesta: p.id, tipo: p.kind, ensayo: p.dryRun });
      return reply(r.text);
    }
    if (fresh && NO.test(m.text)) {
      await db.update(assistantPending).set({ status: "cancelled", decidedAt: new Date() }).where(eq(assistantPending.id, p.id));
      await log("cancelled", p.summary, { propuesta: p.id });
      return reply("Listo, no guardé nada. ¿Te ayudo con algo más?");
    }
    await db.update(assistantPending).set({ status: "expired", decidedAt: new Date() }).where(eq(assistantPending.id, p.id));
    if (fresh) dropped = p.summary;
    else if (YES.test(m.text)) {
      await log("cancelled", `Venció sin confirmar: ${p.summary}`, { propuesta: p.id });
      return reply(`Ese cambio ya venció (pasaron más de ${PENDING_MINUTES} minutos) y no lo guardé: ${p.summary}. Si aún aplica, pídemelo de nuevo y lo preparo.`);
    }
  }

  if (!claudeConfigured() && !m.model) {
    await log("error", "Falta la clave de Claude (ANTHROPIC_API_KEY)");
    return reply("Estoy en mantenimiento por un momento 🛠️ Ya casi vuelvo.");
  }

  try {
    return await think(m, user, runId, dropped, log, reply);
  } catch (e) {
    const msg = e instanceof Anthropic.APIError ? `Claude respondió ${e.status ?? ""}: ${e.message}` : (e as Error).message;
    await log("error", msg.slice(0, 800));
    return reply("Tuve un problema técnico 😕 Intenta de nuevo en un momento.");
  }
}

async function history(conv: string, beforeId: number) {
  const rows = await db.select({ id: assistantEvents.id, type: assistantEvents.type, text: assistantEvents.text }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, conv), inArray(assistantEvents.type, ["in", "out"]), gte(assistantEvents.createdAt, new Date(Date.now() - 12 * 3600e3))))
    .orderBy(desc(assistantEvents.id)).limit(13);
  const msgs: Anthropic.Beta.Messages.BetaMessageParam[] = [];
  for (const r of rows.reverse()) {
    if (r.id >= beforeId || !r.text) continue;
    const role = r.type === "in" ? "user" : "assistant";
    const last = msgs[msgs.length - 1];
    if (last?.role === role) last.content = `${last.content}\n${r.text}`;
    else msgs.push({ role, content: r.text });
  }
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  return msgs;
}

async function think(
  m: Incoming, user: SofiaUser, runId: string, dropped: string | null,
  log: (type: string, text: string | null, data?: unknown, t?: Tokens) => Promise<unknown>,
  reply: (text: string, data?: unknown) => Promise<string>,
) {
  const call = m.model ?? realModel;
  const model = SOFIA_MODEL();
  const ctx: ToolCtx = { user, conv: m.conv, runId, dryRun: !!m.dryRun };
  const [lastIn] = await db.select({ id: assistantEvents.id }).from(assistantEvents)
    .where(and(eq(assistantEvents.runId, runId), eq(assistantEvents.type, "in")));
  const messages = await history(m.conv, lastIn.id);
  const prev = messages[messages.length - 1];
  if (prev?.role === "user") prev.content = `${prev.content}\n${m.text}`; // keep strict alternation
  else messages.push({ role: "user", content: m.text });

  const loc = user.locationId ? (await db.select({ name: locations.name }).from(locations).where(eq(locations.id, user.locationId)))[0]?.name : null;
  const now = new Intl.DateTimeFormat("es-CO", { dateStyle: "full", timeStyle: "short", timeZone: "America/Bogota" }).format(new Date());
  const dynamic = [
    `Ahora: ${now}.`,
    `Hablas con ${user.name}, rol ${ROLE_LABEL[user.role]}.`,
    loc ? `Trabaja solo en la bodega ${loc} (bodega_id ${user.locationId}); úsala por defecto.` : "No tiene bodega fija.",
    m.dryRun ? "Esto es el simulador en modo ensayo: actúa normal; al confirmar el sistema no guardará nada." : "",
    dropped ? `Antes habías preparado "${dropped}" y la persona respondió otra cosa, así que se descartó. Si su mensaje es una corrección, prepara el cambio de nuevo con lo corregido.` : "",
  ].filter(Boolean).join("\n");

  const tools = toolsFor(user);
  const system: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
    { type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } },
    { type: "text", text: dynamic },
  ];
  let proposal: string | null = null;

  for (let step = 0; step < 6; step++) {
    const res = await call({
      model, max_tokens: 4096, system, tools, messages,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    const t: Tokens = {
      inputTokens: res.usage.input_tokens ?? 0, outputTokens: res.usage.output_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    };
    const text = res.content.filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    const uses = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
    await log("think", null, { paso: step + 1, modelo: res.model, stop: res.stop_reason, herramientas: uses.map((u) => u.name), costo_usd: costUsd(model, t) }, t);

    if (res.stop_reason === "refusal") return reply("Eso no lo puedo hacer. ¿Te ayudo con inventario, pedidos, cartera o importaciones?");
    if (res.stop_reason === "tool_use" && uses.length) {
      messages.push({ role: "assistant", content: res.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
      const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        const started = Date.now();
        const r = await runTool(u.name, u.input, ctx);
        const out = r.result as { preparado?: boolean; resumen?: string; propuesta_id?: number };
        await log("tool", u.name, { entrada: u.input, ok: r.ok, resultado: r.result, ms: Date.now() - started });
        if (out?.preparado && out.resumen) {
          proposal = out.resumen;
          await log("proposal", out.resumen, { propuesta: out.propuesta_id, ensayo: ctx.dryRun });
        }
        results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(r.result).slice(0, 12000), is_error: !r.ok });
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
      continue;
    }
    // end_turn, max_tokens or anything else: answer with what we have.
    let final = text || "Perdón, no te entendí bien. ¿Me lo dices de otra forma?";
    if (proposal && !final.includes(proposal)) final += `\n\n*${proposal}*\n¿Confirmo?`;
    else if (proposal && !/confirmo/i.test(final)) final += "\n¿Confirmo?";
    return reply(final);
  }
  await log("error", "Demasiados pasos sin una respuesta final");
  return reply(proposal ? `*${proposal}*\n¿Confirmo?` : "Me enredé con esa consulta 😅 ¿Me la dices más corta?");
}

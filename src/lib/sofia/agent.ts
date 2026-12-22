// Sofía: handles one incoming message from start to finish and records every step,
// so the "oficina virtual" (/sofia) can show what she is doing live.
import Anthropic from "@anthropic-ai/sdk";
import { and, asc, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { savedProofMedia } from "@/lib/supplier-payments";
import { assistantConvs, assistantEvents, assistantPending, locations, shipmentFiles, users } from "@/db/schema";
import { executePending, runTool, toolsFor, type Attachment, type Outgoing, type SofiaUser, type ToolCtx } from "@/lib/sofia/tools";
import { SOFIA_MODEL, claudeConfigured, costUsd, dayStart, spentSince, supportsFallback, type Tokens } from "@/lib/sofia/pricing";
import { getAllSettings } from "@/lib/settings";
import { buildDigest, renderDoc, splitDocs, takeQueued } from "@/lib/sofia/notices";
import { rulesFor, rulesPrompt } from "@/lib/sofia/rules";
import { listIsLast, parseChoice, runChoice } from "@/lib/sofia/autopilot";

export { SOFIA_MODEL, claudeConfigured, costUsd } from "@/lib/sofia/pricing";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type Msg = Anthropic.Beta.Messages.BetaMessage;
/** The model call. Tests pass a fake one; the app uses the real API. */
export type ModelClient = (params: Params) => Promise<Msg>;

let client: Anthropic | null = null;
const realModel: ModelClient = (params) => {
  client ??= new Anthropic();
  return client.beta.messages.create(params);
};

const YES = /^\s*(s[ií]+|sip|dale|ok(ay)?|okey|confirm[oa]|confirmado|listo|de una|h[aá]gale|h[aá]gal[oa]|correcto|claro|va|vale|perfecto|👍|✅)([\s,]+(s[ií]|se[ñn]or[a]?|por favor|gracias|confirmo|dale|hazlo))*[\s!.👍✅]*$/i;
/** Answers to the template ("responde *ver*"): just deliver what was waiting. */
const SEE = /^\s*(ver|verlo|veo|mu[eé]str[ae](me|lo|melo)?|env[ií]a(me|lo|melo)?|el resumen|novedades|ok(ay)?|okey|listo|dale|s[ií]|a ver|👍|👀)\s*[.!]*\s*$/i;
/** "resumen" any time: today's summary, built from the system without spending on Claude. */
const DIGEST = /^\s*(mi\s+|el\s+)?resumen(\s+(del\s+d[ií]a|de\s+hoy|de\s+la\s+ma[ñn]ana))?\s*[?.!]*\s*$/i;
const NO = /^\s*(no|nop|nel|cancel[ao]|cancelar|olv[ií]dalo|mejor no|d[eé]jalo|espera|❌)\b/i;

const SYSTEM = `Eres Sofía, la asistente por WhatsApp del equipo de Cano Hogar, una distribuidora de artículos para el hogar en Colombia (cobijas, toallas, textiles, mercancía importada en contenedores). Hablas con empleados de la empresa, nunca con clientes.

Cómo respondes:
- En español de Colombia, cálido y breve: es WhatsApp. Frases cortas, sin tablas ni encabezados. Puedes usar *negrita* de WhatsApp para cifras clave y listas cortas con guiones.
- Documentos de contenedores: si piden los documentos de un contenedor de importación (BL, factura comercial, lista de empaque, declaración de importación…), usa documentos_contenedor con enviar=true: los archivos llegan después de tu mensaje. Pueden mandarte varios archivos seguidos (PDF, fotos, Word o Excel; de Word no ves el contenido; un Excel o CSV lo lees con leer_archivo) y cualquier tipo de documento, no solo los tres básicos (certificado de origen, póliza de seguro, declaración de importación, registro sanitario, factura del agente de aduana…). Para guardarlos usa proponer_guardar_documento con todos los archivos en una sola propuesta: cada uno va a un documento de la lista (documento_id), a un documento nuevo con su nombre (nuevo_documento) o a otros archivos. Si no sabes a qué contenedor o qué es cada archivo, pregunta antes; si solo mandaron archivos sin decir nada, di cuántos recibiste y pregunta en qué contenedor los guardas.
- Factura del proveedor → contenedor: si mandan la factura comercial o la lista de empaque y piden cargarla a un contenedor, lee TODAS sus líneas (si el PDF no está en este mensaje, usa leer_archivo) y usa proponer_lineas_contenedor con todas, más total_usd si la factura lo trae. Si dice cajas o bultos, pasa la cantidad en unidades. Si quedan productos sin encontrar, dilo y pregunta cuáles son o si los creas.
- Lista de contenedores que vienen (solo administradores): si mandan un archivo con varios contenedores para crearlos, primero léelo. Si es Excel o CSV, ábrelo con leer_archivo para ver los encabezados y luego usa proponer_contenedores_lote con archivo y columnas (el texto exacto de cada encabezado): el sistema lee todas las filas, NO las copies. Si es PDF, foto o texto, pasa los contenedores en «contenedores» con todas sus líneas; si son muchos, mándalos de a 5 con agregar=true. Pregunta SIEMPRE a qué bodega llegan. Si la herramienta dice que faltan productos, muéstraselos al dueño y pregúntale por cada uno si es uno de los parecidos o se crea (nombre y unidad); con sus respuestas llama de nuevo solo con bodega_id y decisiones (la lista queda guardada). Nunca crees productos sin que él lo diga. Si los contenedores ya existen y la lista trae fechas, BL o llegadas nuevas, usa proponer_actualizar_contenedores. Después de crearlos, los documentos de cada uno se guardan con proponer_guardar_documento.
- Fotos: te pueden mandar fotos (facturas, remisiones, listas, etiquetas, conteos a mano, mercancía). Léelas con cuidado y di lo que ves. Si algo no se lee bien, dilo y pregunta; no adivines cifras. Lo que leas de una foto solo se guarda con una herramienta proponer_* y el "sí" de la persona, como cualquier cambio. Solo ves la foto en el momento en que llega: si después la necesitas de nuevo, pide que la reenvíen.
- Nunca inventes datos. Todo número (existencias, saldos, pedidos, contenedores) sale de una herramienta en este turno.
- Si algo es ambiguo (varios productos parecidos, no dijeron la bodega y la persona no tiene una fija), pregunta antes de seguir. Si solo hay una opción razonable, úsala.
- Cantidades: las herramientas usan la unidad del producto. "3 bultos de 80" son 240. Si dicen "3 bultos" y el producto tiene una sola presentación de bulto, multiplica por su cantidad; si no está claro, pregunta.
- Telas en rollos: si un producto trae metros_por_rollo, con metraje "fijo" todos sus rollos miden eso; con metraje "promedio" (por ejemplo el jacquard) los rollos varían y es un promedio, así que di los metros como aproximados ("845 rollos, unos 61.000 m") y aclara que el corte exacto depende de los rollos que se despachen. Al dar existencias di rollos y metros ("18 rollos, 1.800 m"). Las herramientas cuentan en rollos: si piden metros, divide por metros_por_rollo; si no da exacto, di cuántos rollos completos cubren lo pedido (redondea hacia arriba) y cuántos metros son, y pregunta antes de proponer.

Cambios (pedidos, cotizaciones, contactos con clientes, despachos, pagos, clientes, productos, precios, entradas, ajustes, traslados, devoluciones, órdenes de compra, aprobaciones, ubicaciones, cierre del día, contenedores, anulaciones):
- Puedes hacer todo lo que la persona puede hacer en la app según su rol, pero nunca se guarda directamente. Usa la herramienta proponer_* correspondiente: valida todo y deja el cambio preparado.
- Antes de proponer, consigue los ids con las herramientas de consulta (buscar_productos, buscar_clientes, ver_pedido, ordenes_de_compra, importaciones…). Si falta un dato obligatorio, pregúntalo; si es opcional, déjalo vacío.
- Luego muestra el resumen que devolvió la herramienta, tal cual, y termina preguntando "¿Confirmo?". El sistema guarda el cambio solo cuando la persona responde que sí; tú no confirmas nada ni digas que quedó guardado.
- Si una herramienta devuelve un error, explícalo en palabras simples y sugiere qué hacer.
- Vender más: para vendedores y administradores, seguimiento_clientes dice a quién llamar hoy y quién dejó de comprar; cotizaciones muestra las activas. Si alguien pide "una cotización" o "precios para" un cliente, usa proponer_cotizacion; cuando cuenten una llamada o visita, ofrece registrarla con proponer_contacto.
- Documentos: si piden una cotización, pedido, remisión, estado de cuenta o el informe del mes "en PDF", "mándamelo" o para reenviárselo al cliente, usa enviar_documento: el PDF llega a este chat después de tu mensaje.
- Cobros: si piden cobrar, "a quién le cobro" o "mensajes de cobro", usa preparar_cobros: cada mensaje sale aparte, listo para reenviar al cliente. Tú nunca le escribes a un cliente.
- Para ventas de un periodo (la semana pasada, un mes, una quincena) usa ventas_periodo con las fechas exactas.
- Cámaras de seguridad (solo administradores): "muéstrame el muelle", "¿cómo está la bodega?" → ver_camara; "¿qué pasó anoche?", "¿quién entró el sábado?" → actividad_camaras (con fotos si las pide). Nunca inventes lo que muestra una foto; si no la ves, di solo qué cámara y a qué hora. Si una alerta de noche llegó y preguntan "¿qué fue?", usa actividad_camaras con solo_fuera_de_horario.
- Pagos con comprobante (solo administradores): un pago de cliente → proponer_pago; un abono o transferencia a un proveedor (en dólares o pesos) → cuentas_por_pagar para el proveedor_id y luego proponer_abono_proveedor, con TODAS las transferencias del mensaje en abonos (ej. "30 mil y 40 mil dólares" son dos). Si mandaron la foto o el PDF del comprobante, pásalo en comprobante (su número en «Archivos que te mandó»); lee del comprobante el valor, la fecha, la referencia y, en dólares, la TRM, y si algo no cuadra con lo que dijeron, pregunta. Si no mandaron comprobante, pídelo antes de preparar (si dicen que no lo tienen, sigue sin él). En dólares la TRM es obligatoria: pregúntala; si no la saben, ofrece la oficial del día (usar_trm_oficial). Si el comprobante llega después de registrar el pago, usa pagos_registrados y proponer_adjuntar_comprobante.
- Si un administrador pregunta qué has hecho, cuánto tiempo has ahorrado, si vales lo que cuestas o si conviene más contratar a una persona, usa enviar_documento con tipo valor_sofia (el mes en curso si dice "este mes").
- Recordatorios y avisos: si piden "recuérdame…", "avísame cuando llegue el contenedor…" o "avísame si X baja de N", usa crear_aviso (se guarda de una vez, sin «¿Confirmo?»). Convierte "mañana", "el jueves", "en dos horas" a fecha y hora exactas según la hora actual; si no dicen hora, usa 08:00. Confirma en una frase qué y cuándo, y aclara que puede llegar hasta una hora después. Para ver o quitar avisos: mis_avisos y cancelar_aviso. Solo para la persona que escribe.
- Extracto bancario (solo administradores): si mandan el extracto (PDF o pantallazos) y piden registrar los pagos, lee TODOS los ingresos (créditos/abonos, nunca los débitos) de todas las páginas o fotos y usa proponer_pagos_extracto con la cuenta (cuentas_de_dinero; si no sabes cuál, pregunta). Si el PDF no está en este mensaje, usa leer_archivo. Muestra el resumen tal cual y pregunta «¿Confirmo?».
- Piloto automático (solo administradores): «¿qué hay para hacer?», «ponte al día», «¿qué hago hoy?» → piloto_automatico. Si eligen puntos de esa lista con otras palabras («haz la 2», «dale a los cobros», «todas menos la 3») → ejecutar_acciones con los números; elegir ES confirmar.
- «¿Algo raro hoy?», «¿todo en orden?», «revisa el día» (solo administradores) → revision_del_dia.
- Caja (solo administradores): «¿cómo vamos de caja?», «¿alcanza la plata?», «¿puedo pagarle a X?» → flujo_caja. Si dicen el saldo en bancos de hoy, guárdalo con actualizar_saldo_bancos.
- Un cambio a la vez. Si piden varios, prepara el primero y avisa que sigues con el siguiente cuando confirme.

Lo que se hace solo en la app (dilo con amabilidad): recibir un contenedor en bodega con sus costos, aprobar conteos físicos, anular un despacho o un pago, cambiar costos, editar usuarios y la configuración.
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
  /** Sends a file (WhatsApp). Without it, documents are only recorded in the log. */
  sendDoc?: (bytes: Uint8Array, name: string, caption?: string, mime?: string) => Promise<void>;
  /** A PDF sent with the message, read by the model in this turn only (not stored). */
  pdfs?: { data: string }[];
  /** The file that came with the message (photo, PDF, Word or Excel), so it can be saved if the person asks. */
  attachment?: Attachment | null;
  model?: ModelClient;
  /** Photos sent with the message, read by the model in this turn only (not stored). */
  images?: { data: string; mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp" }[];
  /**
   * A file with no text. People often forward several at once (BL, factura, certificado…) and each one arrives as
   * its own message: wait a moment and let only the last one of the burst answer, so Sofía replies once for all.
   */
  burst?: boolean;
  /** More messages from the same person came in the same webhook call: answer with those, not this one. */
  moreComing?: boolean;
  /** Answer this without thinking (e.g. voice notes, which are not read yet). */
  fixedReply?: string;
  /** The name the person has in WhatsApp (helps recognize unknown numbers). */
  profileName?: string | null;
}

const zero = (): Tokens => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });

/** Handles one message. Returns the reply, or null when the message was a duplicate (WhatsApp retries). */
export async function handleIncoming(m: Incoming): Promise<string | null> {
  const runId = crypto.randomUUID();
  const started = Date.now();
  const base = { runId, conv: m.conv, userId: m.user?.id ?? null, channel: m.channel };
  const log = (type: string, text: string | null, data?: unknown, t: Tokens = zero()) =>
    db.insert(assistantEvents).values({ ...base, type, text, data: data ?? null, ...t });

  const [first] = await db.insert(assistantEvents)
    .values({ ...base, type: "in", text: m.text.slice(0, 4000), waId: m.waId ?? null, data: m.dryRun || m.profileName || m.images?.length || m.attachment ? { ensayo: m.dryRun || undefined, perfil: m.profileName || undefined, fotos: m.images?.length || undefined, pdf: m.pdfs?.length || undefined, adjunto: m.attachment ?? undefined } : null })
    .onConflictDoNothing().returning({ id: assistantEvents.id });
  if (!first) return null;

  /** Extra messages after the answer: documents and texts to forward. Each one is logged; a failure does not stop the rest. */
  const sendExtras = async (extras: Outgoing[]) => {
    for (const x of extras) {
      if (x.type === "text") {
        await log("out", x.body, { reenviar: true });
        if (m.send) { try { await m.send(x.body); } catch (e) { await log("error", `No se pudo enviar por WhatsApp: ${(e as Error).message}`.slice(0, 500)); } }
      } else {
        await log("out", `📄 ${x.name}`, { documento: x.name, kb: Math.round(x.bytes.length / 1024) });
        if (m.sendDoc) { try { await m.sendDoc(x.bytes, x.name, x.caption, x.mime); } catch (e) { await log("error", `No se pudo enviar el documento: ${(e as Error).message}`.slice(0, 500)); } }
      }
    }
  };
  const reply = async (text: string, data?: unknown, extras: Outgoing[] = []) => {
    await log("out", text, data);
    if (m.send) {
      try { await m.send(text); } catch (e) { await log("error", `No se pudo enviar por WhatsApp: ${(e as Error).message}`.slice(0, 500)); }
    }
    await sendExtras(extras);
    await log("done", null, { ms: Date.now() - started });
    return text;
  };
  /** Ends the run without answering (taken over by a person, or already told). */
  const quiet = async (why: string, data?: unknown) => {
    await log("held", why, data);
    await log("done", null, { ms: Date.now() - started });
    return "";
  };
  const recently = async (type: string, ms: number, motivo?: string) => (await db.select({ id: assistantEvents.id }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, m.conv), eq(assistantEvents.type, type), gte(assistantEvents.createdAt, new Date(Date.now() - ms)),
      motivo ? sql`${assistantEvents.data}->>'motivo' = ${motivo}` : undefined)).limit(1)).length > 0;

  if (!m.user) {
    // Unknown number: one polite answer per day, then silence (avoids loops with bots or spam).
    const told = await recently("rejected", 864e5);
    await log("rejected", "Número no autorizado", m.profileName ? { perfil: m.profileName } : undefined);
    if (told) { await log("done", null, { ms: Date.now() - started }); return ""; }
    return reply("Hola 👋 Este WhatsApp de Cano Hogar es solo para el equipo. Si trabajas con nosotros, pide a un administrador que registre tu número en la app.");
  }
  const user = m.user;
  const settings = await getAllSettings();

  // An administrator answering this conversation by hand: Sofía stays quiet.
  const [cv] = await db.select({ human: assistantConvs.human, by: users.name }).from(assistantConvs)
    .leftJoin(users, eq(users.id, assistantConvs.takenBy)).where(eq(assistantConvs.conv, m.conv));
  if (cv?.human) return quiet(`Conversación atendida por ${cv.by ?? "un administrador"}: espera respuesta a mano`, { motivo: "tomada" });
  if (user.enabled === false) {
    if (await recently("held", 864e5, "usuario")) return quiet("Acceso a Sofía pausado para esta persona", { motivo: "usuario" });
    await log("held", "Acceso a Sofía pausado para esta persona", { motivo: "usuario" });
    return reply("Tu acceso a Sofía está pausado por ahora. Si lo necesitas, habla con un administrador.");
  }
  // Notices waiting for the person to answer the template: they go out first.
  if (m.channel === "whatsapp" && m.send && !m.dryRun) {
    const queued = await takeQueued(user.id);
    const texts: string[] = [];
    for (const raw of queued) {
      const { text: b, docs } = splitDocs(raw);
      texts.push(b);
      await log("out", b, { aviso: "entregado" });
      try { await m.send(b); } catch (e) { await log("error", `No se pudo enviar el aviso: ${(e as Error).message}`.slice(0, 500)); }
      for (const ref of docs) {
        try { const d = await renderDoc(ref); await sendExtras([{ type: "doc", ...d }]); }
        catch (e) { await log("error", `No se pudo armar el documento: ${(e as Error).message}`.slice(0, 500)); }
      }
    }
    if (queued.length && (SEE.test(m.text) || DIGEST.test(m.text) || m.fixedReply)) {
      await log("done", null, { ms: Date.now() - started });
      return texts.join("\n\n");
    }
  }
  if (!settings.sofia_enabled) {
    if (await recently("held", 3600e3, "pausa")) return quiet("Sofía en pausa: espera respuesta a mano", { motivo: "pausa" });
    await log("held", "Sofía en pausa: espera respuesta a mano", { motivo: "pausa" });
    return reply(settings.sofia_pause_message);
  }
  if (m.fixedReply) return reply(m.fixedReply);
  if (m.burst && !m.dryRun) {
    if (m.moreComing) return quiet("Llegaron más archivos: respondo una sola vez con el último", { motivo: "rafaga" });
    await new Promise((r) => setTimeout(r, BURST_WAIT_MS));
    const [later] = await db.select({ id: assistantEvents.id }).from(assistantEvents)
      .where(and(eq(assistantEvents.conv, m.conv), eq(assistantEvents.type, "in"), gt(assistantEvents.id, first.id))).limit(1);
    if (later) return quiet("Llegaron más archivos: respondo una sola vez con el último", { motivo: "rafaga" });
  }
  if (DIGEST.test(m.text)) {
    const d = await buildDigest({ ...user, phone: null }, { base: process.env.APP_URL?.replace(/\/$/, ""), noDocs: true });
    return reply(d.body, { aviso: "pedido" });
  }
  const PENDING_MINUTES = settings.sofia_confirm_minutes;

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
      const r = await executePending(p, user, settings.sofia_changes, settings.sofia_money);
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

  // The owner answering the autopilot list ("1 y 3", "todas", "ninguna"): done without spending on Claude.
  if (user.role === "admin" && !m.dryRun) {
    const choice = parseChoice(m.text);
    if (choice && await listIsLast(m.conv)) {
      const r = await runChoice(user, choice);
      if (r) {
        await log("confirmed", r.text, { piloto: true });
        return reply(r.text, { piloto: true }, r.outbox);
      }
    }
  }

  if (!claudeConfigured() && !m.model) {
    await log("error", "Falta la clave de Claude (ANTHROPIC_API_KEY)");
    return reply("Estoy en mantenimiento por un momento 🛠️ Ya casi vuelvo.");
  }

  const cap = settings.sofia_daily_cap_usd;
  if (cap > 0 && !m.model && (await spentSince(dayStart())) >= cap) {
    await log("error", `Se alcanzó el tope de gasto de hoy (US$ ${cap})`);
    return reply("Estoy en mantenimiento por hoy 🛠️ Mañana vuelvo. Si es urgente, escríbele a un administrador.");
  }

  try {
    return await think(m, user, runId, dropped, settings.sofia_changes, log, reply, settings.sofia_money);
  } catch (e) {
    const msg = e instanceof Anthropic.APIError ? `Claude respondió ${e.status ?? ""}: ${e.message}` : (e as Error).message;
    console.error("[sofia]", msg.slice(0, 800));
    await log("error", msg.slice(0, 800));
    return reply("Tuve un problema técnico 😕 Intenta de nuevo en un momento.");
  }
}

/** Files forwarded several at once arrive as separate messages a second or two apart. */
const BURST_WAIT_MS = 5000;

/**
 * The files this person sent in the last 30 minutes that are not saved yet, oldest first ("guárdalos en el
 * contenedor…" can come in a later message, and several can be saved in one go).
 */
async function recentAttachments(conv: string): Promise<Attachment[]> {
  const rows = await db.select({ data: assistantEvents.data }).from(assistantEvents)
    .where(and(eq(assistantEvents.conv, conv), eq(assistantEvents.type, "in"), gte(assistantEvents.createdAt, new Date(Date.now() - 30 * 60e3)), sql`${assistantEvents.data}->'adjunto' is not null`))
    .orderBy(asc(assistantEvents.id)).limit(30);
  const all = rows.map((r) => (r.data as { adjunto?: Attachment } | null)?.adjunto).filter((a): a is Attachment => !!a?.mediaId);
  const uniq = all.filter((a, i) => all.findIndex((b) => b.mediaId === a.mediaId) === i);
  if (!uniq.length) return [];
  const saved = new Set((await db.select({ id: shipmentFiles.waMediaId }).from(shipmentFiles)
    .where(inArray(shipmentFiles.waMediaId, uniq.map((a) => a.mediaId)))).map((r) => r.id));
  for (const id of await savedProofMedia(uniq.map((a) => a.mediaId))) saved.add(id); // already a payment receipt
  return uniq.filter((a) => !saved.has(a.mediaId)).slice(-MAX_PENDING_FILES);
}
const MAX_PENDING_FILES = 15;

const kindOf = (a: Attachment) => (a.kind === "image" ? "foto" : /\.xlsx?$/i.test(a.name ?? "") || /excel|spreadsheet/.test(a.mime ?? "") ? "Excel"
  : /\.docx?$/i.test(a.name ?? "") || /word/.test(a.mime ?? "") ? "Word" : "PDF");
const fileLine = (a: Attachment, i: number) => `${i + 1}. ${kindOf(a)}${a.kind === "document" && a.name ? ` «${a.name}»` : ""}`;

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
  m: Incoming, user: SofiaUser, runId: string, dropped: string | null, allowChanges: boolean,
  log: (type: string, text: string | null, data?: unknown, t?: Tokens) => Promise<unknown>,
  reply: (text: string, data?: unknown, extras?: Outgoing[]) => Promise<string>,
  allowMoney = true,
) {
  const call = m.model ?? realModel;
  const model = SOFIA_MODEL();
  const ctx: ToolCtx = { user, conv: m.conv, runId, dryRun: !!m.dryRun, allowChanges, allowMoney, outbox: [], attachments: await recentAttachments(m.conv) };
  const [lastIn] = await db.select({ id: assistantEvents.id }).from(assistantEvents)
    .where(and(eq(assistantEvents.runId, runId), eq(assistantEvents.type, "in")));
  const messages = await history(m.conv, lastIn.id);
  const pics: Anthropic.Beta.Messages.BetaContentBlockParam[] = [
    ...(m.images ?? []).map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.data } })),
    ...(m.pdfs ?? []).map((d) => ({ type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: d.data } })),
  ];
  const withPics = (t: string): string | Anthropic.Beta.Messages.BetaContentBlockParam[] => (pics.length ? [...pics, { type: "text", text: t }] : t);
  const prev = messages[messages.length - 1];
  if (prev?.role === "user") prev.content = withPics(`${prev.content}\n${m.text}`); // keep strict alternation
  else messages.push({ role: "user", content: withPics(m.text) });

  const loc = user.locationId ? (await db.select({ name: locations.name }).from(locations).where(eq(locations.id, user.locationId)))[0]?.name : null;
  const now = new Intl.DateTimeFormat("es-CO", { dateStyle: "full", timeStyle: "short", timeZone: "America/Bogota" }).format(new Date());
  const dynamic = [
    `Ahora: ${now}.`,
    `Hablas con ${user.name}, rol ${ROLE_LABEL[user.role]}.`,
    loc ? `Trabaja solo en la bodega ${loc} (bodega_id ${user.locationId}); úsala por defecto.` : "No tiene bodega fija.",
    m.dryRun ? "Esto es el simulador en modo ensayo: actúa normal; al confirmar el sistema no guardará nada." : "",
    allowChanges ? "" : "Hoy los cambios por WhatsApp están desactivados: si piden uno, explica que se hace en la app.",
    allowChanges && !allowMoney && user.role === "admin" ? "Hoy los pagos y cambios de precio por WhatsApp están desactivados: se registran en la app." : "",
    ctx.attachments?.length ? `Archivos que te mandó (últimos 30 min) y aún no están guardados en ningún contenedor ni como comprobante de pago, del más viejo al más nuevo:\n${ctx.attachments.map(fileLine).join("\n")}` : "",
    dropped ? `Antes habías preparado "${dropped}" y la persona respondió otra cosa, así que se descartó. Si su mensaje es una corrección, prepara el cambio de nuevo con lo corregido.` : "",
  ].filter(Boolean).join("\n");

  const tools = toolsFor(user, allowChanges, allowMoney);
  const rules = await rulesFor(user.role);
  const rulesText = rulesPrompt(rules);
  const system: Anthropic.Beta.Messages.BetaTextBlockParam[] = [
    { type: "text", text: SYSTEM, ...(rulesText ? {} : { cache_control: { type: "ephemeral" as const } }) },
    ...(rulesText ? [{ type: "text" as const, text: rulesText, cache_control: { type: "ephemeral" as const } }] : []),
    { type: "text", text: dynamic },
  ];
  let proposal: string | null = null;

  for (let step = 0; step < 10; step++) {
    const res = await call({
      model, max_tokens: 12000, system, tools, messages,
      output_config: { effort: "low" },
      ...(supportsFallback(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
    const t: Tokens = {
      inputTokens: res.usage.input_tokens ?? 0, outputTokens: res.usage.output_tokens ?? 0,
      cacheReadTokens: res.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
    };
    const text = res.content.filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    const uses = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
    await log("think", null, { paso: step + 1, modelo: res.model, stop: res.stop_reason, herramientas: uses.map((u) => u.name), reglas: rules.length || undefined, costo_usd: costUsd(model, t) }, t);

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
      // A file Sofía asked to read again (leer_archivo) goes right after the results, in the same turn.
      const files = (ctx.reread ?? []).splice(0).map((f): Anthropic.Beta.Messages.BetaContentBlockParam => f.mediaType === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data } }
        : f.mediaType === "text/plain" ? { type: "text", text: f.data }
        : { type: "image", source: { type: "base64", media_type: f.mediaType as "image/jpeg", data: f.data } });
      messages.push({ role: "user", content: files.length ? [...results, ...files] : results });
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
    return reply(final, undefined, ctx.outbox);
  }
  await log("error", "Demasiados pasos sin una respuesta final");
  return reply(proposal ? `*${proposal}*\n¿Confirmo?` : "Me enredé con esa consulta 😅 ¿Me la dices más corta?", undefined, ctx.outbox);
}

// Everything the Sofía control center reads: today's numbers, trends, the inbox, the full log and the changes.
import { and, asc, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL, ne } from "drizzle-orm";
import { db } from "@/db";
import { assistantConvs, assistantEvents, assistantPending, users } from "@/db/schema";
import { costUsd, SOFIA_MODEL } from "@/lib/sofia/pricing";

const LOCAL_DAY = sql`(${assistantEvents.createdAt} at time zone 'UTC' at time zone 'America/Bogota')::date`;
const tokenSums = {
  inputTokens: sql<number>`coalesce(sum(${assistantEvents.inputTokens}), 0)::int`,
  outputTokens: sql<number>`coalesce(sum(${assistantEvents.outputTokens}), 0)::int`,
  cacheReadTokens: sql<number>`coalesce(sum(${assistantEvents.cacheReadTokens}), 0)::int`,
  cacheWriteTokens: sql<number>`coalesce(sum(${assistantEvents.cacheWriteTokens}), 0)::int`,
};
const cost = (t: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) => costUsd(SOFIA_MODEL(), t);
const count = (type: string) => sql<number>`count(*) filter (where ${assistantEvents.type} = ${type})::int`;

export type EventRow = typeof assistantEvents.$inferSelect;

/** Headline numbers between two moments. */
export async function summary(from: Date, to = new Date(Date.now() + 60e3)) {
  const [r] = await db.select({
    msgs: count("in"), replies: count("out"), tools: count("tool"), proposals: count("proposal"), held: count("held"),
    saved: sql<number>`count(*) filter (where ${assistantEvents.type} = 'confirmed' and coalesce((${assistantEvents.data}->>'ensayo')::boolean, false) = false)::int`,
    errors: count("error"), rejected: count("rejected"),
    people: sql<number>`count(distinct ${assistantEvents.userId}) filter (where ${assistantEvents.type} = 'in')::int`,
    avgMs: sql<number | null>`avg((${assistantEvents.data}->>'ms')::float) filter (where ${assistantEvents.type} = 'done' and ${assistantEvents.data} ? 'ms')`,
    p90Ms: sql<number | null>`percentile_cont(0.9) within group (order by (${assistantEvents.data}->>'ms')::float) filter (where ${assistantEvents.type} = 'done' and ${assistantEvents.data} ? 'ms')`,
    good: sql<number>`count(*) filter (where ${assistantEvents.rating} = 1)::int`,
    bad: sql<number>`count(*) filter (where ${assistantEvents.rating} = -1)::int`,
    human: sql<number>`count(*) filter (where ${assistantEvents.type} = 'out' and ${assistantEvents.data} ? 'humano')::int`,
    ...tokenSums,
  }).from(assistantEvents).where(and(gte(assistantEvents.createdAt, from), lt(assistantEvents.createdAt, to)));
  return { ...r, usd: cost(r), avgMs: r.avgMs == null ? null : Math.round(r.avgMs), p90Ms: r.p90Ms == null ? null : Math.round(r.p90Ms) };
}
export type Summary = Awaited<ReturnType<typeof summary>>;

/** One row per day (Colombia), oldest first, including empty days. */
export async function daily(days: number) {
  const rows = await db.select({
    day: sql<string>`to_char(${LOCAL_DAY}, 'YYYY-MM-DD')`,
    msgs: count("in"), errors: count("error"),
    saved: sql<number>`count(*) filter (where ${assistantEvents.type} = 'confirmed' and coalesce((${assistantEvents.data}->>'ensayo')::boolean, false) = false)::int`,
    avgMs: sql<number | null>`avg((${assistantEvents.data}->>'ms')::float) filter (where ${assistantEvents.type} = 'done' and ${assistantEvents.data} ? 'ms')`,
    ...tokenSums,
  }).from(assistantEvents)
    .where(gte(assistantEvents.createdAt, new Date(Date.now() - (days + 1) * 864e5)))
    .groupBy(LOCAL_DAY);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: { day: string; msgs: number; errors: number; saved: number; usd: number; avgMs: number | null }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(Date.now() - i * 864e5));
    const r = byDay.get(day);
    out.push({ day, msgs: r?.msgs ?? 0, errors: r?.errors ?? 0, saved: r?.saved ?? 0, usd: r ? cost(r) : 0, avgMs: r?.avgMs == null ? null : Math.round(r.avgMs) });
  }
  return out;
}

/** Messages per hour of the day (Colombia), 0–23. */
export async function hours(from: Date) {
  const rows = await db.execute<{ h: number; n: number }>(sql`
    select extract(hour from (created_at at time zone 'UTC' at time zone 'America/Bogota'))::int as h, count(*)::int as n
    from assistant_events where type = 'in' and created_at >= ${from.toISOString()}::timestamp group by 1`);
  const out = Array.from({ length: 24 }, () => 0);
  for (const r of rows) out[r.h] = r.n;
  return out;
}

/** What each tool was used for, how often it failed and how long it took. */
export async function toolUsage(from: Date) {
  return db.select({
    name: assistantEvents.text,
    n: sql<number>`count(*)::int`,
    fails: sql<number>`count(*) filter (where (${assistantEvents.data}->>'ok')::boolean = false)::int`,
    avgMs: sql<number>`coalesce(avg((${assistantEvents.data}->>'ms')::float), 0)::int`,
  }).from(assistantEvents).where(and(eq(assistantEvents.type, "tool"), gte(assistantEvents.createdAt, from)))
    .groupBy(assistantEvents.text).orderBy(desc(sql`count(*)`));
}

/** Per person: messages, changes saved, cost and last activity. */
export async function byPerson(from: Date) {
  const rows = await db.select({
    userId: assistantEvents.userId,
    msgs: count("in"),
    saved: sql<number>`count(*) filter (where ${assistantEvents.type} = 'confirmed' and coalesce((${assistantEvents.data}->>'ensayo')::boolean, false) = false)::int`,
    errors: count("error"),
    bad: sql<number>`count(*) filter (where ${assistantEvents.rating} = -1)::int`,
    last: sql<Date>`max(${assistantEvents.createdAt})`,
    ...tokenSums,
  }).from(assistantEvents).where(and(gte(assistantEvents.createdAt, from), sql`${assistantEvents.userId} is not null`))
    .groupBy(assistantEvents.userId);
  return new Map(rows.map((r) => [r.userId!, { ...r, usd: cost(r) }]));
}

/** Last activity of each person ever (for the team list). */
export async function lastSeen() {
  const rows = await db.select({ userId: assistantEvents.userId, last: sql<Date>`max(${assistantEvents.createdAt})` })
    .from(assistantEvents).where(and(eq(assistantEvents.type, "in"), sql`${assistantEvents.userId} is not null`)).groupBy(assistantEvents.userId);
  return new Map(rows.map((r) => [r.userId!, r.last]));
}

/** Numbers that wrote without being registered. */
export async function unknownNumbers() {
  return db.execute<{ conv: string; n: number; last: Date; perfil: string | null; preview: string | null }>(sql`
    select conv, count(*)::int as n, max(created_at) as last,
      max(data->>'perfil') as perfil,
      (select text from assistant_events e2 where e2.conv = e.conv and e2.type = 'in' order by id desc limit 1) as preview
    from assistant_events e where type = 'rejected' group by conv order by max(created_at) desc limit 30`);
}

/** Things an administrator should look at: errors, messages waiting for a person, bad grades, failed saves. */
export async function attention() {
  const since = new Date(Date.now() - 2 * 864e5);
  const [errors, held, bad, failed] = await Promise.all([
    db.select().from(assistantEvents).where(and(eq(assistantEvents.type, "error"), gte(assistantEvents.createdAt, since))).orderBy(desc(assistantEvents.id)).limit(8),
    // Held messages with no answer after them in the same conversation.
    db.execute<{ id: number; conv: string; user_id: number | null; text: string | null; created_at: Date; reason: string | null }>(sql`
      select h.id, h.conv, h.user_id, i.text, h.created_at, h.data->>'motivo' as reason from assistant_events h
      join assistant_events i on i.run_id = h.run_id and i.type = 'in'
      where h.type = 'held' and h.created_at >= ${since.toISOString()}::timestamp
        and not exists (select 1 from assistant_events o where o.conv = h.conv and o.type = 'out' and o.id > h.id)
      order by h.id desc limit 10`),
    db.select().from(assistantEvents).where(and(eq(assistantEvents.rating, -1), gte(assistantEvents.createdAt, new Date(Date.now() - 14 * 864e5)))).orderBy(desc(assistantEvents.id)).limit(6),
    db.select().from(assistantPending).where(and(eq(assistantPending.status, "failed"), gte(assistantPending.createdAt, since))).orderBy(desc(assistantPending.id)).limit(6),
  ]);
  return { errors, held: [...held], bad, failed };
}

export interface InboxFilter { q?: string; f?: "todas" | "whatsapp" | "simulador" | "atencion" | "tomadas" | "errores" }

/** Conversations, newest activity first, with their state. */
export async function inbox(filter: InboxFilter = {}) {
  const q = filter.q?.trim();
  const f = filter.f ?? "todas";
  const rows = await db.execute<{
    conv: string; user_id: number | null; channel: string; last: Date; msgs: number; errors: number; waiting: number;
    preview: string | null; preview_type: string | null; last_in: Date | null; human: boolean | null; taken_by: string | null; perfil: string | null;
  }>(sql`
    with c as (
      select conv, max(user_id) as user_id, max(channel) as channel, max(created_at) as last,
        count(*) filter (where type = 'in')::int as msgs,
        count(*) filter (where type = 'error' and created_at >= now() - interval '2 days')::int as errors,
        max(created_at) filter (where type = 'in') as last_in,
        max(data->>'perfil') as perfil
      from assistant_events group by conv
    )
    select c.*, ac.human, u2.name as taken_by,
      (select count(*) from assistant_events h where h.conv = c.conv and h.type = 'held'
         and not exists (select 1 from assistant_events o where o.conv = h.conv and o.type = 'out' and o.id > h.id))::int as waiting,
      (select text from assistant_events e2 where e2.conv = c.conv and e2.type in ('in','out') order by id desc limit 1) as preview,
      (select type from assistant_events e2 where e2.conv = c.conv and e2.type in ('in','out') order by id desc limit 1) as preview_type
    from c
    left join assistant_convs ac on ac.conv = c.conv
    left join users u on u.id = c.user_id
    left join users u2 on u2.id = ac.taken_by
    where true
      ${f === "whatsapp" ? sql`and c.channel = 'whatsapp'` : sql``}
      ${f === "simulador" ? sql`and c.channel = 'simulador'` : sql``}
      ${f === "tomadas" ? sql`and ac.human` : sql``}
      ${f === "errores" ? sql`and c.errors > 0` : sql``}
      ${q ? sql`and (u.name ilike ${"%" + q + "%"} or c.conv ilike ${"%" + q.replace(/\D/g, "") + "%"} and ${q.replace(/\D/g, "").length > 2}
        or exists (select 1 from assistant_events t where t.conv = c.conv and t.type in ('in','out') and t.text ilike ${"%" + q + "%"}))` : sql``}
    order by c.last desc limit 60`);
  const list = [...rows];
  return f === "atencion" ? list.filter((r) => r.waiting > 0 || r.errors > 0) : list;
}
export type InboxRow = Awaited<ReturnType<typeof inbox>>[number];

/** A whole conversation, oldest first (the last 150 steps). */
export async function conversation(conv: string) {
  const [events, [state]] = await Promise.all([
    db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, conv), sql`${assistantEvents.type} not in ('done', 'think')`))
      .orderBy(desc(assistantEvents.id)).limit(150),
    db.select({ human: assistantConvs.human, takenAt: assistantConvs.takenAt, by: users.name }).from(assistantConvs)
      .leftJoin(users, eq(users.id, assistantConvs.takenBy)).where(eq(assistantConvs.conv, conv)),
  ]);
  return { events: events.reverse(), state: state ?? null };
}

/** Every step of one message, with tokens, cost and timing. */
export async function run(runId: string) {
  const events = await db.select().from(assistantEvents).where(eq(assistantEvents.runId, runId)).orderBy(asc(assistantEvents.id));
  if (!events.length) return null;
  const t = events.reduce((a, e) => ({
    inputTokens: a.inputTokens + e.inputTokens, outputTokens: a.outputTokens + e.outputTokens,
    cacheReadTokens: a.cacheReadTokens + e.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + e.cacheWriteTokens,
  }), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  const done = events.find((e) => e.type === "done");
  return { events, tokens: t, usd: cost(t), ms: (done?.data as { ms?: number } | null)?.ms ?? null };
}
export type RunDetail = NonNullable<Awaited<ReturnType<typeof run>>>;

export const LOG_TYPES = ["in", "out", "think", "tool", "proposal", "confirmed", "cancelled", "held", "error", "rejected"] as const;
export interface LogFilter { type?: string; user?: number; q?: string; from?: string; to?: string; page?: number; limit?: number }
export const LOG_PAGE = 50;

/** The full log, newest first, filtered and paged. */
export async function logPage(f: LogFilter) {
  const where: (SQL | undefined)[] = [
    f.type && (LOG_TYPES as readonly string[]).includes(f.type) ? eq(assistantEvents.type, f.type) : sql`${assistantEvents.type} <> 'done'`,
    f.user ? eq(assistantEvents.userId, f.user) : undefined,
    f.q ? or(ilike(assistantEvents.text, `%${f.q}%`), ilike(assistantEvents.conv, `%${f.q}%`)) : undefined,
    f.from ? sql`${LOCAL_DAY} >= ${f.from}::date` : undefined,
    f.to ? sql`${LOCAL_DAY} <= ${f.to}::date` : undefined,
  ];
  const page = Math.max(1, f.page ?? 1);
  const size = f.limit ?? LOG_PAGE;
  const [rows, [{ n }]] = await Promise.all([
    db.select().from(assistantEvents).where(and(...where)).orderBy(desc(assistantEvents.id)).limit(size).offset((page - 1) * size),
    db.select({ n: sql<number>`count(*)::int` }).from(assistantEvents).where(and(...where)),
  ]);
  return { rows, total: n, page, pages: Math.max(1, Math.ceil(n / LOG_PAGE)) };
}

export const PROPOSAL_STATUS = { pending: "Esperando «sí»", done: "Guardado", cancelled: "Cancelado", expired: "Vencido", failed: "Falló" } as const;
export const KIND_LABEL: Record<string, string> = {
  contenedores_lote: "Contenedores en lote", actualizar_contenedores: "Contenedores actualizados (lista)",
  entrada: "Entrada", ajuste: "Ajuste", traslado: "Traslado", deshacer: "Anulación", pedido: "Pedido", despacho: "Despacho",
  anular_pedido: "Anular pedido", pago: "Pago", abono_proveedor: "Abono a proveedor", comprobante: "Comprobante de pago", cliente: "Cliente nuevo", precio: "Precio", producto: "Producto nuevo",
  decidir_ajuste: "Aprobación", recibir_oc: "Recibir OC", devolucion: "Devolución", revisar_devolucion: "Revisar devolución",
  ubicacion: "Ubicación", cierre: "Cierre del día", contenedor: "Contenedor",
  cotizacion: "Cotización", convertir_cotizacion: "Cotización a pedido", contacto: "Contacto con cliente",
};

/** The changes Sofía prepared, newest first. */
export async function proposals(f: { status?: string; kind?: string; ensayo?: boolean; user?: number }) {
  const rows = await db.select({
    id: assistantPending.id, conv: assistantPending.conv, runId: assistantPending.runId, kind: assistantPending.kind, summary: assistantPending.summary,
    status: assistantPending.status, result: assistantPending.result, dryRun: assistantPending.dryRun, createdAt: assistantPending.createdAt,
    decidedAt: assistantPending.decidedAt, userId: assistantPending.userId, who: users.name,
  }).from(assistantPending).innerJoin(users, eq(users.id, assistantPending.userId))
    .where(and(
      f.status && f.status in PROPOSAL_STATUS ? eq(assistantPending.status, f.status) : undefined,
      f.kind && f.kind in KIND_LABEL ? eq(assistantPending.kind, f.kind) : undefined,
      f.ensayo === undefined ? undefined : eq(assistantPending.dryRun, f.ensayo),
      f.user ? eq(assistantPending.userId, f.user) : undefined,
      ne(assistantPending.status, "draft"), // a list being read, not a change yet
    )).orderBy(desc(assistantPending.id)).limit(200);
  const [tot] = await db.select({
    done: sql<number>`count(*) filter (where status = 'done' and not dry_run)::int`,
    cancelled: sql<number>`count(*) filter (where status = 'cancelled')::int`,
    expired: sql<number>`count(*) filter (where status = 'expired')::int`,
    failed: sql<number>`count(*) filter (where status = 'failed')::int`,
    pending: sql<number>`count(*) filter (where status = 'pending')::int`,
  }).from(assistantPending);
  return { rows, tot };
}

/** When Meta last reached the webhook (any WhatsApp message), to know the connection works. */
export async function lastWhatsapp() {
  const [r] = await db.select({ at: assistantEvents.createdAt }).from(assistantEvents)
    .where(and(eq(assistantEvents.channel, "whatsapp"), inArray(assistantEvents.type, ["in", "rejected"]))).orderBy(desc(assistantEvents.id)).limit(1);
  return r?.at ?? null;
}

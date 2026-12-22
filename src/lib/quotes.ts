// Quotes (cotizaciones): prices offered to a customer, valid until a date. The customer opens it from a link,
// can accept it online, and the salesperson turns it into an order with the quoted prices.
//   abierta (sent, waiting) → aceptada (customer said yes online) → ganada (order created)
//   abierta / aceptada → perdida (with the reason: price, stock, went with a competitor…)
// "Vencida" is not stored: it is an open quote whose date passed.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, products, quoteLines, quotes, users } from "@/db/schema";
import { InventoryError } from "@/lib/errors";
import { customerPricer } from "@/lib/price-lists";
import { createOrder } from "@/lib/sales";
import { allowsDecimals, round3, unitShort } from "@/lib/units";
import { todayISO } from "@/lib/format";
import { makeQuoteToken } from "@/lib/auth";
import { baseUrl } from "@/lib/whatsapp";

export const quoteLabel = (id: number) => `COT-${String(id).padStart(5, "0")}`;
export type QuoteStatus = "abierta" | "aceptada" | "ganada" | "perdida";
export type QuoteView = QuoteStatus | "vencida";
export const QUOTE_LABEL: Record<QuoteView, string> = { abierta: "Enviada", aceptada: "Aceptada por el cliente", ganada: "Ganada (pedido)", perdida: "Perdida", vencida: "Vencida" };
export const QUOTE_TONE: Record<QuoteView, string> = { abierta: "warn", aceptada: "in", ganada: "in", perdida: "out", vencida: "out" };
export const LOST_REASONS = ["Precio", "No había disponibilidad", "Compró a otro proveedor", "Ya no lo necesita", "Sin respuesta", "Otro"];

/** What the quote looks like today (an open quote past its date is "vencida"). */
export const quoteView = (q: { status: string; validUntil: string }, today = todayISO()): QuoteView =>
  q.status === "abierta" && q.validUntil < today ? "vencida" : (q.status as QuoteStatus);

export const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

export interface QuoteLineInput { productId: number; qty: number; unitPriceCents?: number | null }

/** Creates a quote. Only administrators choose prices; everyone else quotes the customer's own prices (their list). */
export async function createQuote(input: {
  customerId: number; lines: QuoteLineInput[]; validDays: number; notes?: string | null; userId: number; allowPrices: boolean;
}) {
  const lines = input.lines.filter((l) => l.productId && l.qty);
  if (lines.length === 0) throw new InventoryError("Agrega al menos un producto con su cantidad.");
  if (!(input.validDays >= 1 && input.validDays <= 180)) throw new InventoryError("La validez debe estar entre 1 y 180 días.");
  if (new Set(lines.map((l) => l.productId)).size !== lines.length) throw new InventoryError("Un producto aparece dos veces: deja una sola línea por producto.");
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(customers).where(eq(customers.id, input.customerId));
    if (!c || !c.active) throw new InventoryError("Elige un cliente activo.");
    const prods = new Map((await tx.select().from(products).where(inArray(products.id, lines.map((l) => l.productId)))).map((p) => [p.id, p]));
    const pricer = await customerPricer(c.id, lines.map((l) => l.productId), tx);
    const rows = lines.map((l) => {
      const p = prods.get(l.productId);
      if (!p) throw new InventoryError("Uno de los productos no existe.");
      if (!p.active) throw new InventoryError(`«${p.name}» está inactivo.`);
      const q = round3(l.qty);
      if (!Number.isFinite(q) || q <= 0) throw new InventoryError(`Cantidad inválida para «${p.name}».`);
      if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se vende por ${unitShort(p.unit)}: usa un número entero.`);
      const price = input.allowPrices && l.unitPriceCents != null ? Math.round(l.unitPriceCents) : pricer.price(p);
      if (!Number.isFinite(price) || price < 0) throw new InventoryError(`Precio inválido para «${p.name}».`);
      return { productId: p.id, qty: q, unitPriceCents: price, listPriceCents: p.priceCents };
    });
    const total = rows.reduce((s, r) => s + Math.round(r.qty * r.unitPriceCents), 0);
    const [maker] = await tx.select({ role: users.role }).from(users).where(eq(users.id, input.userId));
    const [q] = await tx.insert(quotes).values({
      customerId: c.id, sellerId: maker?.role === "vendedor" ? input.userId : (c.sellerId ?? input.userId), createdBy: input.userId,
      validUntil: addDays(todayISO(), Math.round(input.validDays)), notes: input.notes || null, totalCents: total,
    }).returning({ id: quotes.id });
    await tx.insert(quoteLines).values(rows.map((r) => ({ ...r, quoteId: q.id })));
    return q.id;
  });
}

export async function listQuotes(f: { view?: QuoteView | "todas" | "activas"; sellerId?: number; customerId?: number; limit?: number } = {}) {
  const today = todayISO();
  const conds = [];
  if (f.sellerId) conds.push(eq(quotes.sellerId, f.sellerId));
  if (f.customerId) conds.push(eq(quotes.customerId, f.customerId));
  if (f.view === "activas") conds.push(sql`(${quotes.status} = 'aceptada' or (${quotes.status} = 'abierta' and ${quotes.validUntil} >= ${today}::date))`);
  else if (f.view === "vencida") conds.push(sql`${quotes.status} = 'abierta' and ${quotes.validUntil} < ${today}::date`);
  else if (f.view === "abierta") conds.push(sql`${quotes.status} = 'abierta' and ${quotes.validUntil} >= ${today}::date`);
  else if (f.view && f.view !== "todas") conds.push(eq(quotes.status, f.view));
  const rows = await db.select({
    id: quotes.id, status: quotes.status, validUntil: quotes.validUntil, totalCents: quotes.totalCents, createdAt: quotes.createdAt,
    viewedAt: quotes.viewedAt, acceptedAt: quotes.acceptedAt, orderId: quotes.orderId, lostReason: quotes.lostReason,
    customerId: quotes.customerId, customer: customers.name, city: customers.city, sellerId: quotes.sellerId, seller: users.name,
    lines: sql<number>`(select count(*)::int from ${quoteLines} ql where ql.quote_id = ${quotes.id})`,
  }).from(quotes).innerJoin(customers, eq(customers.id, quotes.customerId)).leftJoin(users, eq(users.id, quotes.sellerId))
    .where(conds.length ? and(...conds) : undefined).orderBy(desc(quotes.createdAt)).limit(f.limit ?? 300);
  return rows.map((r) => ({ ...r, view: quoteView(r, today) }));
}
export type QuoteRow = Awaited<ReturnType<typeof listQuotes>>[number];

export async function getQuote(id: number) {
  const [q] = await db.select().from(quotes).where(eq(quotes.id, id));
  if (!q) return null;
  const [[c], lines, [seller], [order]] = await Promise.all([
    db.select().from(customers).where(eq(customers.id, q.customerId)),
    db.select({ id: quoteLines.id, productId: quoteLines.productId, qty: quoteLines.qty, unitPriceCents: quoteLines.unitPriceCents, listPriceCents: quoteLines.listPriceCents,
      sku: products.sku, name: products.name, unit: products.unit, metersPerRoll: products.metersPerRoll, metersAvg: products.metersAvg, costCents: products.costCents, active: products.active })
      .from(quoteLines).innerJoin(products, eq(products.id, quoteLines.productId)).where(eq(quoteLines.quoteId, id)).orderBy(quoteLines.id),
    q.sellerId ? db.select({ id: users.id, name: users.name, phone: users.phone }).from(users).where(eq(users.id, q.sellerId)) : Promise.resolve([]),
    q.orderId ? db.select({ id: orders.id, status: orders.status, remisionNumber: orders.remisionNumber }).from(orders).where(eq(orders.id, q.orderId)) : Promise.resolve([]),
  ]);
  return { ...q, customer: c, lines, seller: seller ?? null, order: order ?? null, view: quoteView(q) };
}
export type QuoteDetail = NonNullable<Awaited<ReturnType<typeof getQuote>>>;

/** Public link the customer opens (no sign-in). */
export async function quoteUrl(id: number) {
  return `${await baseUrl()}/tienda/c/${await makeQuoteToken(id)}`;
}

/** The customer opened the link: remember the first time (the salesperson sees «Vista»). */
export async function markViewed(id: number) {
  await db.update(quotes).set({ viewedAt: new Date() }).where(and(eq(quotes.id, id), sql`${quotes.viewedAt} is null`));
}

/** The customer accepts online. Returns false if it was no longer open (already decided or expired). */
export async function acceptQuote(id: number) {
  const r = await db.update(quotes).set({ status: "aceptada", acceptedAt: new Date() })
    .where(and(eq(quotes.id, id), eq(quotes.status, "abierta"), sql`${quotes.validUntil} >= ${todayISO()}::date`)).returning({ id: quotes.id });
  return r.length > 0;
}

/**
 * Turns the quote into an order with the quoted prices (they were approved when the quote was made).
 * An expired quote only converts for an administrator, since prices may have changed.
 */
export async function convertQuote(id: number, by: { id: number; role: string; locationId: number | null }, locationId: number, overrideCredit = false) {
  const q = await getQuote(id);
  if (!q) throw new InventoryError("Cotización no encontrada.");
  if (q.status === "ganada") throw new InventoryError("Esta cotización ya se convirtió en pedido.");
  if (q.status === "perdida") throw new InventoryError("Esta cotización está marcada como perdida.");
  const admin = by.role === "admin";
  if (q.view === "vencida" && !admin) throw new InventoryError("La cotización está vencida: haz una nueva con los precios de hoy, o pide a un administrador que la convierta.");
  if (by.role !== "admin" && by.role !== "vendedor") throw new InventoryError("Solo ventas puede convertir cotizaciones.");
  if (by.locationId && by.locationId !== locationId) throw new InventoryError("Tu usuario trabaja solo en otra bodega.");
  const orderId = await createOrder({
    customerId: q.customerId, locationId, lines: q.lines.map((l) => ({ productId: l.productId, qty: l.qty, unitPriceCents: l.unitPriceCents })),
    notes: [`De la cotización ${quoteLabel(q.id)}`, q.notes].filter(Boolean).join(" · "), userId: by.id,
    allowPrices: true, overrideCredit: admin && overrideCredit, quoteId: q.id,
  });
  const won = await db.update(quotes).set({ status: "ganada", orderId, decidedAt: new Date(), decidedBy: by.id })
    .where(and(eq(quotes.id, id), inArray(quotes.status, ["abierta", "aceptada"]))).returning({ id: quotes.id });
  if (won.length === 0) {
    await db.update(orders).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: by.id, cancelReason: "Duplicado: la cotización ya se había convertido" }).where(eq(orders.id, orderId));
    throw new InventoryError("Otra persona acaba de convertir esta cotización.");
  }
  return orderId;
}

export async function loseQuote(id: number, byId: number, reason: string) {
  const why = reason.trim();
  if (!why) throw new InventoryError("Escribe por qué se perdió: sirve para mejorar precios y surtido.");
  const r = await db.update(quotes).set({ status: "perdida", lostReason: why.slice(0, 300), decidedAt: new Date(), decidedBy: byId })
    .where(and(eq(quotes.id, id), inArray(quotes.status, ["abierta", "aceptada"]))).returning({ id: quotes.id });
  if (r.length === 0) throw new InventoryError("Esta cotización ya fue cerrada.");
}

/** Same products and quantities, with today's prices and a new date (for an expired or lost quote). */
export async function copyQuote(id: number, by: { id: number; role: string }, validDays: number) {
  const q = await getQuote(id);
  if (!q) throw new InventoryError("Cotización no encontrada.");
  return createQuote({ customerId: q.customerId, lines: q.lines.filter((l) => l.active).map((l) => ({ productId: l.productId, qty: l.qty })), validDays, notes: q.notes, userId: by.id, allowPrices: false });
}

/** Win rate and pipeline for the last `days` days (for one salesperson or everyone). */
export async function quoteStats(days = 90, sellerId?: number) {
  const today = todayISO();
  const [r] = await db.execute<{ open_n: number; open_total: number; accepted_n: number; won_n: number; won_total: number; lost_n: number; expired_n: number; total_n: number }>(sql`
    select
      count(*) filter (where status = 'abierta' and valid_until >= ${today}::date)::int as open_n,
      coalesce(sum(total_cents) filter (where status in ('abierta', 'aceptada') and (status = 'aceptada' or valid_until >= ${today}::date)), 0)::float8 as open_total,
      count(*) filter (where status = 'aceptada')::int as accepted_n,
      count(*) filter (where status = 'ganada')::int as won_n,
      coalesce(sum(total_cents) filter (where status = 'ganada'), 0)::float8 as won_total,
      count(*) filter (where status = 'perdida')::int as lost_n,
      count(*) filter (where status = 'abierta' and valid_until < ${today}::date)::int as expired_n,
      count(*)::int as total_n
    from ${quotes} where created_at >= now() - make_interval(days => ${days}) ${sellerId ? sql`and seller_id = ${sellerId}` : sql``}`);
  const closed = r.won_n + r.lost_n + r.expired_n;
  return { ...r, winRate: closed ? r.won_n / closed : null };
}

/** Why quotes are lost (last `days` days). */
export async function lostReasons(days = 180, sellerId?: number) {
  return db.execute<{ reason: string; n: number; total: number }>(sql`
    select coalesce(lost_reason, 'Sin razón') as reason, count(*)::int as n, sum(total_cents)::float8 as total from ${quotes}
    where status = 'perdida' and created_at >= now() - make_interval(days => ${days}) ${sellerId ? sql`and seller_id = ${sellerId}` : sql``}
    group by 1 order by n desc`);
}

/** Quotes the customer accepted online and nobody has turned into an order yet. */
export const acceptedWaiting = async (sellerId?: number) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(quotes).where(and(eq(quotes.status, "aceptada"), sellerId ? eq(quotes.sellerId, sellerId) : undefined)))[0]?.n ?? 0;

// Warehouse operation: where each product sits (bins), picking lists, weight and volume, returns under
// inspection and the end-of-day close.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adjustmentRequests, counts, customerReturns, customers, dailyCloses, locations, orderLines, orders, payments, productBins, productPacks,
  products, stockMovements, users,
} from "@/db/schema";
import { InventoryError, recordMovementTx } from "@/lib/inventory";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { allowsDecimals, round3, unitShort } from "@/lib/units";

/* ───────────────────────── Bins ───────────────────────── */

export const normalizeBin = (v: string) => v.trim().toUpperCase().replace(/\s+/g, " ").slice(0, 30);
/** Natural order: A-2 before A-10; products without a bin go last. */
export const byBin = (a: string | null | undefined, b: string | null | undefined) =>
  !a && !b ? 0 : !a ? 1 : !b ? -1 : a.localeCompare(b, "es", { numeric: true, sensitivity: "base" });

/** Sets (or clears, with an empty value) where a product sits in a warehouse. */
export async function setBin(productId: number, locationId: number, raw: string) {
  const bin = normalizeBin(raw);
  const [p] = await db.select({ id: products.id }).from(products).where(eq(products.id, productId));
  const [l] = await db.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId));
  if (!p || !l) throw new InventoryError("Producto o bodega no encontrados.");
  if (!bin) { await db.delete(productBins).where(and(eq(productBins.productId, productId), eq(productBins.locationId, locationId))); return null; }
  await db.insert(productBins).values({ productId, locationId, bin })
    .onConflictDoUpdate({ target: [productBins.productId, productBins.locationId], set: { bin, updatedAt: new Date() } });
  return bin;
}

/** productId → bin, for one warehouse. */
export async function binsAt(locationId: number) {
  const rows = await db.select({ productId: productBins.productId, bin: productBins.bin }).from(productBins).where(eq(productBins.locationId, locationId));
  return new Map(rows.map((r) => [r.productId, r.bin]));
}

/** "productId:locationId" → bin, for every warehouse. */
export async function allBins() {
  const rows = await db.select().from(productBins);
  return new Map(rows.map((r) => [`${r.productId}:${r.locationId}`, r.bin]));
}

export async function binsOf(productId: number) {
  return db.select({ locationId: productBins.locationId, bin: productBins.bin }).from(productBins).where(eq(productBins.productId, productId));
}

/* ───────────────────────── Weight and volume ───────────────────────── */

export interface Load { kg: number; m3: number; missing: number }
/** Total weight and volume of some lines; `missing` counts products without weight or volume. */
export function loadOf(lines: { qty: number; weightKg: number | null; volumeM3: number | null }[]): Load {
  let kg = 0, m3 = 0, missing = 0;
  for (const l of lines) {
    if (l.weightKg == null && l.volumeM3 == null) { missing++; continue; }
    kg += l.qty * (l.weightKg ?? 0);
    m3 += l.qty * (l.volumeM3 ?? 0);
  }
  return { kg: Math.round(kg * 10) / 10, m3: Math.round(m3 * 100) / 100, missing };
}

export const loadText = (l: Load) =>
  l.kg === 0 && l.m3 === 0 ? "" : [l.kg ? `${new Intl.NumberFormat("es-CO").format(l.kg)} kg` : "", l.m3 ? `${new Intl.NumberFormat("es-CO").format(l.m3)} m³` : ""].filter(Boolean).join(" · ");

/* ───────────────────────── Picking ───────────────────────── */

/** "3 Bulto (80) + 20 und": how to pick a quantity with the largest pack that fits. */
export function packSplit(qty: number, unit: string, packs: { name: string; qty: number }[]) {
  const big = [...packs].sort((a, b) => b.qty - a.qty).find((p) => p.qty > 0 && p.qty <= qty);
  if (!big) return null;
  const n = Math.floor(round3(qty / big.qty));
  const rest = round3(qty - n * big.qty);
  return `${n} ${big.name.toLowerCase()}${n === 1 ? "" : "s"} de ${big.qty}${rest > 0 ? ` + ${new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(rest)} ${unitShort(unit)}` : ""}`;
}

/** Consolidated list to pick several confirmed orders in one walk through the warehouse, sorted by bin. */
export async function pickingList(orderIds: number[]) {
  const ids = [...new Set(orderIds.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
  if (ids.length === 0) return { orders: [], rows: [] };
  const os = await db.select({
    id: orders.id, status: orders.status, locationId: orders.locationId, location: locations.name, customer: customers.name,
    city: customers.city, notes: orders.notes, createdAt: orders.createdAt,
  }).from(orders).innerJoin(customers, eq(customers.id, orders.customerId)).innerJoin(locations, eq(locations.id, orders.locationId))
    .where(inArray(orders.id, ids)).orderBy(asc(orders.id));
  const live = os.filter((o) => o.status === "confirmed");
  if (live.length === 0) return { orders: os, rows: [] };
  const lines = await db.select({
    orderId: orderLines.orderId, productId: orderLines.productId, qty: orderLines.qty,
    name: products.name, sku: products.sku, unit: products.unit, barcode: products.barcode, weightKg: products.weightKg, volumeM3: products.volumeM3,
  }).from(orderLines).innerJoin(products, eq(products.id, orderLines.productId)).where(inArray(orderLines.orderId, live.map((o) => o.id)));
  const locOf = new Map(live.map((o) => [o.id, o.locationId]));
  const bins = await allBins();
  const packs = await db.select({ productId: productPacks.productId, name: productPacks.name, qty: productPacks.qty }).from(productPacks).where(eq(productPacks.active, true));
  const packsOf = (id: number) => packs.filter((p) => p.productId === id);

  const rows = new Map<string, {
    productId: number; locationId: number; location: string; name: string; sku: string; unit: string; barcode: string | null;
    bin: string | null; qty: number; perOrder: { orderId: number; qty: number }[]; weightKg: number | null; volumeM3: number | null;
  }>();
  for (const l of lines) {
    const locationId = locOf.get(l.orderId)!;
    const key = `${l.productId}:${locationId}`;
    const r = rows.get(key) ?? {
      productId: l.productId, locationId, location: live.find((o) => o.locationId === locationId)!.location, name: l.name, sku: l.sku, unit: l.unit,
      barcode: l.barcode, bin: bins.get(key) ?? null, qty: 0, perOrder: [], weightKg: l.weightKg, volumeM3: l.volumeM3,
    };
    r.qty = round3(r.qty + l.qty);
    r.perOrder.push({ orderId: l.orderId, qty: l.qty });
    rows.set(key, r);
  }
  const list = [...rows.values()].map((r) => ({ ...r, packs: packSplit(r.qty, r.unit, packsOf(r.productId)) }))
    .sort((a, b) => a.location.localeCompare(b.location) || byBin(a.bin, b.bin) || a.name.localeCompare(b.name));
  return { orders: os, rows: list };
}

/* ───────────────────────── Returns under inspection ───────────────────────── */

export const returnLabel = (id: number) => `DEV-${String(id).padStart(5, "0")}`;

/** A customer brings goods back: they wait apart (not in stock) until someone checks them. */
export async function registerReturn(input: {
  productId: number; locationId: number; qty: number; customerId?: number | null; orderId?: number | null;
  reference?: string | null; note?: string | null; userId: number;
}) {
  const q = round3(input.qty);
  if (!Number.isFinite(q) || q <= 0) throw new InventoryError("La cantidad debe ser mayor que cero.");
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(products).where(eq(products.id, input.productId));
    if (!p) throw new InventoryError("Producto no encontrado.");
    if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se maneja por ${unitShort(p.unit)}: usa un número entero.`);
    const [l] = await tx.select().from(locations).where(eq(locations.id, input.locationId));
    if (!l || !l.active) throw new InventoryError("Elige una bodega activa.");
    let customerId = input.customerId || null;
    if (input.orderId) {
      const [o] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
      if (!o || o.status !== "dispatched") throw new InventoryError("La remisión elegida no existe o no está despachada.");
      if (customerId && customerId !== o.customerId) throw new InventoryError("Esa remisión es de otro cliente.");
      customerId = o.customerId;
      const [sold] = await tx.select({ q: sql<number>`coalesce(sum(${orderLines.qty}), 0)::float8` }).from(orderLines)
        .where(and(eq(orderLines.orderId, o.id), eq(orderLines.productId, p.id)));
      const [back] = await tx.select({ q: sql<number>`coalesce(sum(${customerReturns.qty}), 0)::float8` }).from(customerReturns)
        .where(and(eq(customerReturns.orderId, o.id), eq(customerReturns.productId, p.id)));
      if (sold.q === 0) throw new InventoryError(`«${p.name}» no salió en ${remisionLabel(o.remisionNumber)}.`);
      if (round3(back.q + q) > sold.q) throw new InventoryError(`De «${p.name}» salieron ${sold.q} en ${remisionLabel(o.remisionNumber)} y ya se devolvieron ${back.q}.`);
    }
    const [r] = await tx.insert(customerReturns).values({
      productId: p.id, locationId: l.id, qty: q, customerId, orderId: input.orderId || null,
      reference: input.reference || null, note: input.note || null, createdBy: input.userId,
    }).returning({ id: customerReturns.id });
    return r.id;
  });
}

/**
 * After checking: what is good goes back to stock; what is damaged comes in and goes straight out as a loss
 * (adjustment "daño"), so it shows in shrinkage. Returned goods come back at the cost they left with.
 */
export async function decideReturn(id: number, good: number, damaged: number, userId: number, note?: string | null) {
  const g = round3(good || 0), d = round3(damaged || 0);
  if (g < 0 || d < 0 || !Number.isFinite(g) || !Number.isFinite(d)) throw new InventoryError("Cantidades inválidas.");
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(customerReturns).where(eq(customerReturns.id, id)).for("update");
    if (!r) throw new InventoryError("Devolución no encontrada.");
    if (r.status !== "pending") throw new InventoryError("Esta devolución ya fue revisada.");
    if (round3(g + d) !== r.qty) throw new InventoryError(`Bueno más dañado debe sumar ${r.qty}.`);
    const [p] = await tx.select().from(products).where(eq(products.id, r.productId));
    if (!allowsDecimals(p.unit) && (!Number.isInteger(g) || !Number.isInteger(d))) throw new InventoryError(`«${p.name}» se maneja por ${unitShort(p.unit)}: usa números enteros.`);
    let cost: number | null = null;
    let who = "";
    if (r.orderId) {
      const [o] = await tx.select({ rem: orders.remisionNumber, c: customers.name }).from(orders).innerJoin(customers, eq(customers.id, orders.customerId)).where(eq(orders.id, r.orderId));
      const [m] = await tx.select({ cost: stockMovements.unitCostCents }).from(stockMovements)
        .where(and(eq(stockMovements.reference, remisionLabel(o.rem)), eq(stockMovements.productId, r.productId), eq(stockMovements.type, "sale")));
      cost = m?.cost ?? null;
      who = `${remisionLabel(o.rem)} · ${o.c}`;
    } else if (r.customerId) {
      const [c] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, r.customerId));
      who = c?.name ?? "";
    }
    const ref = returnLabel(r.id);
    const base = { productId: r.productId, locationId: r.locationId, reference: ref, userId, source: "return" as const };
    if (g > 0) await recordMovementTx(tx, { ...base, type: "return", quantity: g, unitCostCents: cost, note: [who, "Revisado: bueno"].filter(Boolean).join(" · ") });
    if (d > 0) {
      await recordMovementTx(tx, { ...base, type: "return", quantity: d, unitCostCents: cost, note: [who, "Revisado: dañado"].filter(Boolean).join(" · ") });
      await recordMovementTx(tx, { ...base, type: "adjustment", quantity: -d, reason: "dano", note: [`Devolución dañada`, note].filter(Boolean).join(" · ") });
    }
    await tx.update(customerReturns).set({ status: "done", goodQty: g, damagedQty: d, decisionNote: note || null, decidedBy: userId, decidedAt: new Date() })
      .where(eq(customerReturns.id, r.id));
  });
}

export async function listReturns(f: { status?: "pending" | "done"; limit?: number; locationId?: number | null } = {}) {
  return db.select({
    id: customerReturns.id, productId: customerReturns.productId, product: products.name, sku: products.sku, unit: products.unit,
    locationId: customerReturns.locationId, location: locations.name, qty: customerReturns.qty, status: customerReturns.status,
    goodQty: customerReturns.goodQty, damagedQty: customerReturns.damagedQty, reference: customerReturns.reference, note: customerReturns.note,
    decisionNote: customerReturns.decisionNote, customerId: customerReturns.customerId, customer: customers.name, orderId: customerReturns.orderId,
    remision: orders.remisionNumber, createdAt: customerReturns.createdAt, decidedAt: customerReturns.decidedAt, costCents: products.costCents,
    createdBy: sql<string | null>`(select name from ${users} where id = ${customerReturns.createdBy})`,
    decidedBy: sql<string | null>`(select name from ${users} where id = ${customerReturns.decidedBy})`,
  }).from(customerReturns)
    .innerJoin(products, eq(products.id, customerReturns.productId)).innerJoin(locations, eq(locations.id, customerReturns.locationId))
    .leftJoin(customers, eq(customers.id, customerReturns.customerId)).leftJoin(orders, eq(orders.id, customerReturns.orderId))
    .where(and(f.status ? eq(customerReturns.status, f.status) : undefined, f.locationId ? eq(customerReturns.locationId, f.locationId) : undefined))
    .orderBy(desc(customerReturns.id)).limit(f.limit ?? 200);
}
export type ReturnRow = Awaited<ReturnType<typeof listReturns>>[number];

/** Quantity under inspection, per product. */
export async function inspectionByProduct() {
  const rows = await db.select({ productId: customerReturns.productId, q: sql<number>`sum(${customerReturns.qty})::float8` })
    .from(customerReturns).where(eq(customerReturns.status, "pending")).groupBy(customerReturns.productId);
  return new Map(rows.map((r) => [r.productId, r.q]));
}

/* ───────────────────────── End-of-day close ───────────────────────── */

const local = (col: unknown) => sql`(${col} at time zone 'UTC' at time zone 'America/Bogota')::date`;

export interface DaySummary {
  day: string;
  moves: { type: string; n: number; qty: number; value: number }[];
  dispatches: { id: number; remision: number; customer: string; total: number; lines: number }[];
  received: { reference: string; n: number; qty: number }[];
  adjustments: { reason: string | null; n: number; qty: number; value: number }[];
  byUser: { name: string; n: number }[];
  payments: { n: number; total: number };
  pending: { orders: number; returns: number; adjustments: number; counts: number };
}

export async function daySummary(day: string, locationId?: number | null): Promise<DaySummary> {
  const loc = (col: unknown) => (locationId ? sql`and ${col} = ${locationId}` : sql``);
  const moves = await db.execute<{ type: string; n: number; qty: number; value: number }>(sql`
    select type::text, count(*)::int as n, sum(abs(qty_change))::float8 as qty, sum(abs(qty_change) * coalesce(unit_cost_cents, 0))::float8 as value
    from ${stockMovements} where ${local(stockMovements.createdAt)} = ${day}::date ${loc(stockMovements.locationId)}
    group by 1 order by 1`);
  const dispatches = await db.execute<{ id: number; remision: number; customer: string; total: number; lines: number }>(sql`
    select o.id, o.remision_number as remision, c.name as customer, o.total_cents::float8 as total,
      (select count(*) from ${orderLines} l where l.order_id = o.id)::int as lines
    from ${orders} o join ${customers} c on c.id = o.customer_id
    where o.status = 'dispatched' and ${local(sql`o.dispatched_at`)} = ${day}::date ${loc(sql`o.location_id`)} order by o.remision_number`);
  const received = await db.execute<{ reference: string; n: number; qty: number }>(sql`
    select coalesce(reference, 'Sin referencia') as reference, count(*)::int as n, sum(qty_change)::float8 as qty
    from ${stockMovements} where type = 'purchase' and ${local(stockMovements.createdAt)} = ${day}::date ${loc(stockMovements.locationId)}
    group by 1 order by 1`);
  const adjustments = await db.execute<{ reason: string | null; n: number; qty: number; value: number }>(sql`
    select reason, count(*)::int as n, sum(qty_change)::float8 as qty, sum(qty_change * coalesce(unit_cost_cents, 0))::float8 as value
    from ${stockMovements} where type = 'adjustment' and ${local(stockMovements.createdAt)} = ${day}::date ${loc(stockMovements.locationId)}
    group by 1 order by 1`);
  const byUser = await db.execute<{ name: string; n: number }>(sql`
    select coalesce(u.name, 'Sistema') as name, count(*)::int as n from ${stockMovements} m left join ${users} u on u.id = m.user_id
    where ${local(sql`m.created_at`)} = ${day}::date ${loc(sql`m.location_id`)} group by 1 order by 2 desc`);
  const [pay] = await db.execute<{ n: number; total: number }>(sql`
    select count(*)::int as n, coalesce(sum(amount_cents), 0)::float8 as total from ${payments} where voided_at is null and received_on = ${day}::date`);
  const [pend] = await db.execute<{ orders: number; returns: number; adjustments: number; counts: number }>(sql`select
    (select count(*) from ${orders} where status = 'confirmed' ${loc(orders.locationId)})::int as orders,
    (select count(*) from ${customerReturns} where status = 'pending' ${loc(customerReturns.locationId)})::int as returns,
    (select count(*) from ${adjustmentRequests} where status = 'pending' ${loc(adjustmentRequests.locationId)})::int as adjustments,
    (select count(*) from ${counts} where status in ('open', 'submitted') ${loc(counts.locationId)})::int as counts`);
  return { day, moves: [...moves], dispatches: [...dispatches], received: [...received], adjustments: [...adjustments], byUser: [...byUser], payments: pay, pending: pend };
}

export async function getClose(day: string, locationId?: number | null) {
  const [c] = await db.select({ close: dailyCloses, by: users.name }).from(dailyCloses).leftJoin(users, eq(users.id, dailyCloses.closedBy))
    .where(and(eq(dailyCloses.day, day), locationId ? eq(dailyCloses.locationId, locationId) : sql`${dailyCloses.locationId} is null`));
  return c ? { ...c.close, by: c.by, summary: JSON.parse(c.close.summary) as DaySummary } : null;
}

/** Closes a day: stores who checked it and a snapshot. A day is closed once (per warehouse, or for all). */
export async function closeDay(day: string, locationId: number | null, userId: number, note?: string | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new InventoryError("Fecha inválida.");
  const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  if (day > today) throw new InventoryError("No se puede cerrar un día que no ha llegado.");
  if (await getClose(day, locationId)) throw new InventoryError("Ese día ya está cerrado.");
  const summary = await daySummary(day, locationId);
  try {
    await db.insert(dailyCloses).values({ day, locationId, summary: JSON.stringify(summary), note: note || null, closedBy: userId });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw new InventoryError("Ese día ya está cerrado.");
    throw e;
  }
}

export async function recentCloses(limit = 14) {
  return db.select({ id: dailyCloses.id, day: dailyCloses.day, locationId: dailyCloses.locationId, location: locations.name, by: users.name, closedAt: dailyCloses.closedAt, note: dailyCloses.note })
    .from(dailyCloses).leftJoin(users, eq(users.id, dailyCloses.closedBy)).leftJoin(locations, eq(locations.id, dailyCloses.locationId))
    .orderBy(desc(dailyCloses.day), desc(dailyCloses.id)).limit(limit);
}

/** The last day with stock movements that nobody closed (only the 7 days before today). */
export async function unclosedDays() {
  const rows = await db.execute<{ day: string }>(sql`
    select distinct to_char(${local(stockMovements.createdAt)}, 'YYYY-MM-DD') as day from ${stockMovements}
    where ${local(stockMovements.createdAt)} >= (now() at time zone 'America/Bogota')::date - 7
      and ${local(stockMovements.createdAt)} < (now() at time zone 'America/Bogota')::date
      and not exists (select 1 from ${dailyCloses} d where d.day = ${local(stockMovements.createdAt)})
    order by 1`);
  return rows.map((r) => r.day);
}

export { orderLabel };

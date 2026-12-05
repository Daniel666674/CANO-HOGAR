// National purchase orders (órdenes de compra): what was asked from a local supplier, received in one or more deliveries.
// Each delivery is a "purchase" movement with the order's reference; what is not received yet counts as "en camino".
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, purchaseOrderLines, purchaseOrders, suppliers, users } from "@/db/schema";
import { InventoryError, recordMovementTx } from "@/lib/inventory";
import { allowsDecimals, round3, unitShort } from "@/lib/units";

export const poLabel = (id: number) => `OC-${String(id).padStart(5, "0")}`;
export const PO_STATUS_LABEL = { open: "Pedida", partial: "Recibida en parte", closed: "Cerrada", cancelled: "Anulada" } as const;
export type PoStatus = keyof typeof PO_STATUS_LABEL;

export interface PoLineInput { productId: number; qty: number; unitCostCents?: number | null }

async function checkLines(lines: PoLineInput[]) {
  const merged = new Map<number, PoLineInput>();
  for (const l of lines) {
    if (!l.productId || !Number.isFinite(l.qty) || l.qty <= 0) continue;
    const prev = merged.get(l.productId);
    merged.set(l.productId, { productId: l.productId, qty: round3((prev?.qty ?? 0) + l.qty), unitCostCents: l.unitCostCents ?? prev?.unitCostCents ?? null });
  }
  if (merged.size === 0) throw new InventoryError("Agrega al menos un producto con su cantidad.");
  const prods = await db.select().from(products).where(inArray(products.id, [...merged.keys()]));
  for (const l of merged.values()) {
    const p = prods.find((x) => x.id === l.productId);
    if (!p) throw new InventoryError("Uno de los productos no existe.");
    if (!allowsDecimals(p.unit) && !Number.isInteger(l.qty)) throw new InventoryError(`«${p.name}» se pide en ${unitShort(p.unit)}: usa un número entero.`);
    if (l.unitCostCents != null && (!Number.isInteger(l.unitCostCents) || l.unitCostCents < 0)) throw new InventoryError(`Costo inválido para «${p.name}».`);
  }
  return [...merged.values()];
}

export async function createPurchaseOrder(input: {
  supplierId: number; locationId: number; userId: number; lines: PoLineInput[];
  expectedOn?: string | null; supplierRef?: string | null; notes?: string | null;
}) {
  const lines = await checkLines(input.lines);
  if (input.expectedOn && !/^\d{4}-\d{2}-\d{2}$/.test(input.expectedOn)) throw new InventoryError("Fecha de entrega inválida.");
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(suppliers).where(eq(suppliers.id, input.supplierId));
    if (!s || !s.active) throw new InventoryError("Elige un proveedor activo.");
    const [loc] = await tx.select().from(locations).where(eq(locations.id, input.locationId));
    if (!loc || !loc.active) throw new InventoryError("Elige una bodega activa.");
    const [po] = await tx.insert(purchaseOrders).values({
      supplierId: s.id, locationId: loc.id, createdBy: input.userId,
      expectedOn: input.expectedOn || null, supplierRef: input.supplierRef || null, notes: input.notes || null,
    }).returning({ id: purchaseOrders.id });
    await tx.insert(purchaseOrderLines).values(lines.map((l) => ({ poId: po.id, productId: l.productId, qtyOrdered: l.qty, unitCostCents: l.unitCostCents ?? null })));
    return po.id;
  });
}

async function lockPo(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: number) {
  const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).for("update");
  if (!po) throw new InventoryError("Orden de compra no encontrada.");
  return po;
}

/**
 * Receives a delivery: quantity per line id (missing or 0 = nothing of it this time). Can't receive more than is pending.
 * The order closes by itself when everything has arrived.
 */
export async function receivePurchaseOrder(id: number, received: Map<number, number>, userId: number, deliveryRef?: string | null) {
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== "open" && po.status !== "partial") throw new InventoryError(`Esta orden está ${PO_STATUS_LABEL[po.status].toLowerCase()}.`);
    const lines = await tx.select({ l: purchaseOrderLines, name: products.name, unit: products.unit })
      .from(purchaseOrderLines).innerJoin(products, eq(products.id, purchaseOrderLines.productId))
      .where(eq(purchaseOrderLines.poId, id)).orderBy(asc(purchaseOrderLines.productId));
    let got = 0;
    for (const { l, name, unit } of lines) {
      const q = round3(received.get(l.id) ?? 0);
      if (!q) continue;
      if (!Number.isFinite(q) || q < 0) throw new InventoryError(`Cantidad inválida para «${name}».`);
      if (!allowsDecimals(unit) && !Number.isInteger(q)) throw new InventoryError(`«${name}» se recibe en ${unitShort(unit)}: usa un número entero.`);
      const pending = round3(l.qtyOrdered - l.qtyReceived);
      if (q > pending) throw new InventoryError(`De «${name}» faltan ${pending} por recibir y se intentó recibir ${q}. Si llegó más, recibe lo pedido y registra el resto como compra aparte.`);
      await recordMovementTx(tx, {
        productId: l.productId, locationId: po.locationId, type: "purchase", quantity: q, unitCostCents: l.unitCostCents,
        reference: poLabel(id), note: [deliveryRef, po.supplierRef].filter(Boolean).join(" · ") || null, userId, source: "po",
      });
      await tx.update(purchaseOrderLines).set({ qtyReceived: round3(l.qtyReceived + q) }).where(eq(purchaseOrderLines.id, l.id));
      got++;
    }
    if (!got) throw new InventoryError("Escribe cuánto llegó de al menos un producto.");
    const after = await tx.select({ o: purchaseOrderLines.qtyOrdered, r: purchaseOrderLines.qtyReceived }).from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id));
    const done = after.every((x) => round3(x.r) >= round3(x.o));
    await tx.update(purchaseOrders).set({
      status: done ? "closed" : "partial", firstReceivedAt: po.firstReceivedAt ?? new Date(), closedAt: done ? new Date() : null,
    }).where(eq(purchaseOrders.id, id));
    return { lines: got, closed: done };
  });
}

/** Closes an order that won't be completed (the rest is not coming): it stops counting as "en camino". */
export async function closePurchaseOrder(id: number, note: string | null) {
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== "partial") throw new InventoryError(po.status === "open" ? "No ha llegado nada: si no va a llegar, anúlala." : "Esta orden ya está cerrada.");
    await tx.update(purchaseOrders).set({ status: "closed", closedAt: new Date(), closeNote: note || "Cerrada con faltante" }).where(eq(purchaseOrders.id, id));
  });
}

export async function cancelPurchaseOrder(id: number, note: string | null) {
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== "open") throw new InventoryError(po.status === "partial" ? "Ya llegó mercancía de esta orden: ciérrala con faltante en vez de anularla." : "Esta orden ya está cerrada.");
    await tx.update(purchaseOrders).set({ status: "cancelled", closedAt: new Date(), closeNote: note || null }).where(eq(purchaseOrders.id, id));
  });
}

/** Lines can be added, changed or removed only before anything arrives. */
export async function setPurchaseOrderLine(id: number, productId: number, qty: number, unitCostCents: number | null) {
  const [line] = await checkLines([{ productId, qty, unitCostCents }]);
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== "open") throw new InventoryError("Solo se puede cambiar una orden a la que no le ha llegado nada.");
    await tx.insert(purchaseOrderLines).values({ poId: id, productId, qtyOrdered: line.qty, unitCostCents: line.unitCostCents ?? null })
      .onConflictDoUpdate({ target: [purchaseOrderLines.poId, purchaseOrderLines.productId], set: { qtyOrdered: line.qty, unitCostCents: line.unitCostCents ?? null } });
  });
}

export async function removePurchaseOrderLine(id: number, lineId: number) {
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== "open") throw new InventoryError("Solo se puede cambiar una orden a la que no le ha llegado nada.");
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, id));
    if (n <= 1) throw new InventoryError("La orden debe tener al menos un producto. Si ya no se necesita, anúlala.");
    await tx.delete(purchaseOrderLines).where(and(eq(purchaseOrderLines.id, lineId), eq(purchaseOrderLines.poId, id)));
  });
}

/* ───────────── Queries ───────────── */

const totalSql = sql<number>`(select coalesce(sum(l.qty_ordered * coalesce(l.unit_cost_cents, p.cost_cents)), 0) from ${purchaseOrderLines} l join ${products} p on p.id = l.product_id where l.po_id = ${purchaseOrders.id})::float8`;
const progressSql = sql<number>`(select case when sum(l.qty_ordered) > 0 then sum(l.qty_received) / sum(l.qty_ordered) else 0 end from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id})::float8`;

export async function listPurchaseOrders(f: { status?: PoStatus | "active"; supplierId?: number; limit?: number } = {}) {
  return db.select({
    id: purchaseOrders.id, status: purchaseOrders.status, createdAt: purchaseOrders.createdAt, expectedOn: purchaseOrders.expectedOn,
    supplierRef: purchaseOrders.supplierRef, supplierId: suppliers.id, supplier: suppliers.name, location: locations.name,
    lines: sql<number>`(select count(*) from ${purchaseOrderLines} l where l.po_id = ${purchaseOrders.id})::int`,
    totalCents: totalSql, progress: progressSql,
  }).from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(locations, eq(locations.id, purchaseOrders.locationId))
    .where(and(
      f.status === "active" ? inArray(purchaseOrders.status, ["open", "partial"]) : f.status ? eq(purchaseOrders.status, f.status) : undefined,
      f.supplierId ? eq(purchaseOrders.supplierId, f.supplierId) : undefined,
    ))
    .orderBy(sql`(${purchaseOrders.status} in ('open', 'partial')) desc`, desc(purchaseOrders.id))
    .limit(f.limit ?? 100);
}

export async function getPurchaseOrder(id: number) {
  const [po] = await db.select({
    po: purchaseOrders, supplier: suppliers.name, supplierPhone: suppliers.phone, location: locations.name, createdByName: users.name,
  }).from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(locations, eq(locations.id, purchaseOrders.locationId))
    .leftJoin(users, eq(users.id, purchaseOrders.createdBy))
    .where(eq(purchaseOrders.id, id));
  if (!po) return null;
  const lines = await db.select({
    id: purchaseOrderLines.id, productId: products.id, name: products.name, sku: products.sku, unit: products.unit,
    qtyOrdered: purchaseOrderLines.qtyOrdered, qtyReceived: purchaseOrderLines.qtyReceived,
    unitCostCents: sql<number>`coalesce(${purchaseOrderLines.unitCostCents}, ${products.costCents})`, costFixed: sql<boolean>`${purchaseOrderLines.unitCostCents} is not null`,
  }).from(purchaseOrderLines).innerJoin(products, eq(products.id, purchaseOrderLines.productId))
    .where(eq(purchaseOrderLines.poId, id)).orderBy(asc(products.name));
  return { ...po.po, supplier: po.supplier, supplierPhone: po.supplierPhone, location: po.location, createdByName: po.createdByName, lines };
}

/** What open orders still have to bring, per product (optionally for one warehouse). */
export async function poPendingByProduct(locationId?: number) {
  const rows = await db.select({ productId: purchaseOrderLines.productId, qty: sql<number>`sum(${purchaseOrderLines.qtyOrdered} - ${purchaseOrderLines.qtyReceived})::float8` })
    .from(purchaseOrderLines).innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .where(and(inArray(purchaseOrders.status, ["open", "partial"]), locationId ? eq(purchaseOrders.locationId, locationId) : undefined))
    .groupBy(purchaseOrderLines.productId);
  return new Map(rows.filter((r) => r.qty > 0).map((r) => [r.productId, r.qty]));
}

/** Orders due this week or already late. */
export async function poDue(today: string, days = 7) {
  return db.select({ id: purchaseOrders.id, expectedOn: purchaseOrders.expectedOn, supplier: suppliers.name, status: purchaseOrders.status })
    .from(purchaseOrders).innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(and(inArray(purchaseOrders.status, ["open", "partial"]), sql`${purchaseOrders.expectedOn} <= ${today}::date + ${days}::int`))
    .orderBy(asc(purchaseOrders.expectedOn));
}

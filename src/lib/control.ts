// Inventory control: why stock was adjusted, who may adjust how much, undoing a wrong movement,
// and the numbers a warehouse manager watches (rotation, days of stock, count accuracy, shrinkage, dead stock).
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { adjustmentRequests, appSettings, counts, locations, products, stockMovements, users } from "@/db/schema";
import { InventoryError, insertRawMovementTx, recordMovementTx, type Tx } from "@/lib/inventory";
import { round3 } from "@/lib/units";

/* ───────────── Reasons ───────────── */

export { ADJUST_REASONS, REASON_LABEL, isAdjustReason, checkReason, type AdjustReason } from "@/lib/reasons";
import { checkReason } from "@/lib/reasons";

/* ───────────── Settings ───────────── */

export const SETTINGS = {
  /** Adjustments by the warehouse worth at least this (pesos, at cost) wait for an administrator. 0 = never. */
  adjust_approval_pesos: { label: "Ajustes de bodega que necesitan aprobación desde (pesos, a costo)", def: 500_000 },
  /** A counted product whose difference is above this % of the system quantity should be recounted before approving. */
  recount_pct: { label: "Pedir reconteo si la diferencia supera (%)", def: 10 },
  /** Extra days of sales kept as a cushion against delays and sales spikes. */
  safety_days: { label: "Stock de seguridad (días de venta)", def: 15 },
  /** How many days of sales an order should cover once it arrives. */
  cover_days: { label: "Cada pedido debe cubrir (días de venta)", def: 60 },
} as const;
export type SettingKey = keyof typeof SETTINGS;

export async function getSettings(): Promise<Record<SettingKey, number>> {
  const rows = await db.select().from(appSettings);
  const map = new Map(rows.map((r) => [r.key, Number(r.value)]));
  const out = {} as Record<SettingKey, number>;
  for (const k of Object.keys(SETTINGS) as SettingKey[]) {
    const v = map.get(k);
    out[k] = v != null && Number.isFinite(v) && v >= 0 ? v : SETTINGS[k].def;
  }
  return out;
}

export async function setSetting(key: SettingKey, value: number, userId: number) {
  if (!(key in SETTINGS)) throw new InventoryError("Ajuste desconocido.");
  if (!Number.isFinite(value) || value < 0) throw new InventoryError("Escribe un número válido (0 o más).");
  if ((key === "safety_days" || key === "cover_days") && (!Number.isInteger(value) || value > 365)) throw new InventoryError("Los días van de 0 a 365 (número entero).");
  if (key === "recount_pct" && value > 100) throw new InventoryError("El porcentaje va de 0 a 100.");
  await db.insert(appSettings).values({ key, value: String(value), updatedBy: userId })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: String(value), updatedBy: userId, updatedAt: new Date() } });
}

/* ───────────── Adjustments with approval ───────────── */

export interface AdjustInput {
  productId: number; locationId: number; qty: number; reason: string;
  reference?: string | null; note?: string | null; userId: number; isAdmin: boolean;
}

/**
 * Records an adjustment, or (warehouse users above the limit) leaves it waiting for an administrator.
 * Returns what happened so the screen can say it.
 */
export async function requestAdjustment(a: AdjustInput): Promise<{ applied: true } | { applied: false; requestId: number; valueCents: number }> {
  const q = round3(a.qty);
  if (!Number.isFinite(q) || q === 0) throw new InventoryError("La cantidad debe ser un número distinto de cero.");
  const reason = checkReason(a.reason, q);
  const [p] = await db.select({ cost: products.costCents }).from(products).where(eq(products.id, a.productId));
  if (!p) throw new InventoryError("Producto no encontrado.");
  const valueCents = Math.round(Math.abs(q) * p.cost);
  const { adjust_approval_pesos: limit } = await getSettings();
  const needsApproval = !a.isAdmin && limit > 0 && valueCents >= limit * 100;
  return db.transaction(async (tx) => {
    if (needsApproval) {
      const [r] = await tx.insert(adjustmentRequests).values({
        productId: a.productId, locationId: a.locationId, qty: q, reason, reference: a.reference || null, note: a.note || null,
        valueCents, requestedBy: a.userId,
      }).returning({ id: adjustmentRequests.id });
      return { applied: false as const, requestId: r.id, valueCents };
    }
    await recordMovementTx(tx, { productId: a.productId, locationId: a.locationId, type: "adjustment", quantity: q, reason, reference: a.reference, note: a.note, userId: a.userId });
    return { applied: true as const };
  });
}

async function lockRequest(tx: Tx, id: number) {
  const [r] = await tx.select().from(adjustmentRequests).where(eq(adjustmentRequests.id, id)).for("update");
  if (!r) throw new InventoryError("Solicitud no encontrada.");
  if (r.status !== "pending") throw new InventoryError("Esta solicitud ya fue decidida.");
  return r;
}

export async function approveAdjustment(id: number, adminId: number) {
  return db.transaction(async (tx) => {
    const r = await lockRequest(tx, id);
    const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, adminId));
    const movementId = await recordMovementTx(tx, {
      productId: r.productId, locationId: r.locationId, type: "adjustment", quantity: r.qty, reason: r.reason,
      reference: r.reference, note: [r.note, `Aprobado por ${u?.name ?? "administrador"}`].filter(Boolean).join(" · "), userId: r.requestedBy,
    });
    await tx.update(adjustmentRequests).set({ status: "approved", reviewedBy: adminId, reviewedAt: new Date(), movementId }).where(eq(adjustmentRequests.id, id));
  });
}

export async function rejectAdjustment(id: number, adminId: number, note: string | null) {
  return db.transaction(async (tx) => {
    await lockRequest(tx, id);
    await tx.update(adjustmentRequests).set({ status: "rejected", reviewedBy: adminId, reviewedAt: new Date(), reviewNote: note || null }).where(eq(adjustmentRequests.id, id));
  });
}

export async function listAdjustmentRequests(status?: "pending" | "approved" | "rejected", limit = 50) {
  return db.select({
    id: adjustmentRequests.id, qty: adjustmentRequests.qty, reason: adjustmentRequests.reason, reference: adjustmentRequests.reference,
    note: adjustmentRequests.note, valueCents: adjustmentRequests.valueCents, status: adjustmentRequests.status,
    requestedAt: adjustmentRequests.requestedAt, reviewedAt: adjustmentRequests.reviewedAt, reviewNote: adjustmentRequests.reviewNote,
    productId: products.id, product: products.name, sku: products.sku, unit: products.unit, location: locations.name,
    requestedBy: users.name, requestedById: adjustmentRequests.requestedBy,
  }).from(adjustmentRequests)
    .innerJoin(products, eq(products.id, adjustmentRequests.productId))
    .innerJoin(locations, eq(locations.id, adjustmentRequests.locationId))
    .leftJoin(users, eq(users.id, adjustmentRequests.requestedBy))
    .where(status ? eq(adjustmentRequests.status, status) : undefined)
    .orderBy(desc(adjustmentRequests.id)).limit(limit);
}

export async function pendingAdjustments() {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(adjustmentRequests).where(eq(adjustmentRequests.status, "pending"));
  return r.n;
}

/* ───────────── Undoing a movement ───────────── */

export const movementLabel = (id: number) => `MOV-${String(id).padStart(5, "0")}`;

/** Why a movement can't be undone here (null = it can). */
export function cannotReverse(m: { type: string; source: string; reversesId: number | null; reversedBy: number | null }) {
  if (m.reversesId) return "Este movimiento ya es una anulación.";
  if (m.reversedBy) return "Este movimiento ya fue anulado.";
  if (m.type === "sale" || m.source === "order") return "Viene de un pedido: se corrige desde el pedido («Anular despacho»).";
  if (m.source === "po") return "Viene de recibir una orden de compra: se corrige con un ajuste.";
  if (m.source === "import") return "Viene de recibir un contenedor: se corrige con un ajuste.";
  if (m.source === "count") return "Viene de un conteo aprobado: se corrige con otro conteo o un ajuste.";
  return null;
}

/**
 * Undoes a movement entered by mistake: writes the exact opposite (both rows for a transfer), linked to the original,
 * so the history keeps both. Only for movements typed in by hand.
 */
export async function reverseMovement(id: number, userId: number, why: string) {
  const reason = why.trim();
  if (reason.length < 3) throw new InventoryError("Escribe por qué se anula.");
  return db.transaction(async (tx) => {
    const [m] = await tx.select().from(stockMovements).where(eq(stockMovements.id, id)).for("update");
    if (!m) throw new InventoryError("Movimiento no encontrado.");
    const rows = m.transferGroup
      ? await tx.select().from(stockMovements).where(eq(stockMovements.transferGroup, m.transferGroup)).orderBy(asc(stockMovements.id)).for("update")
      : [m];
    const done = await tx.select({ id: stockMovements.reversesId }).from(stockMovements).where(inArray(stockMovements.reversesId, rows.map((r) => r.id)));
    for (const r of rows) {
      const why = cannotReverse({ ...r, reversedBy: done.some((d) => d.id === r.id) ? 1 : null });
      if (why) throw new InventoryError(why);
    }
    // Take stock out first (a transfer: from the destination), so a shortfall stops before anything is written.
    const ordered = [...rows].sort((a, b) => b.qtyChange - a.qtyChange);
    for (const r of ordered) {
      await insertRawMovementTx(tx, {
        productId: r.productId, locationId: r.locationId, type: r.type, quantity: Math.abs(r.qtyChange),
        unitCostCents: r.unitCostCents, unitPriceCents: r.unitPriceCents, reference: `ANULA ${movementLabel(r.id)}`,
        note: reason, userId, reason: "anulacion", source: "reversal",
      }, { delta: -r.qtyChange, reversesId: r.id, transferGroup: r.transferGroup ? `anula-${r.transferGroup}` : undefined });
    }
    return rows.length;
  });
}

export async function getMovement(id: number) {
  const [m] = await db.select({
    id: stockMovements.id, createdAt: stockMovements.createdAt, type: stockMovements.type, qtyChange: stockMovements.qtyChange,
    unitCostCents: stockMovements.unitCostCents, unitPriceCents: stockMovements.unitPriceCents, reference: stockMovements.reference,
    note: stockMovements.note, reason: stockMovements.reason, source: stockMovements.source, reversesId: stockMovements.reversesId,
    transferGroup: stockMovements.transferGroup,
    reversedBy: sql<number | null>`(select r.id from ${stockMovements} r where r.reverses_id = ${stockMovements.id})`,
    productId: products.id, product: products.name, sku: products.sku, unit: products.unit, location: locations.name, userName: users.name,
  }).from(stockMovements)
    .innerJoin(products, eq(products.id, stockMovements.productId))
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .leftJoin(users, eq(users.id, stockMovements.userId))
    .where(eq(stockMovements.id, id));
  return m ?? null;
}

/* ───────────── Shrinkage report ───────────── */

const localDay = sql`(${stockMovements.createdAt} at time zone 'UTC' at time zone 'America/Bogota')::date`;
/** Real adjustments only: reversals and the movements they undid cancel out and are left out. */
const realAdjust = sql`${stockMovements.type} = 'adjustment' and ${stockMovements.reversesId} is null
  and not exists (select 1 from stock_movements r where r.reverses_id = ${stockMovements.id})`;

export async function shrinkage(from: string, to: string) {
  const where = sql`${realAdjust} and ${localDay} >= ${from}::date and ${localDay} <= ${to}::date`;
  const byReason = await db.select({
    reason: sql<string>`coalesce(${stockMovements.reason}, 'sin_motivo')`,
    outUnits: sql<number>`coalesce(sum(case when ${stockMovements.qtyChange} < 0 then -${stockMovements.qtyChange} end), 0)::float8`,
    inUnits: sql<number>`coalesce(sum(case when ${stockMovements.qtyChange} > 0 then ${stockMovements.qtyChange} end), 0)::float8`,
    value: sql<number>`coalesce(sum(${stockMovements.qtyChange} * coalesce(${stockMovements.unitCostCents}, 0)), 0)::float8`,
    n: sql<number>`count(*)::int`,
  }).from(stockMovements).where(where).groupBy(sql`1`).orderBy(sql`4`);
  const byUser = await db.select({
    user: sql<string>`coalesce(${users.name}, '—')`,
    value: sql<number>`coalesce(sum(${stockMovements.qtyChange} * coalesce(${stockMovements.unitCostCents}, 0)), 0)::float8`,
    n: sql<number>`count(*)::int`,
  }).from(stockMovements).leftJoin(users, eq(users.id, stockMovements.userId)).where(where).groupBy(sql`1`).orderBy(sql`2`);
  return { byReason, byUser };
}

/* ───────────── Warehouse health ───────────── */

export async function warehouseHealth() {
  const [r] = await db.execute<{
    stock_value: number; stock_units: number; cogs90: number; dead_value: number; dead_n: number;
    loss_value: number; loss_units: number; acc: number | null; acc_counts: number;
  }>(sql`
    with stock as (
      select p.id, p.cost_cents, p.created_at, coalesce(sum(m.qty_change), 0)::float8 as qty
      from ${products} p left join ${stockMovements} m on m.product_id = p.id
      where p.active group by p.id
    ), sold as (
      select distinct product_id from ${stockMovements} where type = 'sale' and created_at >= now() - interval '90 days'
    )
    select
      coalesce((select sum(qty * cost_cents) from stock where qty > 0), 0)::float8 as stock_value,
      coalesce((select sum(qty) from stock where qty > 0), 0)::float8 as stock_units,
      coalesce((select sum(-qty_change * coalesce(unit_cost_cents, 0)) from ${stockMovements} where type = 'sale' and created_at >= now() - interval '90 days'), 0)::float8 as cogs90,
      coalesce((select sum(qty * cost_cents) from stock where qty > 0 and created_at < now() - interval '90 days' and id not in (select product_id from sold)), 0)::float8 as dead_value,
      (select count(*) from stock where qty > 0 and created_at < now() - interval '90 days' and id not in (select product_id from sold))::int as dead_n,
      coalesce((select sum(-m.qty_change * coalesce(m.unit_cost_cents, 0)) from ${stockMovements} m
        where m.type = 'adjustment' and m.qty_change < 0 and m.reverses_id is null
          and not exists (select 1 from ${stockMovements} r where r.reverses_id = m.id)
          and (m.created_at at time zone 'UTC' at time zone 'America/Bogota') >= date_trunc('month', now() at time zone 'America/Bogota')), 0)::float8 as loss_value,
      coalesce((select sum(-m.qty_change) from ${stockMovements} m
        where m.type = 'adjustment' and m.qty_change < 0 and m.reverses_id is null
          and not exists (select 1 from ${stockMovements} r where r.reverses_id = m.id)
          and (m.created_at at time zone 'UTC' at time zone 'America/Bogota') >= date_trunc('month', now() at time zone 'America/Bogota')), 0)::float8 as loss_units,
      (select sum(c.accuracy * (select count(*) from count_lines l where l.count_id = c.id)) / nullif(sum((select count(*) from count_lines l where l.count_id = c.id)), 0)
        from ${counts} c where c.status = 'approved' and c.accuracy is not null and c.reviewed_at >= now() - interval '90 days')::float8 as acc,
      (select count(*) from ${counts} c where c.status = 'approved' and c.reviewed_at >= now() - interval '90 days')::int as acc_counts`);
  const dailyCogs = r.cogs90 / 90;
  return {
    stockValue: r.stock_value, stockUnits: r.stock_units, cogs90: r.cogs90,
    /** Times the stock turns over in a year at the last 90 days' pace. */
    turnover: r.stock_value > 0 && r.cogs90 > 0 ? (r.cogs90 * (365 / 90)) / r.stock_value : null,
    /** How many days the current stock lasts at that pace. */
    daysOfStock: dailyCogs > 0 ? Math.round(r.stock_value / dailyCogs) : null,
    accuracy: r.acc, accuracyCounts: r.acc_counts,
    lossValue: r.loss_value, lossUnits: r.loss_units,
    deadValue: r.dead_value, deadCount: r.dead_n,
  };
}


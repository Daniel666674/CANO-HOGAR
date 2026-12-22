// Fabric by the roll: stock in meters is rolls × meters per roll. Either every roll has the same length (fixed), or the
// rolls vary and meters per roll is an average blended with each entry and recalibrated when the warehouse measures.
// This file lists the products that go by the roll (or look like they should), suggests the meters of each one
// from its name or the names of the products unified into it, and saves what the warehouse confirms.

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { productMeterHistory, products, stockMovements, users } from "@/db/schema";
import { InventoryError, setMetersPerRoll } from "@/lib/inventory";
import { metersFromName, round3 } from "@/lib/units";

export interface RollRow {
  id: number; sku: string; name: string; unit: string; category: string | null;
  qty: number; metersPerRoll: number | null;
  /** The rolls vary: metersPerRoll is an average that moves with each entry. */
  metersAvg: boolean;
  /** Meters per roll read from the name (or the names of the products unified into it), if any says it. */
  suggested: number | null;
  /** Not in the unit "rollo" yet, but its name says it is one. */
  looksLikeRoll: boolean;
}

/** Active products sold by the roll, plus those whose name says «rollo» while their unit is still «unidad». */
export async function rollProducts(): Promise<RollRow[]> {
  const qty = sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8`;
  const rows = await db
    .select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, category: products.category, metersPerRoll: products.metersPerRoll, metersAvg: products.metersAvg, qty })
    .from(products)
    .leftJoin(stockMovements, eq(stockMovements.productId, products.id))
    .where(and(eq(products.active, true), sql`(${products.unit} = 'rollo' or (${products.unit} in ('und', 'paq') and ${products.name} ilike '%rollo%'))`))
    .groupBy(products.id)
    .orderBy(products.name);
  if (!rows.length) return [];
  const sources = await db.select({ to: products.mergedInto, name: products.name }).from(products)
    .where(inArray(products.mergedInto, rows.map((r) => r.id)));
  return rows.map((r) => {
    const own = metersFromName(r.name);
    // The most common length among the products unified into this one (the old colors usually said it).
    const counts = new Map<number, number>();
    for (const s of sources) if (s.to === r.id) { const m = metersFromName(s.name); if (m) counts.set(m, (counts.get(m) ?? 0) + 1); }
    const fromSources = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return { ...r, suggested: own ?? fromSources, looksLikeRoll: r.unit !== "rollo" };
  });
}

export interface RollChange {
  id: number;
  /** Fixed length (every roll the same) or the average of rolls that vary. */
  mode?: "fijo" | "promedio";
  metersPerRoll: number | null;
  /** Average mode: the real total meters in stock today (measured); the average becomes total ÷ rolls. */
  totalMeters?: number | null;
  toRoll?: boolean;
}

/**
 * Saves meters per roll. A product moved to the unit «rollo» keeps its quantities (they were already counted
 * one per roll). Meters only stay on products in rolls. Every change is kept in product_meter_history.
 * Returns how many products changed.
 */
export async function saveRollMeters(changes: RollChange[], userId: number | null = null) {
  const ids = changes.map((c) => c.id);
  if (!ids.length) return 0;
  const qty = sql<number>`coalesce((select sum(m.qty_change) from stock_movements m where m.product_id = products.id), 0)::float8`;
  const cur = await db.select({ id: products.id, name: products.name, unit: products.unit, metersPerRoll: products.metersPerRoll, metersAvg: products.metersAvg, active: products.active, qty })
    .from(products).where(inArray(products.id, ids));
  const byId = new Map(cur.map((p) => [p.id, p]));
  const ok = (m: number | null | undefined) => m != null && Number.isFinite(m) && m > 0 && m <= 100000;
  let n = 0;
  await db.transaction(async (tx) => {
    for (const c of changes) {
      const p = byId.get(c.id);
      if (!p || !p.active) continue;
      const unit = c.toRoll && (p.unit === "und" || p.unit === "paq") ? "rollo" : p.unit;
      const avg = unit === "rollo" && (c.mode ? c.mode === "promedio" : p.metersAvg);
      let next = ok(c.metersPerRoll) ? round3(c.metersPerRoll!) : null;
      let ref = "Edición manual";
      if (avg && c.totalMeters != null) {
        if (!Number.isFinite(c.totalMeters) || c.totalMeters <= 0) throw new InventoryError(`${p.name}: los metros totales deben ser más de 0.`);
        if (p.qty <= 0) throw new InventoryError(`${p.name}: no tiene rollos en bodega, así que no se puede sacar un promedio de los metros totales. Escribe los metros por rollo.`);
        const per = round3(c.totalMeters / p.qty);
        if (!ok(per)) throw new InventoryError(`${p.name}: revisa los metros totales, saldrían ${per} m por rollo.`);
        next = per;
        ref = `Medición: ${fmt(c.totalMeters)} m en ${fmt(p.qty)} rollos`;
      }
      if (unit !== "rollo") next = null;
      if (unit === p.unit && next === (p.metersPerRoll ?? null) && avg === p.metersAvg) continue;
      await tx.update(products).set({ unit, metersAvg: avg }).where(eq(products.id, c.id));
      if (next !== (p.metersPerRoll ?? null)) {
        if (next == null) await tx.update(products).set({ metersPerRoll: null }).where(eq(products.id, c.id));
        else await setMetersPerRoll(tx, c.id, p.metersPerRoll ?? null, next, p.qty, ref, userId);
      }
      n++;
    }
  });
  return n;
}

/** The last changes of a product's meters per roll (entries, measurements, edits), newest first. */
export async function meterHistory(productId: number, limit = 20) {
  return db.select({
    id: productMeterHistory.id, oldMeters: productMeterHistory.oldMeters, newMeters: productMeterHistory.newMeters,
    rolls: productMeterHistory.rolls, ref: productMeterHistory.ref, changedAt: productMeterHistory.changedAt, userName: users.name,
  }).from(productMeterHistory).leftJoin(users, eq(users.id, productMeterHistory.userId))
    .where(eq(productMeterHistory.productId, productId)).orderBy(desc(productMeterHistory.changedAt), desc(productMeterHistory.id)).limit(limit);
}

const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);

/** Totals for the home page: rolls in stock, their meters, and products in rolls still without meters per roll. */
export async function rollTotals() {
  const [r] = await db.execute<{ products: number; rolls: number; meters: number; missing: number; approx: boolean | null }>(sql`
    select count(*)::int as products,
      coalesce(sum(s.qty), 0)::float8 as rolls,
      coalesce(sum(s.qty * p.meters_per_roll), 0)::float8 as meters,
      count(*) filter (where p.meters_per_roll is null)::int as missing,
      bool_or(p.meters_avg and p.meters_per_roll is not null) as approx
    from ${products} p
    left join (select product_id, sum(qty_change) as qty from ${stockMovements} group by product_id) s on s.product_id = p.id
    where p.active and p.unit = 'rollo'`);
  return { products: r?.products ?? 0, rolls: r?.rolls ?? 0, meters: Math.round(r?.meters ?? 0), missing: r?.missing ?? 0, approx: !!r?.approx };
}

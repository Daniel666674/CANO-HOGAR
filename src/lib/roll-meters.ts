// Fabric by the roll: every roll of a product has the same length, so its stock in meters is rolls × meters per roll.
// This file lists the products that go by the roll (or look like they should), suggests the meters of each one
// from its name or the names of the products unified into it, and saves what the warehouse confirms.

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { products, stockMovements } from "@/db/schema";
import { metersFromName, round3 } from "@/lib/units";

export interface RollRow {
  id: number; sku: string; name: string; unit: string; category: string | null;
  qty: number; metersPerRoll: number | null;
  /** Meters per roll read from the name (or the names of the products unified into it), if any says it. */
  suggested: number | null;
  /** Not in the unit "rollo" yet, but its name says it is one. */
  looksLikeRoll: boolean;
}

/** Active products sold by the roll, plus those whose name says «rollo» while their unit is still «unidad». */
export async function rollProducts(): Promise<RollRow[]> {
  const qty = sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8`;
  const rows = await db
    .select({ id: products.id, sku: products.sku, name: products.name, unit: products.unit, category: products.category, metersPerRoll: products.metersPerRoll, qty })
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

export interface RollChange { id: number; metersPerRoll: number | null; toRoll?: boolean }

/**
 * Saves meters per roll. A product moved to the unit «rollo» keeps its quantities (they were already counted
 * one per roll). Meters only stay on products in rolls. Returns how many products changed.
 */
export async function saveRollMeters(changes: RollChange[]) {
  const ids = changes.map((c) => c.id);
  if (!ids.length) return 0;
  const cur = await db.select({ id: products.id, unit: products.unit, metersPerRoll: products.metersPerRoll, active: products.active })
    .from(products).where(inArray(products.id, ids));
  const byId = new Map(cur.map((p) => [p.id, p]));
  let n = 0;
  await db.transaction(async (tx) => {
    for (const c of changes) {
      const p = byId.get(c.id);
      if (!p || !p.active) continue;
      const meters = c.metersPerRoll != null && Number.isFinite(c.metersPerRoll) && c.metersPerRoll > 0 && c.metersPerRoll <= 100000 ? round3(c.metersPerRoll) : null;
      const unit = c.toRoll && (p.unit === "und" || p.unit === "paq") ? "rollo" : p.unit;
      const next = unit === "rollo" ? meters : null;
      if (unit === p.unit && next === (p.metersPerRoll ?? null)) continue;
      await tx.update(products).set({ unit, metersPerRoll: next }).where(eq(products.id, c.id));
      n++;
    }
  });
  return n;
}

/** Totals for the home page: rolls in stock, their meters, and products in rolls still without meters per roll. */
export async function rollTotals() {
  const [r] = await db.execute<{ products: number; rolls: number; meters: number; missing: number }>(sql`
    select count(*)::int as products,
      coalesce(sum(s.qty), 0)::float8 as rolls,
      coalesce(sum(s.qty * p.meters_per_roll), 0)::float8 as meters,
      count(*) filter (where p.meters_per_roll is null)::int as missing
    from ${products} p
    left join (select product_id, sum(qty_change) as qty from ${stockMovements} group by product_id) s on s.product_id = p.id
    where p.active and p.unit = 'rollo'`);
  return { products: r?.products ?? 0, rolls: r?.rolls ?? 0, meters: Math.round(r?.meters ?? 0), missing: r?.missing ?? 0 };
}

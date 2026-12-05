// Physical counts with approval:
//   open (warehouse counts, saved as they go) -> submitted (waiting) -> approved (adjustments made) | cancelled.
// The count is "blind": whoever counts doesn't see what the system expects. An administrator sees the differences
// and approves them.
//
// Stock keeps moving while people count. Each counted quantity remembers when it was written; on approval the
// product ends at  counted + (real movements after that moment), so a sale made after counting is not undone.
// Corrections from other counts are not "real movements", so two counts of the same shelf never adjust twice.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { countLines, counts, locations, products, stockMovements, users } from "@/db/schema";
import { InventoryError, recordMovementTx, type Tx } from "@/lib/inventory";
import { allowsDecimals, round3, unitShort } from "@/lib/units";

export const COUNT_STATUS_LABEL = { open: "Contando", submitted: "Por aprobar", approved: "Aprobado", cancelled: "Descartado" } as const;
export const countLabel = (id: number) => `CON-${String(id).padStart(4, "0")}`;
/** Reference on the adjustment movements a count makes (also how they are told apart from real movements). */
const REF = (id: number) => `Conteo ${countLabel(id)}`;
const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);

/** category: count only that category (cycle count); empty = the whole warehouse. */
export async function startCount(input: { locationId: number; userId: number; note?: string | null; category?: string | null }) {
  const category = input.category?.trim() || null;
  return db.transaction(async (tx) => {
    const [loc] = await tx.select().from(locations).where(eq(locations.id, input.locationId)).for("update");
    if (!loc || !loc.active) throw new InventoryError("Elige una bodega activa.");
    // Two counts may run at once in a warehouse only if they are of different categories.
    const open = await tx.select({ id: counts.id, category: counts.category }).from(counts)
      .where(and(eq(counts.locationId, loc.id), inArray(counts.status, ["open", "submitted"])));
    const busy = open.find((o) => !o.category || !category || o.category === category);
    if (busy) throw new InventoryError(`Ya hay un conteo abierto en ${loc.name}${busy.category ? ` de ${busy.category}` : ""} (${countLabel(busy.id)}). Termínalo o descártalo primero.`);
    const [c] = await tx.insert(counts).values({ locationId: loc.id, category, note: input.note || null, createdBy: input.userId }).returning({ id: counts.id });
    return c.id;
  });
}

async function lockCount(tx: Tx, id: number) {
  const [c] = await tx.select().from(counts).where(eq(counts.id, id)).for("update");
  if (!c) throw new InventoryError("Conteo no encontrado.");
  return c;
}

/** Saves counted quantities (null = clear). Only rows whose quantity changed get a new time. */
export async function saveCountLines(countId: number, userId: number, entries: { productId: number; counted: number | null }[]) {
  return db.transaction(async (tx) => {
    const c = await lockCount(tx, countId);
    if (c.status !== "open") throw new InventoryError("Este conteo ya fue enviado: no se puede modificar.");
    const ids = [...new Set(entries.map((e) => e.productId))];
    if (ids.length === 0) return 0;
    const prods = new Map((await tx.select().from(products).where(inArray(products.id, ids))).map((p) => [p.id, p]));
    const existing = new Map((await tx.select().from(countLines).where(and(eq(countLines.countId, countId), inArray(countLines.productId, ids)))).map((l) => [l.productId, l]));
    let changed = 0;
    for (const e of entries) {
      const p = prods.get(e.productId);
      if (!p) throw new InventoryError("Uno de los productos no existe.");
      const old = existing.get(e.productId);
      if (e.counted == null) {
        if (old) { await tx.delete(countLines).where(eq(countLines.id, old.id)); changed++; }
        continue;
      }
      const q = round3(e.counted);
      if (!Number.isFinite(q) || q < 0) throw new InventoryError(`Cantidad inválida para «${p.name}».`);
      if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se cuenta en ${unitShort(p.unit)}: usa un número entero.`);
      if (old && round3(old.counted) === q) continue;
      if (old) await tx.update(countLines).set({ counted: q, countedAt: new Date(), countedBy: userId }).where(eq(countLines.id, old.id));
      else await tx.insert(countLines).values({ countId, productId: p.id, counted: q, countedBy: userId });
      changed++;
    }
    return changed;
  });
}

export async function submitCount(countId: number, userId: number) {
  return db.transaction(async (tx) => {
    const c = await lockCount(tx, countId);
    if (c.status !== "open") throw new InventoryError("Este conteo ya fue enviado.");
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(countLines).where(eq(countLines.countId, countId));
    if (n === 0) throw new InventoryError("Todavía no has contado ningún producto.");
    await tx.update(counts).set({ status: "submitted", submittedBy: userId, submittedAt: new Date() }).where(eq(counts.id, countId));
  });
}

/** An administrator sends it back to recount (the quantities already written stay). */
export async function reopenCount(countId: number, note: string | null) {
  return db.transaction(async (tx) => {
    const c = await lockCount(tx, countId);
    if (c.status !== "submitted") throw new InventoryError("Solo se puede devolver un conteo que está por aprobar.");
    await tx.update(counts).set({ status: "open", submittedAt: null, submittedBy: null, reviewNote: note || null }).where(eq(counts.id, countId));
  });
}

export async function cancelCount(countId: number, userId: number, note: string | null) {
  return db.transaction(async (tx) => {
    const c = await lockCount(tx, countId);
    if (c.status !== "open" && c.status !== "submitted") throw new InventoryError("Este conteo ya está cerrado.");
    await tx.update(counts).set({ status: "cancelled", reviewedBy: userId, reviewedAt: new Date(), reviewNote: note || null }).where(eq(counts.id, countId));
  });
}

/** Real stock movement of a product in a warehouse after a moment (count corrections excluded). */
const movedSince = (tx: Tx | typeof db, productId: number, locationId: number, countLineId: number) =>
  tx.select({ q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` }).from(stockMovements).where(and(
    eq(stockMovements.productId, productId), eq(stockMovements.locationId, locationId),
    sql`${stockMovements.createdAt} > (select ${countLines.countedAt} from ${countLines} where ${countLines.id} = ${countLineId})`,
    sql`not (${stockMovements.type} = 'adjustment' and coalesce(${stockMovements.reference}, '') like 'Conteo%')`,
  )).then((r) => r[0].q);

const stockNow = (tx: Tx | typeof db, productId: number, locationId: number) =>
  tx.select({ q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` }).from(stockMovements)
    .where(and(eq(stockMovements.productId, productId), eq(stockMovements.locationId, locationId))).then((r) => r[0].q);

/** What approving would do, line by line: system quantity when it was counted, counted, difference. */
async function plan(tx: Tx | typeof db, countId: number, locationId: number) {
  const lines = await tx.select({
    id: countLines.id, productId: countLines.productId, counted: countLines.counted, countedAt: countLines.countedAt,
    name: products.name, sku: products.sku, unit: products.unit, category: products.category, costCents: products.costCents,
  }).from(countLines).innerJoin(products, eq(products.id, countLines.productId))
    .where(eq(countLines.countId, countId)).orderBy(asc(products.category), asc(products.name));
  const out = [];
  for (const l of lines) {
    const [now, since] = await Promise.all([stockNow(tx, l.productId, locationId), movedSince(tx, l.productId, locationId, l.id)]);
    const system = round3(now - since); // what the system had when this product was counted
    const target = Math.max(0, round3(l.counted + since));
    out.push({ ...l, system, now, since, diff: round3(l.counted - system), adjust: round3(target - now) });
  }
  return out;
}
export type CountPlanRow = Awaited<ReturnType<typeof plan>>[number];

/** A difference big enough that it should be counted again before approving (pct of the system quantity; any difference when it had none). */
export const needsRecount = (r: { diff: number; system: number }, pct: number) =>
  r.diff !== 0 && Math.abs(r.diff) >= 1 && Math.abs(r.diff) > (Math.max(0, r.system) * pct) / 100;

/** % of counted products with no difference. */
export const accuracyOf = (rows: { diff: number }[]) => (rows.length ? Math.round((rows.filter((r) => r.diff === 0).length / rows.length) * 10000) / 100 : null);

export async function approveCount(countId: number, userId: number, opts: { recountPct?: number; recounted?: boolean } = {}) {
  return db.transaction(async (tx) => {
    const c = await lockCount(tx, countId);
    if (c.status !== "submitted") throw new InventoryError(c.status === "approved" ? "Este conteo ya fue aprobado." : "Este conteo no está por aprobar.");
    // Lock the products in a fixed order so a sale can't slip in between reading and adjusting.
    const ids = (await tx.select({ id: countLines.productId }).from(countLines).where(eq(countLines.countId, countId))).map((r) => r.id).sort((a, b) => a - b);
    if (ids.length) await tx.select({ id: products.id }).from(products).where(inArray(products.id, ids)).orderBy(asc(products.id)).for("update");
    const rows = await plan(tx, countId, c.locationId);
    const big = opts.recountPct != null ? rows.filter((r) => needsRecount(r, opts.recountPct!)) : [];
    if (big.length && !opts.recounted) {
      throw new InventoryError(`${big.length === 1 ? "Un producto tiene" : `${big.length} productos tienen`} una diferencia grande. Devuélvelo para recontar, o confirma que ya se recontó.`);
    }
    let adjusted = 0, units = 0;
    for (const r of rows) {
      if (r.adjust === 0) continue;
      await recordMovementTx(tx, {
        productId: r.productId, locationId: c.locationId, type: "adjustment", quantity: r.adjust,
        reference: REF(countId), note: `Contado: ${fmt(r.counted)} · sistema: ${fmt(r.system)}`, userId, source: "count", reason: "conteo",
      });
      await tx.update(countLines).set({ applied: r.adjust }).where(eq(countLines.id, r.id));
      adjusted++; units += Math.abs(r.adjust);
    }
    await tx.update(counts).set({ status: "approved", reviewedBy: userId, reviewedAt: new Date(), adjusted, accuracy: accuracyOf(rows) }).where(eq(counts.id, countId));
    return { adjusted, units };
  });
}

/* ───────────── Queries ───────────── */

export async function getCount(id: number) {
  const [c] = await db.select().from(counts).where(eq(counts.id, id));
  if (!c) return null;
  const [location] = await db.select().from(locations).where(eq(locations.id, c.locationId));
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
  const nm = (u: number | null) => (u ? names.get(u) ?? null : null);
  return { ...c, location, createdByName: nm(c.createdBy), submittedByName: nm(c.submittedBy), reviewedByName: nm(c.reviewedBy) };
}

export const countPlan = (countId: number, locationId: number) => plan(db, countId, locationId);

export async function countedLines(countId: number) {
  return db.select({ productId: countLines.productId, counted: countLines.counted, applied: countLines.applied })
    .from(countLines).where(eq(countLines.countId, countId));
}

/** Raw queries return timestamps as the database text ("YYYY-MM-DD hh:mm:ss", UTC). */
const toDate = (v: unknown) => (v == null ? null : v instanceof Date ? v : new Date(String(v).replace(" ", "T") + (/[Z+]/.test(String(v).slice(10)) ? "" : "Z")));

export async function listCounts(limit = 30) {
  const rows = await db.execute<{
    id: number; status: keyof typeof COUNT_STATUS_LABEL; note: string | null; location: string; created_at: Date; created_by: string | null; category: string | null; accuracy: number | null;
    submitted_at: Date | null; reviewed_at: Date | null; reviewed_by: string | null; lines: number; adjusted: number | null;
  }>(sql`
    select c.id, c.status, c.note, c.category, c.accuracy::float8 as accuracy, l.name as location, c.created_at, u.name as created_by, c.submitted_at, c.reviewed_at,
           r.name as reviewed_by, c.adjusted, (select count(*) from ${countLines} cl where cl.count_id = c.id)::int as lines
    from ${counts} c join ${locations} l on l.id = c.location_id
    left join ${users} u on u.id = c.created_by left join ${users} r on r.id = c.reviewed_by
    order by (c.status in ('open', 'submitted')) desc, c.id desc limit ${limit}`);
  return rows.map((r) => ({ ...r, created_at: toDate(r.created_at)!, submitted_at: toDate(r.submitted_at), reviewed_at: toDate(r.reviewed_at) }));
}

export async function countsWaiting() {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(counts).where(eq(counts.status, "submitted"));
  return r.n;
}


/* ───────────── Cycle counting ───────────── */

/** Days between counts of a category, by its most important product (ABC by sales of the last 90 days). */
export const CYCLE_DAYS = { A: 30, B: 60, C: 90 } as const;

/**
 * One row per category with stock: its class, when it was last counted (a whole-warehouse count covers every category)
 * and when it is due. Sorted with the most overdue first.
 */
export async function cycleSchedule(locationId?: number) {
  const rows = await db.execute<{ category: string; products: number; units: number; cls: "A" | "B" | "C"; last: string | null }>(sql`
    with stock as (
      select p.id, coalesce(p.category, 'Sin categoría') as category, coalesce(sum(m.qty_change), 0) as qty
      from ${products} p left join ${stockMovements} m on m.product_id = p.id ${locationId ? sql`and m.location_id = ${locationId}` : sql``}
      where p.active group by p.id
    ), rev as (
      select product_id, sum(-qty_change * coalesce(unit_price_cents, 0)) as revenue from ${stockMovements}
      where type = 'sale' and created_at >= now() - interval '90 days' group by product_id
    ), ranked as (
      select product_id, sum(revenue) over (order by revenue desc rows between unbounded preceding and 1 preceding) / nullif(sum(revenue) over (), 0) as before
      from rev where revenue > 0
    ), cls as (
      select s.category, count(*)::int as products, sum(s.qty)::float8 as units,
        min(case when r.product_id is null then 'C' when coalesce(r.before, 0) < 0.8 then 'A' when r.before < 0.95 then 'B' else 'C' end) as cls
      from stock s left join ranked r on r.product_id = s.id
      where s.qty > 0 group by s.category
    )
    select cls.category, cls.products, cls.units, cls.cls,
      to_char((select max(c.reviewed_at) from ${counts} c where c.status = 'approved'
        ${locationId ? sql`and c.location_id = ${locationId}` : sql``}
        and (c.category is null or c.category = cls.category)) at time zone 'UTC' at time zone 'America/Bogota', 'YYYY-MM-DD') as last
    from cls`);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
  return rows.map((r) => {
    const every = CYCLE_DAYS[r.cls];
    const due = r.last ? addDays(r.last, every) : null;
    const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(today)) / 864e5) : null;
    const state = daysLeft == null || daysLeft < 0 ? "late" as const : daysLeft <= 7 ? "soon" as const : "ok" as const;
    return { ...r, every, due, daysLeft, state };
  }).sort((a, b) => (a.daysLeft ?? -9999) - (b.daysLeft ?? -9999) || a.category.localeCompare(b.category));
}
export type CycleRow = Awaited<ReturnType<typeof cycleSchedule>>[number];

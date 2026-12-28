import { nextInternalBarcode } from "@/lib/internal-barcode";
import { codeProblem } from "@/lib/code-check";
import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { locations, productPacks, products, productMeterHistory, stockMovements, suppliers, movementType, users } from "@/db/schema";
import { parseAmount } from "@/lib/csv";
import { allowsDecimals, normalizeUnit, round3, unitShort } from "@/lib/units";

export type MovementType = (typeof movementType.enumValues)[number];

const SIGN: Record<Exclude<MovementType, "adjustment">, 1 | -1> = {
  purchase: 1, return: 1, transfer_in: 1, sale: -1, transfer_out: -1,
};

export { InventoryError } from "@/lib/errors";
import { InventoryError } from "@/lib/errors";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Movement timestamps are stored in UTC; reports group by Colombian calendar days. */
const localTs = sql`(${stockMovements.createdAt} at time zone 'UTC' at time zone 'America/Bogota')`;
const dayRange = (from?: string, to?: string): SQL[] => {
  const c: SQL[] = [];
  if (from) c.push(sql`${localTs} >= ${from}::date`);
  if (to) c.push(sql`${localTs} < (${to}::date + 1)`);
  return c;
};

/* ───────────────────────── Ledger ───────────────────────── */

/** Labels the next cost change in this transaction for product_cost_history (filled by a trigger). */
export async function costTag(tx: Tx | typeof db, ref: string, userId?: number | null) {
  await tx.execute(sql`select set_config('app.cost_ref', ${ref.slice(0, 120)}, true), set_config('app.cost_user', ${userId ? String(userId) : ""}, true)`);
}

async function currentStock(tx: Tx, productId: number, locationId: number) {
  const [row] = await tx
    .select({ qty: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
    .from(stockMovements)
    .where(and(eq(stockMovements.productId, productId), eq(stockMovements.locationId, locationId)));
  return row.qty;
}

export interface MovementInput {
  productId: number;
  locationId: number;
  type: MovementType;
  /** Positive for every type except "adjustment", where it is signed. */
  quantity: number;
  unitCostCents?: number | null;
  unitPriceCents?: number | null;
  reference?: string | null;
  note?: string | null;
  /** Who recorded it. */
  userId?: number | null;
  /** Why (adjustments): see ADJUST_REASONS in lib/control. */
  reason?: string | null;
  /** Which part of the app made it (manual, order, import, count, reversal). */
  source?: string;
  /** Fabric with average meters per roll: the total meters of the rolls coming in (blends the average). */
  meters?: number | null;
}

/** Internal: a reversal stores the exact opposite of a row, whatever its type's usual sign. */
interface RawOpts { transferGroup?: string; delta?: number; reversesId?: number }

const fmt = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);

/** Changes the meters per roll of a product and records why in product_meter_history. */
export async function setMetersPerRoll(tx: Tx | typeof db, productId: number, old: number | null, next: number, rolls: number | null, ref: string, userId?: number | null) {
  await tx.update(products).set({ metersPerRoll: next }).where(eq(products.id, productId));
  await tx.insert(productMeterHistory).values({ productId, oldMeters: old, newMeters: next, rolls: rolls == null ? null : round3(rolls), ref: ref.slice(0, 200), userId: userId ?? null });
}

async function insertMovement(tx: Tx, m: MovementInput, opts: RawOpts = {}) {
  const q = round3(m.quantity);
  if (!Number.isFinite(q) || q === 0) throw new InventoryError("La cantidad debe ser un número distinto de cero.");
  const transferGroup = opts.transferGroup;
  let delta: number;
  if (opts.delta != null) delta = round3(opts.delta);
  else if (m.type === "adjustment") delta = q;
  else {
    if (q < 0) throw new InventoryError("La cantidad debe ser positiva.");
    delta = q * SIGN[m.type];
  }

  // Lock the product row so concurrent movements for it are serialized.
  const [prod] = await tx
    .select({ cost: products.costCents, price: products.priceCents, active: products.active, unit: products.unit, mpr: products.metersPerRoll, metersAvg: products.metersAvg })
    .from(products).where(eq(products.id, m.productId)).for("update");
  if (!prod) throw new InventoryError("Producto no encontrado.");
  if (!allowsDecimals(prod.unit) && !Number.isInteger(q)) {
    throw new InventoryError(`Este producto se maneja por ${unitShort(prod.unit)}: la cantidad debe ser un número entero.`);
  }

  const [loc] = await tx.select({ id: locations.id, active: locations.active }).from(locations).where(eq(locations.id, m.locationId));
  if (!loc) throw new InventoryError("Bodega no encontrada.");
  // An inactive warehouse can still be emptied, but nothing new goes in.
  if (!loc.active && delta > 0) throw new InventoryError("Esa bodega está inactiva: no puede recibir mercancía.");

  if (delta < 0) {
    const have = await currentStock(tx, m.productId, m.locationId);
    if (round3(have + delta) < 0) {
      throw new InventoryError(`Stock insuficiente: hay ${fmt(have)} ${unitShort(prod.unit)} y se intentó sacar ${fmt(-delta)}.`);
    }
  }

  const unitCost = m.unitCostCents ?? prod.cost;
  // Tells the cost-history trigger what changed the cost (only read if the cost actually changes).
  const tagCost = () => costTag(tx, `${m.type === "return" ? "Devolución" : "Entrada"}${m.reference ? " " + m.reference : ""}${opts.reversesId ? " (anulación)" : ""}`, m.userId);
  // Weighted average cost (costo promedio ponderado): goods coming in at a known cost (a purchase or import,
  // or a return at its original cost) blend with what is already in stock across all warehouses.
  if ((m.type === "purchase" || m.type === "return") && m.unitCostCents != null && delta > 0) {
    const [all] = await tx.select({ qty: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
      .from(stockMovements).where(eq(stockMovements.productId, m.productId));
    const before = Math.max(0, all.qty);
    // A product loaded without a cost (cost 0 = unknown) takes the first real cost instead of averaging it with zero.
    const avg = prod.cost > 0 ? Math.round((before * prod.cost + delta * m.unitCostCents) / (before + delta)) : m.unitCostCents;
    if (avg !== prod.cost) { await tagCost(); await tx.update(products).set({ costCents: avg }).where(eq(products.id, m.productId)); }
  }
  // Undoing an entry that came in at a known cost takes it back out of the average.
  if (opts.reversesId && (m.type === "purchase" || m.type === "return") && m.unitCostCents != null && delta < 0) {
    const [all] = await tx.select({ qty: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
      .from(stockMovements).where(eq(stockMovements.productId, m.productId));
    const after = all.qty + delta;
    if (after > 0) {
      const avg = Math.round((all.qty * prod.cost + delta * m.unitCostCents) / after);
      if (avg > 0 && avg !== prod.cost) { await tagCost(); await tx.update(products).set({ costCents: avg }).where(eq(products.id, m.productId)); }
    }
  }

  // Average meters per roll (fabric whose rolls vary): an entry with its total meters blends into the average, the
  // same way as the average cost; undoing it takes them back out. Everything else moves rolls at the average.
  let meters: number | null = null;
  if (prod.unit === "rollo" && prod.metersAvg && m.meters != null) {
    meters = round3(m.meters);
    if (!Number.isFinite(meters) || meters <= 0) throw new InventoryError("Los metros deben ser un número mayor que 0.");
    const [all] = await tx.select({ qty: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
      .from(stockMovements).where(eq(stockMovements.productId, m.productId));
    const label = `${m.reference ? " " + m.reference : ""}: ${fmt(Math.abs(delta))} rollos, ${fmt(meters)} m`;
    if (delta > 0 && !opts.reversesId) {
      const per = meters / delta;
      if (per > 100000) throw new InventoryError(`Revisa los metros: saldrían ${fmt(round3(per))} m por rollo.`);
      const before = Math.max(0, all.qty);
      const avg = round3(prod.mpr && before > 0 ? (before * prod.mpr + meters) / (before + delta) : per);
      if (avg > 0 && avg !== prod.mpr) await setMetersPerRoll(tx, m.productId, prod.mpr, avg, all.qty + delta, `Entrada${label}`, m.userId);
    } else if (opts.reversesId && delta < 0 && prod.mpr) {
      const after = all.qty + delta;
      const avg = after > 0 ? round3((all.qty * prod.mpr - meters) / after) : prod.mpr;
      if (avg > 0 && avg !== prod.mpr) await setMetersPerRoll(tx, m.productId, prod.mpr, avg, after, `Anulación${label}`, m.userId);
    }
  }

  const [row] = await tx.insert(stockMovements).values({
    productId: m.productId,
    locationId: m.locationId,
    type: m.type,
    qtyChange: delta,
    unitCostCents: unitCost,
    unitPriceCents: m.type === "sale" ? (m.unitPriceCents ?? prod.price) : null,
    reference: m.reference || null,
    note: m.note || null,
    transferGroup: transferGroup ?? null,
    userId: m.userId ?? null,
    reason: m.reason || null,
    source: m.source ?? "manual",
    reversesId: opts.reversesId ?? null,
    meters,
  }).returning({ id: stockMovements.id });
  return row.id;
}

/** Internal (reversals): stores exactly `delta`, with the same checks as any movement. */
export const insertRawMovementTx = (tx: Tx, m: MovementInput, opts: RawOpts & { delta: number }) => insertMovement(tx, m, opts);

/** Records a movement inside a transaction the caller already opened (e.g. dispatching an order). */
export const recordMovementTx = (tx: Tx, m: MovementInput) => insertMovement(tx, m);

export function recordMovement(m: MovementInput) {
  return db.transaction((tx) => insertMovement(tx, m));
}

export function transferStock(args: {
  productId: number; fromLocationId: number; toLocationId: number; quantity: number;
  reference?: string | null; note?: string | null; userId?: number | null;
}) {
  if (args.fromLocationId === args.toLocationId) {
    throw new InventoryError("El origen y el destino deben ser distintos.");
  }
  const group = crypto.randomUUID();
  const base = { productId: args.productId, quantity: args.quantity, reference: args.reference, note: args.note, userId: args.userId };
  return db.transaction(async (tx) => {
    await insertMovement(tx, { ...base, locationId: args.fromLocationId, type: "transfer_out" }, { transferGroup: group });
    await insertMovement(tx, { ...base, locationId: args.toLocationId, type: "transfer_in" }, { transferGroup: group });
  });
}

/* ───────────────────────── Stock queries ───────────────────────── */

/** One row per product with stock summed over all locations (or one location). */
export async function listStock(locationId?: number) {
  const qty = sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8`;
  const join = locationId
    ? and(eq(stockMovements.productId, products.id), eq(stockMovements.locationId, locationId))
    : eq(stockMovements.productId, products.id);
  return db
    .select({
      id: products.id, sku: products.sku, name: products.name, barcode: products.barcode,
      category: products.category, unit: products.unit, costCents: products.costCents,
      priceCents: products.priceCents, reorderPoint: products.reorderPoint, active: products.active,
      supplierId: products.supplierId, supplierName: suppliers.name, qty,
      weightKg: products.weightKg, volumeM3: products.volumeM3, metersPerRoll: products.metersPerRoll, metersAvg: products.metersAvg,
    })
    .from(products)
    .leftJoin(stockMovements, join)
    .leftJoin(suppliers, eq(suppliers.id, products.supplierId))
    .groupBy(products.id, suppliers.id)
    .orderBy(products.name);
}
export type StockRow = Awaited<ReturnType<typeof listStock>>[number];

export type StockStatus = "out" | "low" | "ok";
export const stockStatus = (p: Pick<StockRow, "qty" | "reorderPoint">): StockStatus =>
  p.qty <= 0 ? "out" : p.qty <= p.reorderPoint ? "low" : "ok";

/** Suggested order quantity: bring stock up to twice the minimum (at least 1). */
export const suggestOrder = (p: { qty: number; reorderPoint: number }) => round3(Math.max(p.reorderPoint * 2 - p.qty, 1));

export async function getProduct(id: number) {
  return (await listStock()).find((p) => p.id === id) ?? null;
}

/** Resolve what a scanner or the keyboard typed: exact barcode, a pack's barcode, then exact SKU. */
export async function findByCode(code: string) {
  const c = code.trim();
  if (!c) return null;
  const [row] = await db.select({ id: products.id, to: products.mergedInto }).from(products)
    .where(or(eq(products.barcode, c), sql`lower(${products.sku}) = lower(${c})`)).limit(1);
  if (row) return row.to ?? row.id; // a product unified into another leads to the one that stayed
  const [pack] = await db.execute<{ product_id: number }>(sql`select product_id from product_packs where barcode = ${c} limit 1`);
  return pack?.product_id ?? null;
}

export async function stockByLocation(productId: number) {
  const qty = sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8`;
  return db
    .select({ id: locations.id, name: locations.name, active: locations.active, qty })
    .from(locations)
    .leftJoin(stockMovements, and(eq(stockMovements.locationId, locations.id), eq(stockMovements.productId, productId)))
    .groupBy(locations.id)
    .orderBy(locations.id);
}

export interface MovementFilter {
  page?: number; pageSize?: number; type?: MovementType; types?: MovementType[]; productId?: number;
  locationId?: number; from?: string; to?: string; q?: string; reason?: string;
}

export async function movementsPage(f: MovementFilter) {
  const pageSize = f.pageSize ?? 25;
  const page = Math.max(1, f.page ?? 1);
  const conds: SQL[] = [...dayRange(f.from, f.to)];
  if (f.type) conds.push(eq(stockMovements.type, f.type));
  if (f.types?.length) conds.push(inArray(stockMovements.type, f.types));
  if (f.productId) conds.push(eq(stockMovements.productId, f.productId));
  if (f.locationId) conds.push(eq(stockMovements.locationId, f.locationId));
  if (f.reason) conds.push(eq(stockMovements.reason, f.reason));
  if (f.q) conds.push(or(ilike(products.name, `%${f.q}%`), ilike(products.sku, `%${f.q}%`), ilike(stockMovements.reference, `%${f.q}%`))!);
  const where = conds.length ? and(...conds) : undefined;

  const [{ total }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(stockMovements)
    .innerJoin(products, eq(products.id, stockMovements.productId))
    .where(where);

  const rows = await db
    .select({
      id: stockMovements.id, createdAt: stockMovements.createdAt, type: stockMovements.type,
      qtyChange: stockMovements.qtyChange, unitCostCents: stockMovements.unitCostCents,
      unitPriceCents: stockMovements.unitPriceCents, reference: stockMovements.reference, note: stockMovements.note,
      productId: products.id, sku: products.sku, product: products.name, unit: products.unit, location: locations.name,
      userName: users.name, reason: stockMovements.reason, source: stockMovements.source, reversesId: stockMovements.reversesId,
      reversedBy: sql<number | null>`(select r.id from ${stockMovements} r where r.reverses_id = ${stockMovements.id})`,
    })
    .from(stockMovements)
    .innerJoin(products, eq(products.id, stockMovements.productId))
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .leftJoin(users, eq(users.id, stockMovements.userId))
    .where(where)
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(pageSize).offset((page - 1) * pageSize);

  return { rows, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export const listLocations = (includeInactive = false) =>
  db.select().from(locations).where(includeInactive ? undefined : eq(locations.active, true)).orderBy(locations.id);

export const listSuppliers = (includeInactive = false) =>
  db.select().from(suppliers).where(includeInactive ? undefined : eq(suppliers.active, true)).orderBy(suppliers.name);

export async function defaultLocationId() {
  const [l] = await listLocations();
  if (!l) throw new InventoryError("No hay bodegas activas.");
  return l.id;
}

/* ───────────────────────── Dashboard & reports ───────────────────────── */

export async function dailySeries(days = 14) {
  const rows = await db.execute<{ day: string; in_qty: number; out_qty: number }>(sql`
    select to_char(${localTs}::date, 'YYYY-MM-DD') as day,
           coalesce(sum(case when qty_change > 0 then qty_change else 0 end), 0)::float8 as in_qty,
           coalesce(sum(case when qty_change < 0 then -qty_change else 0 end), 0)::float8 as out_qty
    from ${stockMovements}
    where ${localTs}::date >= (now() at time zone 'America/Bogota')::date - ${days - 1}::int
    group by 1`);
  const map = new Map(rows.map((r) => [r.day, r]));
  const out: { day: string; in: number; out: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(Date.now() - i * 864e5));
    out.push({ day: d, in: map.get(d)?.in_qty ?? 0, out: map.get(d)?.out_qty ?? 0 });
  }
  return out;
}

export async function salesSummary(from?: string, to?: string) {
  const conds = and(...dayRange(from, to));
  const [row] = await db
    .select({
      salesUnits: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'sale' then -${stockMovements.qtyChange} else 0 end), 0)::float8`,
      revenue: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'sale' then -${stockMovements.qtyChange} * coalesce(${stockMovements.unitPriceCents}, 0) else 0 end), 0)::float8`,
      cogs: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'sale' then -${stockMovements.qtyChange} * coalesce(${stockMovements.unitCostCents}, 0) else 0 end), 0)::float8`,
      purchaseUnits: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'purchase' then ${stockMovements.qtyChange} else 0 end), 0)::float8`,
      purchaseSpend: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'purchase' then ${stockMovements.qtyChange} * coalesce(${stockMovements.unitCostCents}, 0) else 0 end), 0)::float8`,
      lossUnits: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'adjustment' and ${stockMovements.qtyChange} < 0 and ${stockMovements.reversesId} is null and not exists (select 1 from stock_movements r where r.reverses_id = ${stockMovements.id}) then -${stockMovements.qtyChange} else 0 end), 0)::float8`,
      lossValue: sql<number>`coalesce(sum(case when ${stockMovements.type} = 'adjustment' and ${stockMovements.qtyChange} < 0 and ${stockMovements.reversesId} is null and not exists (select 1 from stock_movements r where r.reverses_id = ${stockMovements.id}) then -${stockMovements.qtyChange} * coalesce(${stockMovements.unitCostCents}, 0) else 0 end), 0)::float8`,
    })
    .from(stockMovements).where(conds);
  return row;
}

export async function topSold(from?: string, to?: string, limit = 10) {
  const units = sql<number>`sum(-${stockMovements.qtyChange})::float8`;
  return db
    .select({
      id: products.id, sku: products.sku, name: products.name, units,
      revenue: sql<number>`sum(-${stockMovements.qtyChange} * coalesce(${stockMovements.unitPriceCents}, 0))::float8`,
    })
    .from(stockMovements)
    .innerJoin(products, eq(products.id, stockMovements.productId))
    .where(and(eq(stockMovements.type, "sale"), ...dayRange(from, to)))
    .groupBy(products.id).orderBy(desc(units)).limit(limit);
}

/** Products with stock but no sale in the last `days` days. */
export async function slowMovers(days = 60) {
  const stock = await listStock();
  const sold = await db.execute<{ product_id: number }>(sql`
    select distinct product_id from ${stockMovements}
    where type = 'sale' and created_at >= now() - (${days}::int * interval '1 day')`);
  const soldIds = new Set(sold.map((r) => r.product_id));
  return stock.filter((p) => p.active && p.qty > 0 && !soldIds.has(p.id));
}

export function valuation(stock: StockRow[]) {
  const byCat = new Map<string, { category: string; products: number; units: number; cost: number; retail: number }>();
  for (const p of stock.filter((x) => x.active)) {
    const k = p.category || "Sin categoría";
    const e = byCat.get(k) ?? { category: k, products: 0, units: 0, cost: 0, retail: 0 };
    e.products++; e.units += p.qty; e.cost += p.qty * p.costCents; e.retail += p.qty * p.priceCents;
    byCat.set(k, e);
  }
  return [...byCat.values()].sort((a, b) => b.cost - a.cost);
}

/* ───────────────────────── Physical count ───────────────────────── */

/** Turns counted quantities into adjustment movements for the differences only. */
export async function applyCount(locationId: number, counts: { productId: number; counted: number }[], userId?: number | null) {
  const current = new Map((await listStock(locationId)).map((p) => [p.id, p.qty]));
  let adjusted = 0, units = 0;
  for (const c of counts) {
    if (!Number.isFinite(c.counted) || c.counted < 0) continue;
    const diff = round3(round3(c.counted) - (current.get(c.productId) ?? 0));
    if (diff === 0) continue;
    await recordMovement({ productId: c.productId, locationId, type: "adjustment", quantity: diff, reference: "Conteo físico", note: `Contado: ${fmt(c.counted)}`, userId, source: "count", reason: "conteo" });
    adjusted++; units += Math.abs(diff);
  }
  return { adjusted, units };
}

/* ───────────────────────── CSV import ───────────────────────── */

const norm = (h: string) => h.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
const ALIASES: Record<string, string[]> = {
  sku: ["sku", "codigo", "referencia", "ref"],
  name: ["nombre", "name", "producto", "descripcion"],
  category: ["categoria", "category"],
  unit: ["unidad", "unit", "und"],
  cost: ["costo", "cost", "precio_costo", "precio_compra"],
  price: ["precio", "price", "precio_venta"],
  reorder: ["minimo", "stock_minimo", "reorder_point", "punto_de_reorden", "min"],
  barcode: ["codigo_de_barras", "barcode", "ean", "codigo_barras"],
  stock: ["stock", "cantidad", "existencias", "inventario", "stock_inicial"],
  supplier: ["proveedor", "supplier"],
  meters: ["metros_por_rollo", "metros_rollo", "metros", "mts_por_rollo"],
  presentation: ["presentacion", "como_llega", "empaque"],
  perBulto: ["unidades_por_bulto", "und_por_bulto", "unidades_bulto", "por_bulto"],
  bultos: ["bultos", "cantidad_bultos"],
  totalMeters: ["metros_totales", "total_metros"],
};

export const IMPORT_HEADERS = ["sku", "nombre", "categoria", "presentacion", "unidad", "costo", "precio", "stock_minimo", "codigo_de_barras", "stock", "bultos", "unidades_por_bulto", "metros_por_rollo", "metros_totales", "proveedor"];

export async function importProducts(table: string[][], locationId: number, userId?: number | null) {
  const result = { created: 0, skipped: [] as string[], errors: [] as string[] };
  if (table.length < 2) { result.errors.push("El archivo no tiene filas de datos."); return result; }
  const header = table[0].map(norm);
  const col = (key: string) => header.findIndex((h) => ALIASES[key].includes(h));
  const idx = Object.fromEntries(Object.keys(ALIASES).map((k) => [k, col(k)]));
  if (idx.sku < 0 || idx.name < 0) { result.errors.push("Faltan las columnas obligatorias «sku» y «nombre»."); return result; }

  const existing = new Set((await db.select({ sku: products.sku }).from(products)).map((r) => r.sku.toLowerCase()));
  const supplierIds = new Map((await listSuppliers(true)).map((s) => [s.name.toLowerCase(), s.id]));
  const get = (r: string[], k: string) => (idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : "");

  for (let i = 1; i < table.length; i++) {
    const r = table[i], line = i + 1;
    const sku = get(r, "sku"), name = get(r, "name");
    if (!sku || !name) { result.errors.push(`Fila ${line}: falta SKU o nombre.`); continue; }
    if (existing.has(sku.toLowerCase())) { result.skipped.push(`${sku} (ya existe)`); continue; }
    const cost = parseAmount(get(r, "cost")), price = parseAmount(get(r, "price"));
    const reorder = round3(parseAmount(get(r, "reorder") || "0")), stock = round3(parseAmount(get(r, "stock") || "0"));
    if ([cost, price, reorder, stock].some(Number.isNaN) || reorder < 0 || stock < 0) {
      result.errors.push(`Fila ${line} (${sku}): costo, precio, mínimo o stock inválidos.`); continue;
    }
    // How it arrives: rollo, bulto (unidades_por_bulto units each) or unidad. A bale is stored in units with a pack.
    const pres = norm(get(r, "presentation")).replace(/s$/, "");
    if (pres && !["rollo", "bulto", "unidad", "und"].includes(pres)) { result.errors.push(`Fila ${line} (${sku}): presentación «${get(r, "presentation")}» no reconocida. Usa rollo, bulto o unidad.`); continue; }
    const perBulto = get(r, "perBulto") ? parseAmount(get(r, "perBulto")) : null;
    const bultos = get(r, "bultos") ? parseAmount(get(r, "bultos")) : 0;
    const bale = pres === "bulto" || perBulto != null || bultos > 0;
    if (bale && (perBulto == null || !Number.isInteger(perBulto) || perBulto < 2)) { result.errors.push(`Fila ${line} (${sku}): en bultos falta «unidades_por_bulto» (un número entero de 2 o más).`); continue; }
    if (!Number.isInteger(bultos) || bultos < 0) { result.errors.push(`Fila ${line} (${sku}): «bultos» debe ser un número entero de 0 o más.`); continue; }
    const rawUnit = get(r, "unit");
    const unit = pres === "rollo" ? "rollo" : bale || pres === "unidad" || pres === "und" ? "und" : rawUnit ? normalizeUnit(rawUnit) : "und";
    if (!unit) { result.errors.push(`Fila ${line} (${sku}): unidad «${rawUnit}» no reconocida. Usa metro, kilo, m2, rollo, unidad o paquete.`); continue; }
    if (pres && rawUnit && normalizeUnit(rawUnit) !== unit) { result.errors.push(`Fila ${line} (${sku}): la presentación «${get(r, "presentation")}» no cuadra con la unidad «${rawUnit}».`); continue; }
    const units = bale ? round3(bultos * perBulto! + stock) : stock;
    if (!allowsDecimals(unit) && !Number.isInteger(stock)) { result.errors.push(`Fila ${line} (${sku}): el stock en ${unit} debe ser un número entero.`); continue; }
    const rawMeters = get(r, "meters"), rawTotal = get(r, "totalMeters");
    if ((rawMeters || rawTotal) && unit !== "rollo") { result.errors.push(`Fila ${line} (${sku}): los metros solo aplican a productos en rollos.`); continue; }
    // metros_totales: rolls that vary; the average per roll comes from the stock movement below.
    const totalMeters = rawTotal ? round3(parseAmount(rawTotal)) : null;
    if (totalMeters != null && (Number.isNaN(totalMeters) || totalMeters <= 0 || stock <= 0)) { result.errors.push(`Fila ${line} (${sku}): «metros_totales» necesita un número mayor que 0 y el stock en rollos.`); continue; }
    const metersPerRoll = rawMeters && totalMeters == null ? round3(parseAmount(rawMeters)) : null;
    if (metersPerRoll != null && (Number.isNaN(metersPerRoll) || metersPerRoll <= 0 || metersPerRoll > 100000)) { result.errors.push(`Fila ${line} (${sku}): metros por rollo inválidos.`); continue; }
    if (totalMeters != null && totalMeters / stock > 100000) { result.errors.push(`Fila ${line} (${sku}): revisa los metros totales, saldrían más de 100.000 m por rollo.`); continue; }
    let supplierId: number | null = null;
    const sup = get(r, "supplier");
    if (sup) {
      supplierId = supplierIds.get(sup.toLowerCase()) ?? null;
      if (!supplierId) {
        const [created] = await db.insert(suppliers).values({ name: sup }).returning();
        supplierId = created.id; supplierIds.set(sup.toLowerCase(), created.id);
      }
    }
    const typed = get(r, "barcode").replace(/\s+/g, "");
    if (typed) {
      const bad = codeProblem(typed);
      if (bad) { result.errors.push(`Fila ${line} (${sku}): ${bad}`); continue; }
      const [clash] = await db.execute<{ id: number }>(sql`select id from product_packs where barcode = ${typed} limit 1`);
      if (clash) { result.errors.push(`Fila ${line} (${sku}): el código ${typed} ya es de un empaque.`); continue; }
    }
    try {
      const [p] = await db.insert(products).values({
        sku, name, category: get(r, "category") || null, unit,
        costCents: Math.round(cost * 100), priceCents: Math.round(price * 100), reorderPoint: reorder,
        barcode: typed || await nextInternalBarcode(), supplierId, metersPerRoll, metersAvg: totalMeters != null,
      }).returning();
      existing.add(sku.toLowerCase());
      if (bale) await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: perBulto!, barcode: await nextInternalBarcode() });
      if (units > 0) await recordMovement({
        productId: p.id, locationId, type: "purchase", quantity: units, reference: "Importación", userId, meters: totalMeters,
        note: bale ? `Stock inicial: ${bultos} bultos × ${perBulto}${stock ? ` + ${stock} sueltas` : ""}` : "Stock inicial",
      });
      result.created++;
    } catch {
      result.errors.push(`Fila ${line} (${sku}): no se pudo guardar (¿código de barras repetido?).`);
    }
  }
  return result;
}

/* ───────────────────────── Operation logs, matrix, ABC ───────────────────────── */

/** Count, units and value (sales at price, everything else at cost) for a set of movement types. */
export async function opsSummary(types: MovementType[], from?: string, to?: string) {
  const [r] = await db
    .select({
      n: sql<number>`count(*)::int`,
      units: sql<number>`coalesce(sum(abs(${stockMovements.qtyChange})), 0)::float8`,
      value: sql<number>`coalesce(sum(abs(${stockMovements.qtyChange}) * coalesce(case when ${stockMovements.type} = 'sale' then ${stockMovements.unitPriceCents} else ${stockMovements.unitCostCents} end, 0)), 0)::float8`,
    })
    .from(stockMovements)
    .where(and(inArray(stockMovements.type, types), ...dayRange(from, to)));
  return r;
}

/** Stock of every product in every location. */
export async function stockMatrix() {
  const [prods, locs, cells] = await Promise.all([
    listStock(), listLocations(true),
    db.select({ productId: stockMovements.productId, locationId: stockMovements.locationId, qty: sql<number>`sum(${stockMovements.qtyChange})::float8` })
      .from(stockMovements).groupBy(stockMovements.productId, stockMovements.locationId),
  ]);
  const cell = new Map(cells.map((c) => [`${c.productId}:${c.locationId}`, c.qty]));
  return { products: prods, locations: locs, qty: (pid: number, lid: number) => cell.get(`${pid}:${lid}`) ?? 0 };
}

/** ABC classification by revenue over a period: A = first 80%, B = next 15%, C = rest. */
export async function abcAnalysis(from: string, to: string) {
  const [sold, stock] = await Promise.all([topSold(from, to, 100000), listStock()]);
  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1);
  const total = sold.reduce((s, r) => s + r.revenue, 0);
  let acc = 0;
  const stockById = new Map(stock.map((p) => [p.id, p]));
  const ranked = sold.sort((a, b) => b.revenue - a.revenue).map((r) => {
    const before = total ? acc / total : 0;
    acc += r.revenue;
    const cls = before < 0.8 ? "A" : before < 0.95 ? "B" : "C";
    const p = stockById.get(r.id);
    const perDay = r.units / days;
    return { ...r, cls, share: total ? r.revenue / total : 0, qty: p?.qty ?? 0, daysLeft: perDay > 0 && p ? Math.floor(p.qty / perDay) : null };
  });
  const soldIds = new Set(sold.map((r) => r.id));
  const unsold = stock.filter((p) => p.active && !soldIds.has(p.id));
  return { ranked, unsold, total, days };
}

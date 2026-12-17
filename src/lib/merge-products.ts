// Unifying products: one fabric created once per color, thickness or finish ("Tela embosada 1cm", "Tela embosada 2cm",
// "Tela embosada estampada") becomes one general product ("Tela embosada") with a new, clean SKU. Everything moves to
// it: the stock and its whole history, orders, quotes, containers, purchase orders, returns, prices, packs, photos and
// bin locations. The old products stay inactive and their barcodes and SKUs keep working: scanning one finds the
// unified product.
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adjustmentRequests, countLines, counts, customerReturns, orderLines, priceListItems, productBins, productCostHistory, productPacks,
  productPhotos, products, purchaseOrderLines, quoteLines, shipmentLines, sofiaWatches, stockMovements,
} from "@/db/schema";
import { InventoryError } from "@/lib/errors";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Color words: never part of the fabric's general name. */
const COLORS = [
  "blanco", "blanca", "negro", "negra", "gris", "azul", "rojo", "roja", "verde", "amarillo", "amarilla", "naranja", "morado", "morada", "lila", "violeta",
  "rosado", "rosada", "rosa", "fucsia", "beige", "crema", "cafe", "marron", "vinotinto", "vino", "turquesa", "celeste", "aguamarina", "coral", "salmon",
  "mostaza", "dorado", "dorada", "plateado", "plateada", "plata", "oro", "hueso", "marfil", "perla", "arena", "camel", "chocolate", "terracota", "ocre",
  "durazno", "menta", "lavanda", "uva", "cereza", "bordo", "burdeos", "kaki", "caqui", "militar", "oliva", "petroleo", "rey", "cielo", "bebe", "palo",
  "claro", "clara", "oscuro", "oscura", "medio", "pastel", "neon", "grafito", "humo", "plomo", "nude", "tierra",
  "botella", "esmeralda", "jade", "marino", "navy", "aqua", "lima", "limon", "manzana", "chicle", "magenta", "ladrillo", "tabaco", "carbon",
  "ceniza", "acero", "hielo", "mora", "frambuesa", "rubi", "zafiro", "turqui", "indigo", "cobalto", "mandarina", "melon", "champana", "champagne",
  "taupe", "vison", "capuccino", "cappuccino", "moka", "avellana", "canela", "miel", "trigo", "ivory", "white", "black", "grey", "gray",
  "blue", "red", "green", "pink", "brown", "purple", "yellow", "orange",
];
/** How it comes packed: not part of the fabric's name (except as the first word, "Rollo de lino"). */
const PACKING = ["rollo", "rollos", "pieza", "piezas", "corte", "cortes", "bulto", "bultos", "paquete", "metro", "metros", "mts", "por", "x"];
/** Finishes and variants of the same fabric. */
const VARIANTS = [
  "estampado", "estampada", "estampados", "estampadas", "liso", "lisa", "lisos", "lisas", "jaspe", "jaspeado", "jaspeada", "surtido", "surtida", "surtidos",
  "multicolor", "natural", "crudo", "cruda", "unicolor", "rayas", "rayado", "rayada", "cuadros", "cuadriculado", "floral", "flores", "print", "printed",
  "sencillo", "sencilla", "doble", "faz", "grueso", "gruesa", "delgado", "delgada", "fino", "fina",
];
const UNITS = ["cm", "mm", "m", "mt", "mts", "metro", "metros", "mtrs", "in", "pulg", "pulgadas", "gr", "g", "grs", "gramos", "kg", "kilos", "\"", "''", "x"];
const FILLER = ["color", "colores", "col", "tono", "de", "con", "y", "en", "-"];
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const bare = (w: string) => norm(w).replace(/^[.,;:()]+|[.,;:()]+$/g, "");

/** A measure: 1cm, 2 cm, 1,50m, 150x200, 2.5mm, 300gr, 3", #2, N°3, and plain numbers. */
const isMeasure = (w: string) => /^(n°|no\.?|#)?\d+([.,]\d+)?([x*]\d+([.,]\d+)?)*(cm|mm|m|mt|mts|mtrs|in|pulg|gr|g|grs|kg|"|'')?$/i.test(w);

/** Words the owner says do not count (setting «Palabras que no cuentan»), as a set of bare words. */
export const ignoreSet = (text: string | null | undefined) => new Set((text ?? "").split(/[,;\n]+/).map((w) => bare(w.trim())).filter(Boolean));

/** "Tela Embosada 2 cm Azul Rey" → "Tela Embosada". Keeps the original spelling of the words that stay. */
export function baseName(name: string, ignore: Set<string> = new Set()) {
  const words = name.replace(/[–/()]+/g, " ").replace(/\s-\s/g, " ").split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  let afterNumber = false;
  for (const w of words) {
    const b = bare(w);
    if (isMeasure(b) || /^#?[0-9a-f]{6}$/i.test(b)) { afterNumber = true; continue; }
    if (afterNumber && UNITS.includes(b)) continue; // "2 cm": the unit after a removed number
    afterNumber = false;
    if (COLORS.includes(b) || VARIANTS.includes(b) || ignore.has(b)) continue;
    if (kept.length && PACKING.includes(b)) continue;
    kept.push(w.replace(/[.,;:]+$/, ""));
  }
  while (kept.length && FILLER.includes(bare(kept[kept.length - 1]))) kept.pop();
  while (kept.length && FILLER.includes(bare(kept[0]))) kept.shift();
  const out = kept.join(" ").trim();
  return out.length >= 3 ? out : name.trim();
}

/** A clean SKU from the name: "Tela embosada" → "TELA-EMBOSADA" (with -2, -3… if taken). */
export async function suggestSku(name: string, taken?: Set<string>) {
  const root = norm(name).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "PRODUCTO";
  const used = taken ?? new Set((await db.select({ sku: products.sku }).from(products).where(sql`upper(${products.sku}) like ${root + "%"}`)).map((r) => r.sku.toUpperCase()));
  for (let n = 1; ; n++) {
    const sku = n === 1 ? root : `${root}-${n}`;
    if (!used.has(sku)) { used.add(sku); return sku; }
  }
}

export interface Member { id: number; sku: string; name: string; unit: string; category: string | null; qty: number; costCents: number; priceCents: number; barcode: string | null; ok: boolean; why?: string }
export interface Group { key: string; name: string; unit: string; sku: string; priceCents: number; costCents: number; members: Member[]; qty: number }

const isFabric = (r: { name: string; category: string | null; unit: string }) => /\b(tela|telas|rollo|rollos)\b/.test(norm(`${r.name} ${r.category ?? ""}`)) || r.unit === "m" || r.unit === "rollo";

/**
 * Active products whose general name is the same: groups of two or more, biggest first. Members in another unit than
 * most of the group are shown but cannot be joined. `fabrics` keeps only fabric (tela, rollos, sold by meter or roll).
 */
export async function suggestions(opts: { fabrics?: boolean; ignore?: string | null; q?: string } = {}): Promise<Group[]> {
  const rows = await db.execute<{ id: number; sku: string; name: string; unit: string; category: string | null; barcode: string | null; qty: number; cost_cents: number; price_cents: number }>(sql`
    select p.id, p.sku, p.name, p.unit, p.category, p.barcode, p.cost_cents, p.price_cents, coalesce(sum(m.qty_change), 0)::float8 as qty
    from products p left join stock_movements m on m.product_id = p.id
    where p.active and p.merged_into is null group by p.id`);
  const ignore = ignoreSet(opts.ignore);
  const groups = new Map<string, { name: string; members: Member[] }>();
  for (const r of rows) {
    if (opts.fabrics && !isFabric(r)) continue;
    const name = baseName(r.name, ignore);
    const key = norm(name);
    const g = groups.get(key) ?? { name, members: [] };
    g.members.push({ id: r.id, sku: r.sku, name: r.name, unit: r.unit, category: r.category, barcode: r.barcode, qty: Number(r.qty), costCents: r.cost_cents, priceCents: r.price_cents, ok: true });
    groups.set(key, g);
  }
  const q = norm(opts.q ?? "").trim();
  const taken = new Set((await db.select({ sku: products.sku }).from(products)).map((r) => r.sku.toUpperCase()));
  const out: Group[] = [];
  for (const [key, g] of groups) {
    if (g.members.length < 2) continue;
    if (q && !norm(g.name).includes(q) && !g.members.some((m) => norm(`${m.name} ${m.sku}`).includes(q))) continue;
    // The group's unit: the one most members use (ties: most stock).
    const byUnit = new Map<string, { n: number; qty: number }>();
    for (const m of g.members) { const u = byUnit.get(m.unit) ?? { n: 0, qty: 0 }; u.n++; u.qty += Math.max(0, m.qty); byUnit.set(m.unit, u); }
    const unit = [...byUnit.entries()].sort((a, b) => b[1].n - a[1].n || b[1].qty - a[1].qty)[0][0];
    for (const m of g.members) if (m.unit !== unit) { m.ok = false; m.why = `se maneja en ${m.unit}, el grupo en ${unit}`; }
    const ok = g.members.filter((m) => m.ok);
    if (ok.length < 2) continue;
    const members = [...g.members].sort((a, b) => Number(b.ok) - Number(a.ok) || b.qty - a.qty);
    const units = ok.reduce((s, m) => s + Math.max(0, m.qty), 0);
    const cost = units > 0 ? Math.round(ok.reduce((s, m) => s + Math.max(0, m.qty) * m.costCents, 0) / units) : Math.round(ok.reduce((s, m) => s + m.costCents, 0) / ok.length);
    // A member that already has the clean SKU (an earlier unification) keeps it: the rest join it.
    const root = norm(g.name).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30);
    const own = ok.find((m) => m.sku.toUpperCase() === root) ?? [...ok].sort((a, b) => a.sku.length - b.sku.length || b.qty - a.qty).find((m) => m.sku.toUpperCase().startsWith(root + "-"));
    out.push({ key, name: g.name, unit, sku: own?.sku ?? await suggestSku(g.name, taken), priceCents: members[0].priceCents, costCents: cost, members, qty: ok.reduce((s, m) => s + m.qty, 0) });
  }
  return out.sort((a, b) => b.members.length - a.members.length || b.qty - a.qty);
}

export interface MergeResult { target: number; merged: number; qty: number; costCents: number; name: string; sku: string }

/**
 * Moves everything from `sourceIds` to `targetId`, renames the target and leaves the sources inactive.
 * All or nothing. Refuses when a product is in a physical count still in progress.
 */
export function mergeProducts(input: { targetId: number; sourceIds: number[]; name?: string | null; userId: number }): Promise<MergeResult> {
  return db.transaction((tx) => mergeTx(tx, input));
}

/**
 * Creates a new product with a clean SKU and unifies all `ids` into it (none of the old SKUs stays as the main one;
 * all of them still lead to the new product when scanned or typed).
 */
export function unifyAsNew(input: { ids: number[]; name: string; sku?: string | null; priceCents?: number | null; userId: number }): Promise<MergeResult> {
  const ids = [...new Set(input.ids.map(Number))].filter(Boolean);
  if (ids.length < 2) return Promise.reject(new InventoryError("Elige al menos dos productos para unificar."));
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (name.length < 3) return Promise.reject(new InventoryError("Escribe el nombre del producto unificado."));
  return db.transaction(async (tx) => {
    const ps = await tx.select().from(products).where(inArray(products.id, ids)).orderBy(products.id).for("update");
    if (ps.length !== ids.length) throw new InventoryError("Alguno de los productos ya no existe.");
    const stock = new Map((await tx.select({ id: stockMovements.productId, q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
      .from(stockMovements).where(inArray(stockMovements.productId, ids)).groupBy(stockMovements.productId)).map((s) => [s.id, Number(s.q)]));
    const main = [...ps].sort((a, b) => (stock.get(b.id) ?? 0) - (stock.get(a.id) ?? 0))[0];
    const sku = (input.sku ?? "").trim().toUpperCase().replace(/\s+/g, "-").slice(0, 40) || await suggestSku(name);
    // The SKU is one of the group's own (an earlier unification): everything joins that product, which keeps it.
    const keep = ps.find((p) => p.sku.toUpperCase() === sku);
    if (keep) {
      if (input.priceCents != null && input.priceCents >= 0) await tx.update(products).set({ priceCents: Math.round(input.priceCents) }).where(eq(products.id, keep.id));
      return mergeTx(tx, { targetId: keep.id, sourceIds: ids.filter((id) => id !== keep.id), name, userId: input.userId });
    }
    const [clash] = await tx.select({ id: products.id, name: products.name }).from(products).where(sql`upper(${products.sku}) = ${sku}`).limit(1);
    if (clash) throw new InventoryError(`La referencia ${sku} ya la usa «${clash.name}». Escribe otra.`);
    const price = input.priceCents != null && input.priceCents >= 0 ? Math.round(input.priceCents) : main.priceCents;
    const [p] = await tx.insert(products).values({
      sku, name, unit: main.unit, category: main.category ?? ps.find((x) => x.category)?.category ?? null, supplierId: main.supplierId ?? ps.find((x) => x.supplierId)?.supplierId ?? null,
      priceCents: price, costCents: 0, reorderPoint: 0, weightKg: main.weightKg, volumeM3: main.volumeM3,
    }).returning({ id: products.id });
    return mergeTx(tx, { targetId: p.id, sourceIds: ids, name, userId: input.userId });
  });
}

async function mergeTx(tx: Tx, input: { targetId: number; sourceIds: number[]; name?: string | null; userId: number }): Promise<MergeResult> {
  const sources = [...new Set(input.sourceIds.map(Number))].filter((id) => id && id !== input.targetId);
  if (!sources.length) throw new InventoryError("Elige al menos otro producto para unir con el que se queda.");
  const all = [input.targetId, ...sources];
  const ps = await tx.select().from(products).where(inArray(products.id, all)).orderBy(products.id).for("update");
  if (ps.length !== all.length) throw new InventoryError("Alguno de los productos ya no existe.");
  const target = ps.find((p) => p.id === input.targetId)!;
  if (!target.active) throw new InventoryError("El producto que se queda debe estar activo.");
  const bad = ps.find((p) => p.unit !== target.unit);
  if (bad) throw new InventoryError(`«${bad.name}» se maneja en otra unidad (${bad.unit} vs ${target.unit}): no se pueden unir.`);
  const merged = ps.find((p) => p.mergedInto);
  if (merged) throw new InventoryError(`«${merged.name}» ya fue unificado antes.`);
  const off = ps.find((p) => p.id !== target.id && !p.active);
  if (off) throw new InventoryError(`«${off.name}» está inactivo: actívalo primero o quítalo del grupo.`);
  const [busy] = await tx.select({ id: counts.id }).from(countLines).innerJoin(counts, eq(counts.id, countLines.countId))
    .where(and(inArray(countLines.productId, all), inArray(counts.status, ["open", "submitted"]))).limit(1);
  if (busy) throw new InventoryError(`Hay un conteo físico en curso (#${busy.id}) con estos productos: apruébalo o cancélalo primero.`);

  // Cost of what is in stock now, weighted by each product's units (with nothing in stock: the average cost).
  const stock = await tx.select({ id: stockMovements.productId, q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
    .from(stockMovements).where(inArray(stockMovements.productId, all)).groupBy(stockMovements.productId);
  const q = new Map(stock.map((s) => [s.id, Number(s.q)]));
  let units = 0, value = 0;
  for (const p of ps) { const n = Math.max(0, q.get(p.id) ?? 0); units += n; value += n * p.costCents; }
  const priced = ps.filter((p) => p.costCents > 0);
  const cost = units > 0 ? Math.round(value / units) : target.costCents || (priced.length ? Math.round(priced.reduce((s, p) => s + p.costCents, 0) / priced.length) : 0);
  const total = [...q.values()].reduce((s, n) => s + n, 0);

  // History and documents: simply point them to the product that stays.
  await tx.update(stockMovements).set({ productId: target.id }).where(inArray(stockMovements.productId, sources));
  await tx.update(orderLines).set({ productId: target.id }).where(inArray(orderLines.productId, sources));
  await tx.update(quoteLines).set({ productId: target.id }).where(inArray(quoteLines.productId, sources));
  await tx.update(shipmentLines).set({ productId: target.id }).where(inArray(shipmentLines.productId, sources));
  await tx.update(customerReturns).set({ productId: target.id }).where(inArray(customerReturns.productId, sources));
  await tx.update(adjustmentRequests).set({ productId: target.id }).where(inArray(adjustmentRequests.productId, sources));
  await tx.update(productPhotos).set({ productId: target.id }).where(inArray(productPhotos.productId, sources));
  await tx.update(productCostHistory).set({ productId: target.id }).where(inArray(productCostHistory.productId, sources));
  await tx.update(sofiaWatches).set({ productId: target.id }).where(inArray(sofiaWatches.productId, sources));
  await tx.update(productPacks).set({ productId: target.id }).where(inArray(productPacks.productId, sources));

  // One line per product and order: purchase-order lines add up.
  for (const l of await tx.select().from(purchaseOrderLines).where(inArray(purchaseOrderLines.productId, sources))) {
    const [same] = await tx.select().from(purchaseOrderLines).where(and(eq(purchaseOrderLines.poId, l.poId), eq(purchaseOrderLines.productId, target.id)));
    if (same) {
      await tx.update(purchaseOrderLines).set({ qtyOrdered: sql`${purchaseOrderLines.qtyOrdered} + ${l.qtyOrdered}`, qtyReceived: sql`${purchaseOrderLines.qtyReceived} + ${l.qtyReceived}` })
        .where(eq(purchaseOrderLines.id, same.id));
      await tx.delete(purchaseOrderLines).where(eq(purchaseOrderLines.id, l.id));
    } else await tx.update(purchaseOrderLines).set({ productId: target.id }).where(eq(purchaseOrderLines.id, l.id));
  }
  // Closed counts keep their lines as they were (history); a count with two colors would otherwise clash.
  for (const l of await tx.select().from(countLines).where(inArray(countLines.productId, sources))) {
    const [same] = await tx.select({ id: countLines.id }).from(countLines).where(and(eq(countLines.countId, l.countId), eq(countLines.productId, target.id)));
    if (!same) await tx.update(countLines).set({ productId: target.id }).where(eq(countLines.id, l.id));
  }
  // Prices per list and bin locations: the target's own wins; otherwise the first one found.
  for (const it of await tx.select().from(priceListItems).where(inArray(priceListItems.productId, sources))) {
    const one = and(eq(priceListItems.listId, it.listId), eq(priceListItems.productId, it.productId));
    const [same] = await tx.select({ p: priceListItems.productId }).from(priceListItems).where(and(eq(priceListItems.listId, it.listId), eq(priceListItems.productId, target.id)));
    if (same) await tx.delete(priceListItems).where(one);
    else await tx.update(priceListItems).set({ productId: target.id }).where(one);
  }
  for (const b of await tx.select().from(productBins).where(inArray(productBins.productId, sources))) {
    const [same] = await tx.select({ id: productBins.id }).from(productBins).where(and(eq(productBins.locationId, b.locationId), eq(productBins.productId, target.id)));
    if (same) await tx.delete(productBins).where(eq(productBins.id, b.id));
    else await tx.update(productBins).set({ productId: target.id }).where(eq(productBins.id, b.id));
  }

  const name = (input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || target.name;
  const reorder = ps.reduce((s, p) => s + Number(p.reorderPoint), 0);
  if (cost !== target.costCents) await tx.insert(productCostHistory).values({ productId: target.id, oldCents: target.costCents, newCents: cost, ref: `Unificación de ${sources.length + (target.costCents ? 1 : 0)} productos`, userId: input.userId });
  await tx.update(products).set({ name, costCents: cost, reorderPoint: reorder, supplierId: target.supplierId ?? ps.find((p) => p.supplierId)?.supplierId ?? null })
    .where(eq(products.id, target.id));
  await tx.update(products).set({ active: false, mergedInto: target.id, mergedAt: new Date() }).where(inArray(products.id, sources));
  // Products unified earlier into one of these now lead to the target too.
  await tx.update(products).set({ mergedInto: target.id }).where(and(inArray(products.mergedInto, sources), ne(products.id, target.id)));
  return { target: target.id, merged: sources.length, qty: total, costCents: cost, name, sku: target.sku };
}

/** Follows a unified product to the one that stayed. */
export async function current(productId: number): Promise<number> {
  const [p] = await db.select({ to: products.mergedInto }).from(products).where(eq(products.id, productId));
  return p?.to ?? productId;
}

/** Active products by SKU, barcode or exact name (to add by hand to a group). Unknown codes come back apart. */
export async function productsByCodes(text: string) {
  const codes = [...new Set(text.split(/[,;\n]+/).map((c) => c.trim()).filter(Boolean))].slice(0, 50);
  const found: number[] = [], unknown: string[] = [];
  for (const c of codes) {
    const [p] = await db.select({ id: products.id }).from(products)
      .where(and(eq(products.active, true), sql`(upper(${products.sku}) = ${c.toUpperCase()} or ${products.barcode} = ${c} or lower(${products.name}) = ${c.toLowerCase()})`)).limit(1);
    if (p) found.push(p.id); else unknown.push(c);
  }
  return { found, unknown };
}

/** The last unifications: each unified product with the old ones it took in. */
export async function history(limit = 30) {
  const rows = await db.select({ id: products.id, sku: products.sku, name: products.name, to: products.mergedInto, at: products.mergedAt })
    .from(products).where(isNotNull(products.mergedInto)).orderBy(desc(products.mergedAt)).limit(400);
  const targets = [...new Set(rows.map((r) => r.to!))];
  const names = targets.length ? new Map((await db.select({ id: products.id, sku: products.sku, name: products.name }).from(products).where(inArray(products.id, targets))).map((p) => [p.id, p])) : new Map();
  const out: { id: number; sku: string; name: string; at: Date | null; old: { sku: string; name: string }[] }[] = [];
  for (const r of rows) {
    let g = out.find((x) => x.id === r.to);
    if (!g) { if (out.length >= limit) continue; const t = names.get(r.to!); g = { id: r.to!, sku: t?.sku ?? "?", name: t?.name ?? "?", at: r.at, old: [] }; out.push(g); }
    g.old.push({ sku: r.sku, name: r.name });
  }
  return out;
}

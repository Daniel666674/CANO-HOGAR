// Unifying products: one fabric that was created once per color ("Tela polar azul", "Tela polar roja"…) becomes a
// single product ("Tela polar"). Everything moves to the product that stays: the stock and its whole history, orders,
// quotes, containers, purchase orders, returns, prices, packs and bin locations. The others stay inactive and their old
// barcodes and SKUs keep working: scanning them finds the product that stayed.
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  adjustmentRequests, countLines, counts, customerReturns, orderLines, priceListItems, productBins, productCostHistory, productPacks,
  productPhotos, products, purchaseOrderLines, quoteLines, shipmentLines, sofiaWatches, stockMovements,
} from "@/db/schema";
import { InventoryError } from "@/lib/errors";

/** Color words removed to find the fabric's general name. */
const COLORS = [
  "blanco", "blanca", "negro", "negra", "gris", "azul", "rojo", "roja", "verde", "amarillo", "amarilla", "naranja", "morado", "morada", "lila", "violeta",
  "rosado", "rosada", "rosa", "fucsia", "beige", "crema", "cafe", "marron", "vinotinto", "vino", "turquesa", "celeste", "aguamarina", "coral", "salmon",
  "mostaza", "dorado", "dorada", "plateado", "plateada", "plata", "oro", "hueso", "marfil", "perla", "arena", "camel", "chocolate", "terracota", "ocre",
  "durazno", "menta", "lavanda", "uva", "cereza", "bordo", "burdeos", "kaki", "caqui", "militar", "oliva", "petroleo", "rey", "cielo", "bebe", "palo",
  "claro", "clara", "oscuro", "oscura", "medio", "pastel", "neon", "jaspe", "jaspeado", "estampado", "estampada", "surtido", "surtida", "multicolor", "natural", "crudo", "cruda",
];
const FILLER = ["color", "colores", "col", "tono", "de"];
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** "Tela Polar Azul Rey 1,50m" → "Tela Polar 1,50m". Keeps the original spelling of the words that stay. */
export function baseName(name: string) {
  const words = name.replace(/[-–/()]+/g, " ").split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => !COLORS.includes(norm(w).replace(/[.,;:]+$/, "")) && !/^#?[0-9a-f]{6}$/i.test(w));
  while (kept.length && FILLER.includes(norm(kept[kept.length - 1]))) kept.pop();
  const out = kept.join(" ").trim();
  return out.length >= 3 ? out : name.trim();
}

export interface Member { id: number; sku: string; name: string; unit: string; category: string | null; qty: number; costCents: number; priceCents: number; barcode: string | null }
export interface Group { key: string; name: string; unit: string; members: Member[]; qty: number }

/** Active products that only differ by color: groups of two or more, biggest stock first. `fabrics` keeps only fabric (tela). */
export async function suggestions(opts: { fabrics?: boolean } = {}): Promise<Group[]> {
  const rows = await db.execute<{ id: number; sku: string; name: string; unit: string; category: string | null; barcode: string | null; qty: number; cost_cents: number; price_cents: number }>(sql`
    select p.id, p.sku, p.name, p.unit, p.category, p.barcode, p.cost_cents, p.price_cents, coalesce(sum(m.qty_change), 0)::float8 as qty
    from products p left join stock_movements m on m.product_id = p.id
    where p.active group by p.id`);
  const groups = new Map<string, Group>();
  for (const r of rows) {
    if (opts.fabrics && !/\btela|rollo/i.test(norm(`${r.name} ${r.category ?? ""} ${r.unit}`))) continue;
    const name = baseName(r.name);
    const key = `${norm(name)}|${r.unit}`;
    const g = groups.get(key) ?? { key, name, unit: r.unit, members: [], qty: 0 };
    g.members.push({ id: r.id, sku: r.sku, name: r.name, unit: r.unit, category: r.category, barcode: r.barcode, qty: Number(r.qty), costCents: r.cost_cents, priceCents: r.price_cents });
    g.qty += Number(r.qty);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.members.length >= 2)
    .map((g) => ({ ...g, members: g.members.sort((a, b) => b.qty - a.qty) }))
    .sort((a, b) => b.members.length - a.members.length || b.qty - a.qty);
}

export interface MergeResult { target: number; merged: number; qty: number; costCents: number; name: string }

/**
 * Moves everything from `sourceIds` to `targetId`, renames the target and leaves the sources inactive.
 * All or nothing. Refuses when a product is in a physical count still in progress.
 */
export async function mergeProducts(input: { targetId: number; sourceIds: number[]; name?: string | null; userId: number }): Promise<MergeResult> {
  const sources = [...new Set(input.sourceIds.map(Number))].filter((id) => id && id !== input.targetId);
  if (!sources.length) throw new InventoryError("Elige al menos otro producto para unir con el que se queda.");
  const all = [input.targetId, ...sources];
  return db.transaction(async (tx) => {
    const ps = await tx.select().from(products).where(inArray(products.id, all)).orderBy(products.id).for("update");
    if (ps.length !== all.length) throw new InventoryError("Alguno de los productos ya no existe.");
    const target = ps.find((p) => p.id === input.targetId)!;
    if (!target.active) throw new InventoryError("El producto que se queda debe estar activo.");
    const bad = ps.find((p) => p.unit !== target.unit);
    if (bad) throw new InventoryError(`«${bad.name}» se maneja en otra unidad (${bad.unit} vs ${target.unit}): no se pueden unir.`);
    const merged = ps.find((p) => p.mergedInto);
    if (merged) throw new InventoryError(`«${merged.name}» ya fue unificado antes.`);
    const [busy] = await tx.select({ id: counts.id }).from(countLines).innerJoin(counts, eq(counts.id, countLines.countId))
      .where(and(inArray(countLines.productId, all), inArray(counts.status, ["open", "submitted"]))).limit(1);
    if (busy) throw new InventoryError(`Hay un conteo físico en curso (#${busy.id}) con estos productos: apruébalo o cancélalo primero.`);

    // Cost of what is in stock now, weighted by each product's units.
    const stock = await tx.select({ id: stockMovements.productId, q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` })
      .from(stockMovements).where(inArray(stockMovements.productId, all)).groupBy(stockMovements.productId);
    const q = new Map(stock.map((s) => [s.id, Number(s.q)]));
    let units = 0, value = 0;
    for (const p of ps) { const n = Math.max(0, q.get(p.id) ?? 0); units += n; value += n * p.costCents; }
    const cost = units > 0 ? Math.round(value / units) : target.costCents;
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
    if (cost !== target.costCents) await tx.insert(productCostHistory).values({ productId: target.id, oldCents: target.costCents, newCents: cost, ref: `Unificación de ${ps.length} productos`, userId: input.userId });
    await tx.update(products).set({ name, costCents: cost, reorderPoint: reorder, supplierId: target.supplierId ?? ps.find((p) => p.supplierId)?.supplierId ?? null })
      .where(eq(products.id, target.id));
    await tx.update(products).set({ active: false, mergedInto: target.id, mergedAt: new Date() }).where(inArray(products.id, sources));
    // Products unified earlier into one of these now lead to the target too.
    await tx.update(products).set({ mergedInto: target.id }).where(and(inArray(products.mergedInto, sources), ne(products.id, target.id)));
    return { target: target.id, merged: sources.length, qty: total, costCents: cost, name };
  });
}

/** Follows a unified product to the one that stayed. */
export async function current(productId: number): Promise<number> {
  const [p] = await db.select({ to: products.mergedInto }).from(products).where(eq(products.id, productId));
  return p?.to ?? productId;
}

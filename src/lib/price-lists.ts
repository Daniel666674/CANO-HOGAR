// Price lists: each customer can buy at "Distribuidor", "Mayorista"… — a % over the product's list price,
// with fixed prices for some products. Orders, the online store and Sofía all price through here.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, priceListItems, priceLists, products, users } from "@/db/schema";
import { InventoryError } from "@/lib/errors";

import { toPeso, unitPrice, type PriceRule } from "@/lib/price-rule";
export { toPeso, unitPrice, type PriceRule };

type Tx = Pick<typeof db, "select">;

/** A list with its fixed prices (only for the given products, when listed). */
export async function priceRule(listId: number | null | undefined, productIds?: number[], tx: Tx = db): Promise<PriceRule | null> {
  if (!listId) return null;
  const [l] = await tx.select().from(priceLists).where(eq(priceLists.id, listId));
  if (!l || !l.active) return null;
  const where = productIds?.length ? and(eq(priceListItems.listId, l.id), inArray(priceListItems.productId, productIds)) : eq(priceListItems.listId, l.id);
  const items = productIds && productIds.length === 0 ? [] : await tx.select({ productId: priceListItems.productId, priceCents: priceListItems.priceCents }).from(priceListItems).where(where);
  return { id: l.id, name: l.name, adjustPct: l.adjustPct, items: Object.fromEntries(items.map((i) => [i.productId, i.priceCents])) };
}

/** Prices for a customer: a function product → price in cents, plus the list's name. */
export async function customerPricer(customerId: number, productIds?: number[], tx: Tx = db) {
  const [c] = await tx.select({ listId: customers.priceListId }).from(customers).where(eq(customers.id, customerId));
  const rule = await priceRule(c?.listId, productIds, tx);
  return { rule, price: (p: { id: number; priceCents: number }) => unitPrice(rule, p) };
}

/** Every active list with its fixed prices, for screens that switch customers on the fly. */
export async function allRules(): Promise<Record<number, PriceRule>> {
  const lists = await db.select().from(priceLists).where(eq(priceLists.active, true));
  if (lists.length === 0) return {};
  const items = await db.select().from(priceListItems).where(inArray(priceListItems.listId, lists.map((l) => l.id)));
  return Object.fromEntries(lists.map((l) => [l.id, {
    id: l.id, name: l.name, adjustPct: l.adjustPct,
    items: Object.fromEntries(items.filter((i) => i.listId === l.id).map((i) => [i.productId, i.priceCents])),
  }]));
}

export async function listPriceLists() {
  return db.select({
    id: priceLists.id, name: priceLists.name, adjustPct: priceLists.adjustPct, notes: priceLists.notes, active: priceLists.active, updatedAt: priceLists.updatedAt,
    customers: sql<number>`(select count(*)::int from customers c where c.price_list_id = ${priceLists.id} and c.active)`,
    fixed: sql<number>`(select count(*)::int from price_list_items i where i.list_id = ${priceLists.id})`,
  }).from(priceLists).orderBy(asc(priceLists.name));
}

const cleanPct = (v: number) => {
  if (!Number.isFinite(v) || v < -90 || v > 200) throw new InventoryError("El ajuste debe estar entre -90% y +200%.");
  return Math.round(v * 100) / 100;
};

export async function saveList(input: { id?: number; name: string; adjustPct: number; notes?: string | null; active?: boolean }) {
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!name) throw new InventoryError("Ponle un nombre a la lista (por ejemplo «Distribuidor»).");
  const row = { name, adjustPct: cleanPct(input.adjustPct), notes: input.notes?.trim() || null, active: input.active ?? true, updatedAt: new Date() };
  try {
    if (input.id) { await db.update(priceLists).set(row).where(eq(priceLists.id, input.id)); return input.id; }
    const [r] = await db.insert(priceLists).values(row).returning({ id: priceLists.id });
    return r.id;
  } catch (e) {
    if (String((e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code) === "23505") throw new InventoryError("Ya existe una lista con ese nombre.");
    throw e;
  }
}

/** Sets fixed prices (null or empty = back to the list's %). */
export async function setFixedPrices(listId: number, prices: { productId: number; priceCents: number | null }[]) {
  const [l] = await db.select({ id: priceLists.id }).from(priceLists).where(eq(priceLists.id, listId));
  if (!l) throw new InventoryError("Lista no encontrada.");
  let changed = 0;
  await db.transaction(async (tx) => {
    for (const p of prices) {
      if (!Number.isInteger(p.productId) || p.productId <= 0) continue;
      if (p.priceCents == null) {
        const r = await tx.delete(priceListItems).where(and(eq(priceListItems.listId, listId), eq(priceListItems.productId, p.productId))).returning({ p: priceListItems.productId });
        changed += r.length;
        continue;
      }
      if (!Number.isFinite(p.priceCents) || p.priceCents < 0) throw new InventoryError("Hay un precio inválido.");
      await tx.insert(priceListItems).values({ listId, productId: p.productId, priceCents: toPeso(p.priceCents) })
        .onConflictDoUpdate({ target: [priceListItems.listId, priceListItems.productId], set: { priceCents: toPeso(p.priceCents), updatedAt: new Date() } });
      changed++;
    }
    await tx.update(priceLists).set({ updatedAt: new Date() }).where(eq(priceLists.id, listId));
  });
  return changed;
}

/** Deletes a list: its customers go back to list prices. */
export async function deleteList(listId: number) {
  await db.transaction(async (tx) => {
    await tx.update(customers).set({ priceListId: null }).where(eq(customers.priceListId, listId));
    await tx.delete(priceLists).where(eq(priceLists.id, listId));
  });
}

/** Products with their base price, for the list editor. */
export async function listProductsForPricing() {
  return db.select({ id: products.id, sku: products.sku, name: products.name, category: products.category, unit: products.unit, priceCents: products.priceCents, costCents: products.costCents })
    .from(products).where(eq(products.active, true)).orderBy(asc(products.name));
}

/** Choices for the customer form: active price lists and the people who sell. */
export async function customerFormOptions() {
  const [lists, sellers] = await Promise.all([
    db.select({ id: priceLists.id, name: priceLists.name }).from(priceLists).where(eq(priceLists.active, true)).orderBy(asc(priceLists.name)),
    db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.active, true), inArray(users.role, ["vendedor", "admin"]))).orderBy(asc(users.name)),
  ]);
  return { lists, sellers };
}

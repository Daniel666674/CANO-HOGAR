// One place for every barcode rule: what a scan means, whether a typed code is valid, and who already uses it.
// A code can belong to a product (one unit) or to one of its packs (a box of 24, a bale of 30, a 100 m roll).
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { productPacks, products } from "@/db/schema";
import { InventoryError } from "@/lib/inventory";
import { ean13CheckDigit, nextInternalBarcode } from "@/lib/internal-barcode";
import { allowsDecimals, round3, unitShort } from "@/lib/units";
import { codeProblem } from "@/lib/code-check";
export { codeProblem };

/** Same check-digit rule for EAN-13, exported for tests. */
export const ean13Ok = (c: string) => /^\d{13}$/.test(c) && ean13CheckDigit(c.slice(0, 12)) === Number(c[12]);

const nf = (n: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(n);

export interface CodeOwner { kind: "product" | "pack" | "sku"; productId: number; packId?: number; name: string }

/** Who already uses this code (as a barcode, a pack barcode or a SKU), ignoring the record being edited. */
export async function codeOwner(code: string, except: { productId?: number; packId?: number } = {}): Promise<CodeOwner | null> {
  const c = code.trim();
  if (!c) return null;
  const [p] = await db.select({ id: products.id, name: products.name }).from(products)
    .where(and(eq(products.barcode, c), except.productId ? ne(products.id, except.productId) : undefined)).limit(1);
  if (p) return { kind: "product", productId: p.id, name: p.name };
  const [k] = await db.select({ id: productPacks.id, productId: productPacks.productId, name: productPacks.name, qty: productPacks.qty, product: products.name })
    .from(productPacks).innerJoin(products, eq(products.id, productPacks.productId))
    .where(and(eq(productPacks.barcode, c), except.packId ? ne(productPacks.id, except.packId) : undefined)).limit(1);
  if (k) return { kind: "pack", productId: k.productId, packId: k.id, name: `${k.product} · ${k.name} × ${nf(round3(k.qty))}` };
  const [s] = await db.select({ id: products.id, name: products.name }).from(products)
    .where(and(sql`lower(${products.sku}) = lower(${c})`, except.productId ? ne(products.id, except.productId) : undefined)).limit(1);
  if (s) return { kind: "sku", productId: s.id, name: s.name };
  return null;
}

export const ownerText = (o: CodeOwner) => (o.kind === "sku" ? `es el SKU de «${o.name}»` : `ya lo usa «${o.name}»`);

/** Validates a barcode someone typed for a product or pack. Throws InventoryError with a clear message. */
export async function assertCodeFree(code: string, except: { productId?: number; packId?: number } = {}) {
  const problem = codeProblem(code);
  if (problem) throw new InventoryError(problem);
  const owner = await codeOwner(code, except);
  // A product's own SKU used as its barcode is fine; anything else is a clash.
  if (owner && !(owner.kind === "sku" && owner.productId === except.productId)) throw new InventoryError(`El código ${code} ${ownerText(owner)}.`);
}

export interface Resolved { productId: number; qty: number; pack: { id: number; name: string; qty: number } | null }

/** What a scan means: the product and how many units it counts (1, or the pack size). */
export async function resolveCode(code: string): Promise<Resolved | null> {
  const c = code.trim();
  if (!c) return null;
  const [p] = await db.select({ id: products.id, to: products.mergedInto }).from(products).where(eq(products.barcode, c)).limit(1);
  if (p) return { productId: p.to ?? p.id, qty: 1, pack: null };
  const [k] = await db.select().from(productPacks).where(and(eq(productPacks.barcode, c), eq(productPacks.active, true))).limit(1);
  if (k) return { productId: k.productId, qty: round3(k.qty), pack: { id: k.id, name: k.name, qty: round3(k.qty) } };
  const [s] = await db.select({ id: products.id, to: products.mergedInto }).from(products).where(sql`lower(${products.sku}) = lower(${c})`).limit(1);
  if (s) return { productId: s.to ?? s.id, qty: 1, pack: null };
  return null;
}

/* ───────────── Packs ───────────── */

export const PACK_NAMES = ["Caja", "Bulto", "Paquete", "Rollo", "Docena", "Fardo"];

export async function addPack(input: { productId: number; name: string; qty: number; barcode?: string | null }) {
  const name = input.name.trim().slice(0, 40);
  if (!name) throw new InventoryError("Escribe el nombre del empaque (Caja, Bulto, Rollo…).");
  const [p] = await db.select().from(products).where(eq(products.id, input.productId));
  if (!p) throw new InventoryError("Producto no encontrado.");
  const q = round3(input.qty);
  if (!Number.isFinite(q) || q <= 0) throw new InventoryError("La cantidad por empaque debe ser mayor que cero.");
  if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se maneja por ${unitShort(p.unit)}: la cantidad por empaque debe ser entera.`);
  if (q === 1 && !allowsDecimals(p.unit)) throw new InventoryError("Un empaque de 1 unidad es el mismo producto: usa su código normal.");
  const [same] = await db.select({ name: productPacks.name }).from(productPacks)
    .where(and(eq(productPacks.productId, p.id), eq(productPacks.active, true), sql`${productPacks.qty} = ${q}`)).limit(1);
  if (same) throw new InventoryError(`«${p.name}» ya tiene un empaque de ${nf(q)} ${unitShort(p.unit)} (${same.name}). Usa ese código.`);
  const typed = (input.barcode ?? "").replace(/\s+/g, "");
  if (typed) await assertCodeFree(typed);
  return db.transaction(async (tx) => {
    const barcode = typed || await nextInternalBarcode(tx);
    const [row] = await tx.insert(productPacks).values({ productId: p.id, name, qty: q, barcode }).returning();
    return row;
  });
}

export async function setPackActive(packId: number, active: boolean) {
  await db.update(productPacks).set({ active }).where(eq(productPacks.id, packId));
}

export const packsOf = (productId: number) =>
  db.select().from(productPacks).where(eq(productPacks.productId, productId)).orderBy(asc(productPacks.qty));

/** Every active pack code, for screens that resolve scans in the browser (orders, counts, receiving). */
export async function activePacks() {
  const rows = await db.select({ id: productPacks.id, productId: productPacks.productId, name: productPacks.name, qty: productPacks.qty, barcode: productPacks.barcode })
    .from(productPacks).innerJoin(products, eq(products.id, productPacks.productId))
    .where(and(eq(productPacks.active, true), eq(products.active, true))).orderBy(asc(productPacks.productId), asc(productPacks.qty));
  return rows.map((r) => ({ ...r, qty: round3(r.qty) }));
}
export type ActivePack = Awaited<ReturnType<typeof activePacks>>[number];

export const packLabel = (k: { name: string; qty: number }, unit: string) => `${k.name} × ${nf(k.qty)}${unit === "und" ? "" : ` ${unitShort(unit)}`}`;

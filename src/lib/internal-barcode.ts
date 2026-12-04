// Internal barcodes for products (and their packs) that have no factory barcode.
// Format: EAN-13 = "29" + 10-digit sequence + check digit (e.g. 2900000000015).
// Prefix 2 is the GS1 range reserved for in-store use, so these never collide with real
// factory (GS1) barcodes. Every USB scanner reads EAN-13.
import { eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { productPacks, products } from "@/db/schema";

export const INTERNAL_PREFIX = "29";

/** EAN-13 check digit for the first 12 digits. */
export function ean13CheckDigit(d12: string): number {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(d12[i]) * (i % 2 ? 3 : 1);
  return (10 - (s % 10)) % 10;
}

export function isValidEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
}

/** The internal barcode for sequence number n. */
export function internalBarcode(n: number): string {
  const d12 = INTERNAL_PREFIX + String(n).padStart(10, "0");
  if (d12.length !== 12) throw new Error("Se agotaron los códigos internos");
  return d12 + ean13CheckDigit(d12);
}

export const isInternalBarcode = (code: string | null | undefined) => !!code && code.startsWith(INTERNAL_PREFIX) && isValidEan13(code);

type Db = Pick<typeof db, "execute" | "select">; // db or a transaction

/** Next free internal barcode (skips any number someone typed by hand). */
export async function nextInternalBarcode(tx: Db = db): Promise<string> {
  for (let i = 0; i < 1000; i++) {
    const [{ n }] = await tx.execute<{ n: number }>(sql`select nextval('internal_barcode_seq')::int as n`);
    const code = internalBarcode(n);
    const [taken] = await tx.select({ id: products.id }).from(products).where(eq(products.barcode, code)).limit(1);
    const [pack] = await tx.select({ id: productPacks.id }).from(productPacks).where(eq(productPacks.barcode, code)).limit(1);
    if (!taken && !pack) return code;
  }
  throw new Error("No se pudo generar un código interno");
}

/** Give an internal barcode to every product that has none. Returns how many were assigned. */
export async function assignMissingBarcodes(): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: products.id }).from(products).where(isNull(products.barcode)).orderBy(products.id).for("update");
    for (const r of rows) await tx.update(products).set({ barcode: await nextInternalBarcode(tx) }).where(eq(products.id, r.id));
    return rows.length;
  });
}

/** Count of products without any barcode. */
export async function missingBarcodeCount(): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(products).where(isNull(products.barcode));
  return r.n;
}

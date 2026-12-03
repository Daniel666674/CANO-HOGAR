// Internal barcodes. Run with `npm test` against a throwaway database.
import assert from "node:assert/strict";
import { inArray, sql as q } from "drizzle-orm";
import { db, sql } from "../src/db";
import { products } from "../src/db/schema";
import { assignMissingBarcodes, ean13CheckDigit, internalBarcode, isInternalBarcode, isValidEan13, missingBarcodeCount, nextInternalBarcode } from "../src/lib/internal-barcode";

async function main() {
  // Check digit: known GS1 examples
  assert.equal(ean13CheckDigit("400638133393"), 1);
  assert.ok(isValidEan13("4006381333931"));
  assert.ok(!isValidEan13("4006381333932"));
  assert.equal(internalBarcode(1), "2900000000018");
  assert.ok(isInternalBarcode(internalBarcode(123456)) && !isInternalBarcode("7709123400005") && !isInternalBarcode("1435249020"));
  for (let n = 1; n < 2000; n += 37) assert.ok(isValidEan13(internalBarcode(n)));

  // Sequence: unique, valid, skips a code someone typed by hand
  const a = await nextInternalBarcode();
  const [{ n }] = await db.execute<{ n: number }>(q`select last_value::int as n from internal_barcode_seq`);
  const tag = Date.now().toString();
  const [squat] = await db.insert(products).values({ sku: "SQ" + tag, name: "Ocupa", barcode: internalBarcode(n + 1) }).returning();
  const b = await nextInternalBarcode();
  assert.ok(isInternalBarcode(a) && isInternalBarcode(b) && a !== b);
  assert.notEqual(b, squat.barcode, "skips a taken code");
  assert.equal(b, internalBarcode(n + 2));

  // Bulk assignment for products without a code; factory codes untouched
  const made = await db.insert(products).values([
    { sku: "B1" + tag, name: "Sin código 1" }, { sku: "B2" + tag, name: "Sin código 2" },
    { sku: "B3" + tag, name: "De fábrica", barcode: "1435249020" + tag.slice(-3) },
  ]).returning();
  assert.ok((await missingBarcodeCount()) >= 2);
  assert.ok((await assignMissingBarcodes()) >= 2);
  assert.equal(await missingBarcodeCount(), 0);
  const after = await db.select().from(products).where(inArray(products.id, made.map((m) => m.id))).orderBy(products.id);
  assert.ok(isInternalBarcode(after[0].barcode) && isInternalBarcode(after[1].barcode) && after[0].barcode !== after[1].barcode);
  assert.equal(after[2].barcode, made[2].barcode, "factory code kept");
  assert.equal(await assignMissingBarcodes(), 0);

  // Concurrent generation never repeats
  const many = await Promise.all(Array.from({ length: 20 }, () => nextInternalBarcode()));
  assert.equal(new Set(many).size, 20);

  await db.delete(products).where(inArray(products.id, [squat.id, ...made.map((m) => m.id)]));
  console.log("barcodes: ok");
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

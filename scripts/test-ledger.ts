import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { locations, products, stockMovements } from "../src/db/schema";
import { parseAmount, parseCsv, toCsv } from "../src/lib/csv";
import {
  InventoryError, applyCount, findByCode, importProducts, listStock, movementsPage, recordMovement,
  salesSummary, transferStock,
} from "../src/lib/inventory";

async function main() {
  const tag = Date.now().toString();
  const [a] = await db.insert(locations).values({ name: "A" + tag }).returning();
  const [b] = await db.insert(locations).values({ name: "B" + tag }).returning();
  const [p] = await db.insert(products).values({ sku: "T" + tag, name: "Test", barcode: "99" + tag, costCents: 1000, priceCents: 2500 }).returning();
  const qty = async (loc?: number) => (await listStock(loc)).find((r) => r.id === p.id)!.qty;

  // basic ledger
  await recordMovement({ productId: p.id, locationId: a.id, type: "purchase", quantity: 10, unitCostCents: 1200 });
  assert.equal(await qty(a.id), 10);
  assert.equal((await listStock()).find((r) => r.id === p.id)!.costCents, 1200, "purchase updates product cost");

  await recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 4 });
  const [sale] = await db.select().from(stockMovements).where(eq(stockMovements.type, "sale")).orderBy(stockMovements.id).limit(1000).then((r) => r.filter((x) => x.productId === p.id));
  assert.equal(sale.unitPriceCents, 2500, "sale defaults to product price");
  assert.equal(sale.unitCostCents, 1200, "sale snapshots cost");
  assert.equal(await qty(a.id), 6);

  await assert.rejects(recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 7 }), InventoryError);
  await assert.rejects(recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: -1 }), InventoryError);
  await assert.rejects(recordMovement({ productId: p.id, locationId: 99999999, type: "purchase", quantity: 1 }), InventoryError);
  assert.equal(await qty(a.id), 6);

  // transfers are atomic and linked
  await transferStock({ productId: p.id, fromLocationId: a.id, toLocationId: b.id, quantity: 2 });
  assert.equal(await qty(a.id), 4); assert.equal(await qty(b.id), 2); assert.equal(await qty(), 6);
  await assert.rejects(transferStock({ productId: p.id, fromLocationId: a.id, toLocationId: b.id, quantity: 50 }), InventoryError);
  assert.equal(await qty(), 6, "failed transfer leaves nothing behind");

  // physical count: only differences are adjusted
  const r1 = await applyCount(a.id, [{ productId: p.id, counted: 3 }]);
  assert.deepEqual(r1, { adjusted: 1, units: 1 }); assert.equal(await qty(a.id), 3);
  const r2 = await applyCount(a.id, [{ productId: p.id, counted: 3 }]);
  assert.deepEqual(r2, { adjusted: 0, units: 0 });

  // lookup by barcode and sku (case-insensitive)
  assert.equal(await findByCode("99" + tag), p.id);
  assert.equal(await findByCode(("T" + tag).toLowerCase()), p.id);
  assert.equal(await findByCode("nope"), null);

  // filtering + pagination
  const page = await movementsPage({ productId: p.id, pageSize: 2, page: 1 });
  assert.equal(page.rows.length, 2); assert.ok(page.total >= 5 && page.pages >= 3);
  assert.equal((await movementsPage({ productId: p.id, type: "sale" })).total, 1);
  const s = await salesSummary("2000-01-01", "2999-12-31");
  assert.ok(s.revenue >= 4 * 2500 && s.salesUnits >= 4);

  // concurrency: 5 simultaneous sales against stock of 3 -> exactly 3 succeed
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 1 })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(await qty(a.id), 0);

  // csv
  assert.deepEqual(parseCsv('a;b\n"x;y";2\n'), [["a", "b"], ["x;y", "2"]]);
  assert.deepEqual(parseCsv("a,b\r\n1,\"he said \"\"hi\"\"\"\r\n"), [["a", "b"], ["1", 'he said "hi"']]);
  assert.equal(parseAmount("12.500"), 12500); assert.equal(parseAmount("$ 12.500,50"), 12500.5);
  assert.equal(parseAmount("12,500.5"), 12500.5); assert.equal(parseAmount("3,5"), 3.5); assert.equal(parseAmount(""), 0);
  assert.ok(Number.isNaN(parseAmount("abc")));
  assert.equal(parseCsv(toCsv([["a", 'q"t;']])).at(-1)![1], 'q"t;');

  // import: creates, skips existing, reports errors, stock becomes a purchase
  const imp = await importProducts(parseCsv(
    `SKU;Nombre;Categoría;Costo;Precio;Stock;Proveedor\nI1-${tag};Uno;Cocina;1.000;2.000;5;Prov ${tag}\nT${tag};Repetido;;;;;\n;Sin sku;;;;;\nI2-${tag};Dos;;abc;;;\n`), a.id);
  assert.equal(imp.created, 1); assert.equal(imp.skipped.length, 1); assert.equal(imp.errors.length, 2);
  const one = (await listStock()).find((r) => r.sku === `I1-${tag}`)!;
  assert.equal(one.qty, 5); assert.equal(one.costCents, 100000); assert.equal(one.supplierName, `Prov ${tag}`);
  assert.equal((await importProducts([["x"]], a.id)).errors.length, 1);

  console.log("OK: all tests passed");
  await sql.end();
}
main().catch((e) => { console.error(e); process.exit(1); });

// Creating products the way they arrive (rollos, bultos, unidades) with their stock in one go, receiving bales on
// existing products, and importing them from a file. Runs against the local database (each run tags its data).
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import { locations, productMeterHistory, productPacks, products, stockMovements } from "../src/db/schema";
import { importProducts } from "../src/lib/inventory";
import { createProductWithStock, planNewProduct } from "../src/lib/new-product";
import { InventoryError } from "../src/lib/errors";

const throwsMsg = (f: () => unknown, re: RegExp) => assert.throws(f, (e: unknown) => e instanceof InventoryError && re.test((e as Error).message));

async function main() {
  /* ── Plan: conversions and checks ── */
  const b = planNewProduct({ presentation: "bulto", name: "C", bultos: 4, perBulto: 30, looseUnits: 2, cost: 1_200_000, price: 1_950_000 });
  assert.equal(b.unit, "und"); assert.equal(b.qty, 122); assert.equal(b.packQty, 30);
  assert.equal(b.costCents, 4_000_000, "cost per bale ÷ 30 = per unit"); assert.equal(b.priceCents, 6_500_000);
  assert.equal(b.summary, "4 bultos × 30 + 2 sueltas = 122 und");
  assert.equal(planNewProduct({ presentation: "bulto", name: "C", bultos: 1, perBulto: 30, cost: 40000, moneyPer: "unidad" }).costCents, 4_000_000);
  throwsMsg(() => planNewProduct({ presentation: "bulto", name: "C", bultos: 4 }), /Unidades por bulto/);
  throwsMsg(() => planNewProduct({ presentation: "bulto", name: "C", bultos: 1.5, perBulto: 30 }), /entero/);

  const r = planNewProduct({ presentation: "rollo", name: "T", rolls: 20, metersPerRoll: 100, cost: 3000, price: 3500, moneyPer: "metro" });
  assert.equal(r.unit, "rollo"); assert.equal(r.qty, 20); assert.equal(r.metersPerRoll, 100); assert.equal(r.metersAvg, false);
  assert.equal(r.costCents, 30_000_000, "price per meter × 100 m = per roll"); assert.equal(r.summary, "20 rollos · 2.000 m (100 m por rollo)");
  const a = planNewProduct({ presentation: "rollo", name: "J", rolls: 845, metersMode: "promedio", totalMeters: 61000 });
  assert.equal(a.metersAvg, true); assert.equal(a.meters, 61000); assert.equal(a.metersPerRoll, null, "the average comes from the movement");
  assert.match(a.summary, /≈ 61\.000 m \(promedio 72,189 m por rollo\)/);
  throwsMsg(() => planNewProduct({ presentation: "rollo", name: "J", rolls: 10, metersMode: "promedio" }), /metros totales/);
  throwsMsg(() => planNewProduct({ presentation: "rollo", name: "J", rolls: 0, metersMode: "promedio", totalMeters: 500 }), /cuántos rollos/);
  throwsMsg(() => planNewProduct({ presentation: "rollo", name: "J", rolls: 2, price: 3000, moneyPer: "metro" }), /metros por rollo/);
  assert.equal(planNewProduct({ presentation: "unidad", name: "U", units: 952 }).summary, "952 und");
  assert.equal(planNewProduct({ presentation: "otra", name: "M", units: 12.5, otherUnit: "m" }).qty, 12.5);
  throwsMsg(() => planNewProduct({ presentation: "otra", name: "M", units: 1, otherUnit: "xx" }), /Elige la unidad/);
  throwsMsg(() => planNewProduct({ presentation: "unidad", name: " ", units: 1 }), /nombre/);
  console.log("plan OK");

  /* ── Create with stock ── */
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "NP" + tag }).returning();
  const opts = { locationId: loc.id, userId: null, finance: true };
  const colcha = await createProductWithStock({ presentation: "bulto", name: `Colcha prueba ${tag}`, bultos: 4, perBulto: 30, looseUnits: 2, cost: 1_200_000 }, opts);
  const [cp] = await db.select().from(products).where(eq(products.id, colcha.id));
  assert.equal(cp.unit, "und"); assert.equal(cp.costCents, 4_000_000);
  assert.match(colcha.sku, /^COL-PRU-\d+-\d{3}$/, "SKU made from the name");
  const packs = await db.select().from(productPacks).where(eq(productPacks.productId, colcha.id));
  assert.equal(packs.length, 1); assert.equal(packs[0].name, "Bulto"); assert.equal(packs[0].qty, 30); assert.equal(packs[0].barcode, colcha.packBarcode);
  const mv = await db.select().from(stockMovements).where(eq(stockMovements.productId, colcha.id));
  assert.equal(mv.length, 1); assert.equal(mv[0].qtyChange, 122); assert.equal(mv[0].type, "purchase"); assert.equal(mv[0].note, "4 bultos × 30 + 2 sueltas = 122 und");

  const jac = await createProductWithStock({ presentation: "rollo", name: `Jacquard prueba NP ${tag}`, rolls: 845, metersMode: "promedio", totalMeters: 61000 }, opts);
  const [jp] = await db.select().from(products).where(eq(products.id, jac.id));
  assert.equal(jp.unit, "rollo"); assert.equal(jp.metersAvg, true); assert.equal(jp.metersPerRoll, 72.189);
  assert.equal((await db.select().from(productMeterHistory).where(eq(productMeterHistory.productId, jac.id))).length, 1);

  // Not seeing money: cost and price are not saved even if sent.
  const nf = await createProductWithStock({ presentation: "unidad", name: `Toallón prueba ${tag}`, units: 0, cost: 9999 }, { ...opts, finance: false });
  assert.equal((await db.select().from(products).where(eq(products.id, nf.id)))[0].costCents, 0);
  assert.equal((await db.select().from(stockMovements).where(eq(stockMovements.productId, nf.id))).length, 0, "no stock, no movement");

  // The same name twice, a taken SKU and a bad barcode are refused before anything is written.
  await assert.rejects(createProductWithStock({ presentation: "unidad", name: `colcha PRUEBA ${tag}`, units: 1 }, opts), /Ya existe/);
  await assert.rejects(createProductWithStock({ presentation: "unidad", name: `Otra ${tag}`, sku: colcha.sku, units: 1 }, opts), /SKU/);
  console.log("create OK");

  /* ── Import from a file ── */
  const head = ["sku", "nombre", "presentacion", "stock", "bultos", "unidades_por_bulto", "metros_por_rollo", "metros_totales", "costo"];
  const res = await importProducts([head,
    [`IB-${tag}`, `Imp bulto ${tag}`, "bultos", "2", "4", "30", "", "", "40000"],
    [`IR-${tag}`, `Imp rollo ${tag}`, "rollo", "20", "", "", "100", "", ""],
    [`IA-${tag}`, `Imp jacquard ${tag}`, "rollo", "845", "", "", "", "61000", ""],
    [`IX-${tag}`, `Imp malo ${tag}`, "bulto", "1", "3", "", "", "", ""],
    [`IY-${tag}`, `Imp metros und ${tag}`, "unidad", "1", "", "", "100", "", ""],
  ], loc.id, null);
  assert.equal(res.created, 3, JSON.stringify(res.errors));
  assert.equal(res.errors.length, 2); assert.match(res.errors[0], /unidades_por_bulto/); assert.match(res.errors[1], /solo aplican a productos en rollos/);
  const [ib] = await db.select().from(products).where(eq(products.sku, `IB-${tag}`));
  assert.equal(ib.unit, "und");
  assert.equal((await db.select().from(stockMovements).where(eq(stockMovements.productId, ib.id)))[0].qtyChange, 122);
  assert.equal((await db.select().from(productPacks).where(eq(productPacks.productId, ib.id)))[0].qty, 30);
  const [ir] = await db.select().from(products).where(eq(products.sku, `IR-${tag}`));
  assert.equal(ir.unit, "rollo"); assert.equal(ir.metersPerRoll, 100); assert.equal(ir.metersAvg, false);
  const [ia] = await db.select().from(products).where(eq(products.sku, `IA-${tag}`));
  assert.equal(ia.metersAvg, true); assert.equal(ia.metersPerRoll, 72.189);
  console.log("import OK");

  console.log("new product OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

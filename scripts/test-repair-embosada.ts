// The «tela embosada» repair on a copy of the real case: 21 colors (15 of 1 cm, 6 of 2 cm), each with its «Stock
// inicial», all unified into one product. After the repair: two products in rolls, with exactly their rolls.
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { locations, productCostHistory, products, stockMovements, orderLines, customers, users } from "../src/db/schema";
import { findByCode } from "../src/lib/inventory";
import { createOrder } from "../src/lib/sales";
import { hashPassword } from "../src/lib/password";
import { repairEmbosada } from "./repair-embosada";

async function main() {
  const tag = Date.now().toString().slice(-8);
  const sku = `TE${tag}`;
  const [loc] = await db.insert(locations).values({ name: "EMB" + tag }).returning();
  const t0 = Date.now() - 86_400_000;
  const colors1 = ["beige", "gris medio", "negro", "azul", "rojo", "verde botella", "blanco", "cafe", "rosado", "lila", "vinotinto", "mostaza", "gris claro", "azul rey", "estampado"];
  const colors2 = ["lila", "azul oscuro", "azul medio", "rojo", "verde botella", "blanco"];
  const q1 = [7, 21, 20, 3, 21, 7, 17, 24, 23, 8, 24, 11, 29, 155, 54], q2 = [3, 3, 1, 1, 2, 31];
  const all = [...colors1.map((c, i) => ({ name: `Tela embosada 1 cm ${c} (rollo 100 m)`, cat: "Tela embosada 1 cm", q: q1[i] })),
    ...colors2.map((c, i) => ({ name: `Tela embosada 2 cm unicolor ${c}`, cat: "Tela embosada 2 cm", q: q2[i] }))];
  const [main] = await db.insert(products).values({ sku, name: "Tela embosada", unit: "rollo", category: "Tela embosada 2 cm", costCents: 10_968 }).returning();
  const [rollo] = await db.insert(products).values({ sku: `${sku}-ROLLO`, name: "Tela embosada rollo", unit: "rollo", category: "Tela embosada 1 cm", costCents: 12_230 }).returning();
  const ids: number[] = [];
  for (const [i, x] of all.entries()) {
    const at = new Date(t0 + i * 25);
    const [p] = await db.insert(products).values({ sku: `${sku}-C${i}`, name: x.name, category: x.cat, unit: "rollo", barcode: `55${tag}${String(i).padStart(2, "0")}`, active: false, mergedInto: main.id, createdAt: at }).returning();
    await db.insert(stockMovements).values({ productId: main.id, locationId: loc.id, type: "purchase", qtyChange: x.q, unitCostCents: 0, reference: "Importación", note: "Stock inicial", createdAt: new Date(at.getTime() + 6) });
    ids.push(p.id);
  }
  await db.insert(productCostHistory).values({ productId: main.id, oldCents: 0, newCents: 300_000, ref: "Edición manual" }); // the 17 rolls of color #7 (1 cm)

  // A sale on the unified product: it cannot be split by itself, so nothing is touched.
  const [u] = await db.insert(users).values({ name: "R " + tag, username: "re" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [c] = await db.insert(customers).values({ name: "C " + tag }).returning();
  const order = await createOrder({ customerId: c.id, locationId: loc.id, lines: [{ productId: main.id, qty: 1 }], userId: u.id, allowPrices: false });
  assert.match(await repairEmbosada({ sku, rolloSku: `${sku}-ROLLO` }), /NO SE HIZO NADA: hay 1 líneas de pedidos/);
  assert.equal((await db.select().from(stockMovements).where(eq(stockMovements.productId, main.id))).length, 21, "nothing moved");
  await db.delete(orderLines).where(eq(orderLines.orderId, order));

  const r = await repairEmbosada({ sku, rolloSku: `${sku}-ROLLO` });
  assert.match(r, /424 rollos de 15 colores.*41 rollos de 6 colores/, r);
  const [p1] = await db.select().from(products).where(eq(products.id, rollo.id));
  const [p2] = await db.select().from(products).where(eq(products.id, main.id));
  assert.deepEqual([p1.name, p1.sku, p1.unit, p1.category, p1.active], ["Tela embosada 1 cm", `${sku}-1CM`, "rollo", "Tela embosada 1 cm", true]);
  assert.deepEqual([p2.name, p2.sku, p2.unit, p2.category, p2.active], ["Tela embosada 2 cm", `${sku}-2CM`, "rollo", "Tela embosada 2 cm", true]);
  const stock = async (id: number) => (await db.select().from(stockMovements).where(eq(stockMovements.productId, id))).reduce((t, m) => t + Number(m.qtyChange), 0);
  assert.equal(await stock(rollo.id), 424);
  assert.equal(await stock(main.id), 41);
  assert.equal(p1.costCents, Math.round((17 * 300_000) / 424), "the only known cost, spread over the 1 cm rolls");
  assert.equal(p2.costCents, 0);
  assert.ok(p1.barcode && p2.barcode && p1.barcode !== p2.barcode, "each one gets its own barcode");
  // Old barcodes lead to the right thickness.
  assert.equal(await findByCode(`55${tag}05`), rollo.id, "1 cm verde botella → 1 cm");
  assert.equal(await findByCode(`55${tag}19`), main.id, "2 cm verde botella → 2 cm");
  const src = await db.select().from(products).where(inArray(products.id, ids));
  assert.ok(src.every((p) => !p.active && p.mergedInto === (p.category === "Tela embosada 1 cm" ? rollo.id : main.id)));
  // Running it again changes nothing.
  assert.match(await repairEmbosada({ sku, rolloSku: `${sku}-ROLLO` }), /NO SE HIZO NADA/);
  console.log("repair embosada OK");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });

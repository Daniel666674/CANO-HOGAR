// Smart replenishment: purchase orders with partial receipts, "en camino", suggestions from real sales, supplier metrics.
import assert from "node:assert/strict";
import { eq, sql as q } from "drizzle-orm";
import { db, sql } from "../src/db";
import { appSettings, locations, productPacks, products, purchaseOrders, stockMovements, suppliers, users } from "../src/db/schema";
import { listStock, recordMovement } from "../src/lib/inventory";
import {
  cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, getPurchaseOrder, poPendingByProduct, receivePurchaseOrder,
  removePurchaseOrderLine, setPurchaseOrderLine,
} from "../src/lib/purchase-orders";
import { availability } from "../src/lib/availability";
import { defaultLeadDays, replenishment, supplierMetrics } from "../src/lib/replenish";
import { reverseMovement, setSetting } from "../src/lib/control";
import { hashPassword } from "../src/lib/password";
import { daysAgoISO } from "../src/lib/format";

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "REP" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Admin REP", username: "rp" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [nat] = await db.insert(suppliers).values({ name: "Textiles Medellín " + tag, country: "Colombia", currency: "COP", kind: "fabricante" }).returning();
  const [imp] = await db.insert(suppliers).values({ name: "Shaoxing " + tag, country: "China", currency: "USD", kind: "fabricante", leadTimeDays: 80 }).returning();
  const [p] = await db.insert(products).values({ sku: "REP-P" + tag, name: "Cobija REP", unit: "und", costCents: 2_000_000, priceCents: 3_000_000, supplierId: nat.id }).returning();
  const [t] = await db.insert(products).values({ sku: "REP-T" + tag, name: "Tela REP", unit: "m", costCents: 500_000, priceCents: 800_000, supplierId: imp.id }).returning();
  const stock = async (id: number) => (await listStock(loc.id)).find((x) => x.id === id)!.qty;

  /* ── Purchase orders ── */
  await assert.rejects(createPurchaseOrder({ supplierId: nat.id, locationId: loc.id, userId: u.id, lines: [] }), /al menos un producto/);
  await assert.rejects(createPurchaseOrder({ supplierId: nat.id, locationId: loc.id, userId: u.id, lines: [{ productId: p.id, qty: 2.5 }] }), /entero/);
  const po = await createPurchaseOrder({
    supplierId: nat.id, locationId: loc.id, userId: u.id, expectedOn: daysAgoISO(-30), supplierRef: "COT-77",
    lines: [{ productId: p.id, qty: 100, unitCostCents: 1_800_000 }, { productId: t.id, qty: 40 }, { productId: p.id, qty: 20 }], // same product twice: merged
  });
  let o = (await getPurchaseOrder(po))!;
  assert.equal(o.lines.length, 2);
  const lp = o.lines.find((l) => l.productId === p.id)!, lt = o.lines.find((l) => l.productId === t.id)!;
  assert.equal(lp.qtyOrdered, 120);
  assert.equal(lt.unitCostCents, 500_000, "no cost given: the product's current cost");
  assert.equal((await poPendingByProduct()).get(p.id), 120);
  assert.equal((await availability())({ id: p.id, qty: 0 }).transitPo, 120, "open order counts as en camino");

  // Change lines while nothing arrived.
  await setPurchaseOrderLine(po, t.id, 50, null);
  assert.equal((await getPurchaseOrder(po))!.lines.find((l) => l.productId === t.id)!.qtyOrdered, 50);

  // First delivery: part of the cobijas. Over-receiving is refused.
  await assert.rejects(receivePurchaseOrder(po, new Map([[lp.id, 121]]), u.id), /faltan 120/);
  await assert.rejects(receivePurchaseOrder(po, new Map(), u.id), /al menos un producto/);
  const r1 = await receivePurchaseOrder(po, new Map([[lp.id, 70]]), u.id, "REM-1");
  assert.deepEqual(r1, { lines: 1, closed: false });
  assert.equal(await stock(p.id), 70);
  const [pr] = await db.select({ c: products.costCents }).from(products).where(eq(products.id, p.id));
  assert.equal(pr.c, 1_800_000, "agreed cost becomes the cost (first stock)");
  o = (await getPurchaseOrder(po))!;
  assert.equal(o.status, "partial");
  assert.ok(o.firstReceivedAt);
  assert.equal((await poPendingByProduct()).get(p.id), 50);
  await assert.rejects(setPurchaseOrderLine(po, t.id, 10, null), /no le ha llegado nada/);
  await assert.rejects(removePurchaseOrderLine(po, lt.id), /no le ha llegado nada/);
  await assert.rejects(cancelPurchaseOrder(po, null), /ciérrala con faltante/);
  const [mv] = await db.select().from(stockMovements).where(eq(stockMovements.reference, `OC-${String(po).padStart(5, "0")}`));
  assert.equal(mv.source, "po");
  assert.match(mv.note ?? "", /REM-1 · COT-77/);
  await assert.rejects(reverseMovement(mv.id, u.id, "prueba"), /orden de compra/);

  // Second delivery completes the tela; the rest of the cobijas won't come: close with shortfall.
  await receivePurchaseOrder(po, new Map([[lt.id, 50], [lp.id, 30]]), u.id);
  assert.equal((await getPurchaseOrder(po))!.status, "partial");
  await closePurchaseOrder(po, "No tienen más");
  o = (await getPurchaseOrder(po))!;
  assert.equal(o.status, "closed");
  assert.equal((await poPendingByProduct()).get(p.id), undefined, "closed order is not en camino");
  await assert.rejects(receivePurchaseOrder(po, new Map([[lp.id, 1]]), u.id), /cerrada/);

  // Full receipt closes by itself; an order with nothing received can be cancelled.
  const po2 = await createPurchaseOrder({ supplierId: nat.id, locationId: loc.id, userId: u.id, lines: [{ productId: p.id, qty: 10 }] });
  const l2 = (await getPurchaseOrder(po2))!.lines[0];
  assert.equal((await receivePurchaseOrder(po2, new Map([[l2.id, 10]]), u.id)).closed, true);
  const po3 = await createPurchaseOrder({ supplierId: nat.id, locationId: loc.id, userId: u.id, lines: [{ productId: p.id, qty: 5 }] });
  await assert.rejects(closePurchaseOrder(po3, null), /anúlala/);
  await cancelPurchaseOrder(po3, "Ya no");
  assert.equal((await getPurchaseOrder(po3))!.status, "cancelled");
  console.log("purchase orders OK");

  /* ── Supplier metrics ── */
  // Make the first order look like it took 12 days.
  await db.update(purchaseOrders).set({ createdAt: q`first_received_at - interval '12 days'` }).where(eq(purchaseOrders.id, po));
  await db.update(purchaseOrders).set({ createdAt: q`first_received_at - interval '8 days'` }).where(eq(purchaseOrders.id, po2));
  const m = (await supplierMetrics()).get(nat.id)!;
  assert.equal(m.orders, 2);
  assert.equal(m.leadDays, 10, "average of 12 and 8");
  // po: 100 of 120 cobijas + 50 of 50 tela = 150/170; po2: 10/10 → 160/180 = 88.9%
  assert.equal(m.fillRate, 88.9);
  assert.equal(m.late, 0);
  assert.equal(defaultLeadDays({ country: "Colombia", currency: "COP" }), 15);
  assert.equal(defaultLeadDays({ country: "India", currency: "USD" }), 75);
  console.log("supplier metrics OK");

  /* ── Suggestions ── */
  await setSetting("safety_days", 10, u.id);
  await setSetting("cover_days", 30, u.id);
  // 90 days of history: 90 cobijas sold = 1 per day.
  await db.update(products).set({ createdAt: q`now() - interval '200 days'` }).where(eq(products.id, p.id));
  await recordMovement({ productId: p.id, locationId: loc.id, type: "sale", quantity: 90 });
  const before = await stock(p.id); // 110 − 90 = 20
  assert.equal(before, 20);
  let row = (await replenishment()).find((x) => x.id === p.id)!;
  assert.equal(row.daily, 1);
  assert.equal(row.leadDays, 10, "lead time from the supplier's real deliveries");
  assert.equal(row.leadSource, "historial");
  assert.equal(row.reorderLevel, 20, "1/day × (10 lead + 10 safety)");
  assert.equal(row.target, 50, "reorder level + 30 days");
  assert.equal(row.suggest, 30, "50 − 20");
  assert.equal(row.daysLeft, 20);
  assert.equal(row.state, "order", "20 days left > 10 days lead: not urgent yet");
  assert.equal(row.national, true);

  // With a pack of 25, the order is rounded up to whole packs.
  await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 25, barcode: "REP" + tag });
  row = (await replenishment()).find((x) => x.id === p.id)!;
  assert.equal(row.suggest, 50, "30 → 2 bultos of 25");
  assert.equal(row.packName, "Bulto");

  // An open order covering it removes the suggestion.
  const po4 = await createPurchaseOrder({ supplierId: nat.id, locationId: loc.id, userId: u.id, lines: [{ productId: p.id, qty: 50 }] });
  row = (await replenishment()).find((x) => x.id === p.id)!;
  assert.equal(row.transit, 50);
  assert.equal(row.suggest, 0);
  await cancelPurchaseOrder(po4, null);

  // Sell more: 12 left = 12 days < 10 lead? no — 8 left: urgent.
  await recordMovement({ productId: p.id, locationId: loc.id, type: "sale", quantity: 12 });
  row = (await replenishment()).find((x) => x.id === p.id)!;
  assert.equal(row.daysLeft, 7, "8 left at 102/90 per day");
  assert.equal(row.state, "urgent");

  // Imported product: the supplier's fixed lead time wins; no sales and no minimum = idle.
  const tr = (await replenishment()).find((x) => x.id === t.id)!;
  assert.equal(tr.leadDays, 80);
  assert.equal(tr.leadSource, "proveedor");
  assert.equal(tr.state, "idle");
  assert.equal(tr.national, false);
  // A manual minimum still works without sales.
  await db.update(products).set({ reorderPoint: 60 }).where(eq(products.id, t.id));
  const tr2 = (await replenishment()).find((x) => x.id === t.id)!;
  assert.equal(tr2.reorderLevel, 60);
  assert.equal(tr2.suggest, 70, "up to twice the minimum: 120 − 50");
  console.log("suggestions OK");

  await db.delete(appSettings);
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

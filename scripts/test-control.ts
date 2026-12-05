// Inventory control: adjustment reasons and approvals, undoing movements, cycle counts, accuracy, availability, health.
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { appSettings, counts, customers, locations, products, shipmentLines, stockMovements, users } from "../src/db/schema";
import { listStock, recordMovement, transferStock } from "../src/lib/inventory";
import {
  approveAdjustment, checkReason, getSettings, listAdjustmentRequests, pendingAdjustments, rejectAdjustment, requestAdjustment,
  reverseMovement, setSetting, shrinkage, warehouseHealth,
} from "../src/lib/control";
import { approveCount, accuracyOf, cycleSchedule, needsRecount, saveCountLines, startCount, submitCount } from "../src/lib/counts";
import { availability } from "../src/lib/availability";
import { createOrder, dispatchOrder } from "../src/lib/sales";
import { createShipment } from "../src/lib/imports";
import { hashPassword } from "../src/lib/password";
import { todayISO } from "../src/lib/format";

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "CTL" + tag }).returning();
  const [loc2] = await db.insert(locations).values({ name: "CTL2" + tag }).returning();
  const [admin] = await db.insert(users).values({ name: "Admin CTL", username: "ca" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [bod] = await db.insert(users).values({ name: "Bodega CTL", username: "cb" + tag, role: "bodega", passwordHash: hashPassword("x12345678") }).returning();
  const cat = "Cat " + tag;
  const [p] = await db.insert(products).values({ sku: "CTL-P" + tag, name: "Sábana CTL", unit: "und", costCents: 1_000_000, priceCents: 1_500_000, category: cat }).returning();
  const [q] = await db.insert(products).values({ sku: "CTL-Q" + tag, name: "Funda CTL", unit: "und", costCents: 200_000, priceCents: 400_000, category: cat + " B" }).returning();
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 1_000_000 });
  await recordMovement({ productId: q.id, locationId: loc.id, type: "purchase", quantity: 50 });
  const stock = async (id: number, l = loc.id) => (await listStock(l)).find((x) => x.id === id)!.qty;
  const cost = async (id: number) => (await db.select({ c: products.costCents }).from(products).where(eq(products.id, id)))[0].c;

  /* ── Reasons ── */
  assert.throws(() => checkReason("", -1), /motivo/);
  assert.throws(() => checkReason("dano", 2), /solo sirve para restar/);
  assert.throws(() => checkReason("sobrante", -2), /solo sirve para sumar/);
  assert.equal(checkReason("conteo", 3), "conteo");
  console.log("reasons OK");

  /* ── Approval limit ── */
  await setSetting("adjust_approval_pesos", 50_000, admin.id); // $50.000
  assert.equal((await getSettings()).adjust_approval_pesos, 50_000);
  // Bodega, 2 × $10.000 = $20.000: under the limit, applied right away.
  const small = await requestAdjustment({ productId: p.id, locationId: loc.id, qty: -2, reason: "dano", userId: bod.id, isAdmin: false });
  assert.equal(small.applied, true);
  assert.equal(await stock(p.id), 98);
  // Bodega, 10 × $10.000 = $100.000: waits.
  const big = await requestAdjustment({ productId: p.id, locationId: loc.id, qty: -10, reason: "perdida", note: "No aparece", userId: bod.id, isAdmin: false });
  assert.equal(big.applied, false);
  assert.equal(await stock(p.id), 98, "nothing moves while it waits");
  assert.ok((await pendingAdjustments()) >= 1);
  // An administrator adjusts any amount directly.
  assert.equal((await requestAdjustment({ productId: p.id, locationId: loc.id, qty: 5, reason: "sobrante", userId: admin.id, isAdmin: true })).applied, true);
  assert.equal(await stock(p.id), 103);
  if (big.applied) throw new Error();
  await approveAdjustment(big.requestId, admin.id);
  assert.equal(await stock(p.id), 93);
  await assert.rejects(approveAdjustment(big.requestId, admin.id), /ya fue decidida/);
  const [m] = await db.select().from(stockMovements).where(eq(stockMovements.productId, p.id)).orderBy(stockMovements.id).then((r) => r.slice(-1));
  assert.equal(m.reason, "perdida");
  assert.equal(m.userId, bod.id, "recorded as who asked");
  assert.match(m.note ?? "", /No aparece · Aprobado por Admin CTL/);
  const r2 = await requestAdjustment({ productId: p.id, locationId: loc.id, qty: -20, reason: "dano", userId: bod.id, isAdmin: false });
  if (r2.applied) throw new Error("should wait");
  await rejectAdjustment(r2.requestId, admin.id, "Recontar primero");
  assert.equal(await stock(p.id), 93);
  assert.equal((await listAdjustmentRequests("rejected")).find((r) => r.id === r2.requestId)?.reviewNote, "Recontar primero");
  await setSetting("adjust_approval_pesos", 0, admin.id); // 0 = never wait
  assert.equal((await requestAdjustment({ productId: p.id, locationId: loc.id, qty: -1, reason: "muestra", userId: bod.id, isAdmin: false })).applied, true);
  assert.equal(await stock(p.id), 92);
  console.log("adjustment approvals OK");

  /* ── Undoing movements ── */
  // Purchase typed as 100 instead of 10, at a different cost: undone, stock and average cost go back.
  const before = await cost(p.id);
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 2_000_000, userId: admin.id });
  assert.notEqual(await cost(p.id), before);
  const [wrong] = await db.select().from(stockMovements).where(eq(stockMovements.productId, p.id)).orderBy(stockMovements.id).then((r) => r.slice(-1));
  await reverseMovement(wrong.id, admin.id, "Era 10, no 100");
  assert.equal(await stock(p.id), 92);
  assert.ok(Math.abs((await cost(p.id)) - before) <= 1, "average cost restored");
  await assert.rejects(reverseMovement(wrong.id, admin.id, "otra vez"), /ya fue anulado/);
  const [rev] = await db.select().from(stockMovements).where(eq(stockMovements.reversesId, wrong.id));
  assert.equal(rev.type, "purchase");
  assert.equal(rev.qtyChange, -100);
  await assert.rejects(reverseMovement(rev.id, admin.id, "anular la anulación"), /ya es una anulación/);
  await assert.rejects(reverseMovement(wrong.id, admin.id, ""), /por qué/);

  // Transfer: both rows undone.
  await transferStock({ productId: q.id, fromLocationId: loc.id, toLocationId: loc2.id, quantity: 8, userId: admin.id });
  assert.equal(await stock(q.id, loc2.id), 8);
  const [tin] = await db.select().from(stockMovements).where(eq(stockMovements.locationId, loc2.id));
  assert.equal(await reverseMovement(tin.id, admin.id, "Bodega equivocada"), 2);
  assert.equal(await stock(q.id, loc2.id), 0);
  assert.equal(await stock(q.id), 50);

  // Can't undo stock that already left: received 5, sold 3, undoing the 5 would go negative.
  const [r] = await db.insert(products).values({ sku: "CTL-R" + tag, name: "Cojín CTL", unit: "und", costCents: 100_000, priceCents: 200_000 }).returning();
  await recordMovement({ productId: r.id, locationId: loc.id, type: "purchase", quantity: 5 });
  const [rin] = await db.select().from(stockMovements).where(eq(stockMovements.productId, r.id));
  const [c] = await db.insert(customers).values({ name: "Cliente CTL " + tag }).returning();
  const oid = await createOrder({ customerId: c.id, locationId: loc.id, userId: admin.id, allowPrices: true, lines: [{ productId: r.id, qty: 3, unitPriceCents: 200_000 }] });
  await dispatchOrder({ orderId: oid, userId: admin.id });
  await assert.rejects(reverseMovement(rin.id, admin.id, "prueba"), /Stock insuficiente/);
  const [sale] = await db.select().from(stockMovements).where(eq(stockMovements.type, "sale")).orderBy(stockMovements.id).then((x) => x.slice(-1));
  await assert.rejects(reverseMovement(sale.id, admin.id, "prueba"), /pedido/);
  console.log("reversals OK");

  /* ── Shrinkage report (reversed movements left out) ── */
  const t = todayISO();
  const rep = await shrinkage(t, t);
  const dano = rep.byReason.find((x) => x.reason === "dano")!;
  assert.ok(dano.outUnits >= 2);
  assert.ok(rep.byUser.some((x) => x.user === "Bodega CTL"));
  console.log("shrinkage OK");

  /* ── Availability ── */
  const oid2 = await createOrder({ customerId: c.id, locationId: loc.id, userId: admin.id, allowPrices: true, lines: [{ productId: q.id, qty: 7, unitPriceCents: 400_000 }] });
  const ship = await createShipment({ container: "CTLU " + tag, locationId: loc.id, userId: admin.id });
  await db.insert(shipmentLines).values({ shipmentId: ship, productId: q.id, qtyExpected: 300 });
  const av = await availability();
  assert.deepEqual(av({ id: q.id, qty: 50 }), { reserved: 7, available: 43, transit: 300, transitShip: 300, transitPo: 0 });
  assert.ok(oid2 > 0);
  console.log("availability OK");

  /* ── Cycle counts and accuracy ── */
  const cA = await startCount({ locationId: loc.id, userId: bod.id, category: cat });
  const cB = await startCount({ locationId: loc.id, userId: bod.id, category: cat + " B" }); // another category: allowed at once
  await assert.rejects(startCount({ locationId: loc.id, userId: bod.id, category: cat }), /Ya hay un conteo abierto/);
  await assert.rejects(startCount({ locationId: loc.id, userId: bod.id }), /Ya hay un conteo abierto/, "whole warehouse waits for category counts");
  // p has 92 in the system; counted 80 (−13%) — above the 10% recount limit.
  await saveCountLines(cA, bod.id, [{ productId: p.id, counted: 80 }]);
  await submitCount(cA, bod.id);
  await setSetting("recount_pct", 10, admin.id);
  await assert.rejects(approveCount(cA, admin.id, { recountPct: 10 }), /diferencia grande/);
  const res = await approveCount(cA, admin.id, { recountPct: 10, recounted: true });
  assert.equal(res.adjusted, 1);
  assert.equal(await stock(p.id), 80);
  assert.equal((await db.select().from(counts).where(eq(counts.id, cA)))[0].accuracy, 0);
  await saveCountLines(cB, bod.id, [{ productId: q.id, counted: 50 }]);
  await submitCount(cB, bod.id);
  await approveCount(cB, admin.id, { recountPct: 10 });
  assert.equal((await db.select().from(counts).where(eq(counts.id, cB)))[0].accuracy, 100);
  const [cm] = await db.select().from(stockMovements).where(eq(stockMovements.reference, `Conteo CON-${String(cA).padStart(4, "0")}`));
  assert.equal(cm.reason, "conteo");
  assert.equal(cm.source, "count");
  await assert.rejects(reverseMovement(cm.id, admin.id, "prueba"), /conteo/);

  assert.equal(needsRecount({ diff: -12, system: 92 }, 10), true);
  assert.equal(needsRecount({ diff: -9, system: 92 }, 10), false);
  assert.equal(needsRecount({ diff: 2, system: 0 }, 10), true);
  assert.equal(accuracyOf([{ diff: 0 }, { diff: 1 }, { diff: 0 }, { diff: 0 }]), 75);

  const sched = await cycleSchedule(loc.id);
  const row = sched.find((x) => x.category === cat)!;
  assert.equal(row.last, t, "just counted");
  assert.equal(row.state, "ok");
  console.log("cycle counts OK");

  /* ── Warehouse health ── */
  const h = await warehouseHealth();
  assert.ok(h.accuracy != null && h.accuracy >= 0 && h.accuracy <= 100);
  assert.ok(h.lossUnits >= 2);
  assert.ok(h.stockValue > 0);
  console.log("health OK");

  await db.delete(appSettings);
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { customers, locations, orders, products, users } from "../src/db/schema";
import { InventoryError, listStock, recordMovement } from "../src/lib/inventory";
import {
  aging, cancelOrder, createOrder, customerSummaries, dispatchOrder, getOrder, openReceivables,
  registerPayment, reservedByProduct, salesOverview, voidDispatch, voidPayment,
} from "../src/lib/sales";
import { hashPassword } from "../src/lib/password";

async function main() {
  const tag = Date.now().toString();
  const [loc] = await db.insert(locations).values({ name: "S" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Vend", username: "v" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const [c] = await db.insert(customers).values({ name: "Confecciones " + tag, creditDays: 30 }).returning();
  const [cash] = await db.insert(customers).values({ name: "Contado " + tag, creditDays: 0 }).returning();
  const [tela] = await db.insert(products).values({ sku: "ST" + tag, name: "Tela", unit: "m", costCents: 500000, priceCents: 900000 }).returning();
  const [cob] = await db.insert(products).values({ sku: "SC" + tag, name: "Cobija", unit: "und", costCents: 2000000, priceCents: 3500000 }).returning();
  await recordMovement({ productId: tela.id, locationId: loc.id, type: "purchase", quantity: 500 });
  await recordMovement({ productId: cob.id, locationId: loc.id, type: "purchase", quantity: 20 });
  const stock = async (id: number) => (await listStock(loc.id)).find((p) => p.id === id)!.qty;
  const base = { customerId: c.id, locationId: loc.id, userId: u.id };

  // validation
  await assert.rejects(createOrder({ ...base, lines: [], allowPrices: true }), InventoryError);
  await assert.rejects(createOrder({ ...base, lines: [{ productId: cob.id, qty: 1.5 }], allowPrices: true }), /entero/);

  // non-admins can't set prices: list price is used
  const o0 = await createOrder({ ...base, lines: [{ productId: tela.id, qty: 10, unitPriceCents: 1 }], allowPrices: false });
  assert.equal((await getOrder(o0))!.lines[0].unitPriceCents, 900000);
  await cancelOrder(o0, u.id, "prueba");
  assert.equal((await getOrder(o0))!.status, "cancelled");

  // order reserves, dispatch moves stock and creates receivable
  const o1 = await createOrder({ ...base, lines: [{ productId: tela.id, qty: 120.5, unitPriceCents: 850000 }, { productId: cob.id, qty: 4 }], allowPrices: true });
  const d1 = (await getOrder(o1))!;
  assert.equal(d1.totalCents, Math.round(120.5 * 850000) + 4 * 3500000);
  assert.equal((await reservedByProduct(loc.id)).get(tela.id), 120.5);
  assert.equal(await stock(tela.id), 500, "confirmed order does not move stock");
  const { n: rem1 } = await dispatchOrder({ orderId: o1, userId: u.id, vehicle: "TKL-123", driver: "Pedro" });
  assert.ok(rem1 > 0);
  assert.equal(await stock(tela.id), 379.5); assert.equal(await stock(cob.id), 16);
  assert.equal((await reservedByProduct(loc.id)).get(tela.id), undefined);
  await assert.rejects(dispatchOrder({ orderId: o1, userId: u.id }), /despachado/, "cannot dispatch twice");
  const r1 = (await openReceivables(c.id))[0];
  assert.equal(r1.balance, d1.totalCents); assert.equal(r1.days_overdue, 0);

  // dispatch fails atomically when stock is short
  const o2 = await createOrder({ ...base, lines: [{ productId: tela.id, qty: 10 }, { productId: cob.id, qty: 50 }], allowPrices: true });
  await assert.rejects(dispatchOrder({ orderId: o2, userId: u.id }), /Stock insuficiente/);
  assert.equal(await stock(tela.id), 379.5, "nothing left the warehouse");
  assert.equal((await getOrder(o2))!.status, "confirmed");
  await cancelOrder(o2, u.id);

  // concurrent dispatch of the same order: only one wins
  const o3 = await createOrder({ ...base, lines: [{ productId: cob.id, qty: 2 }], allowPrices: true });
  const both = await Promise.allSettled([dispatchOrder({ orderId: o3, userId: u.id }), dispatchOrder({ orderId: o3, userId: u.id })]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await stock(cob.id), 14);

  // payments: partial to a chosen remisión, rest FIFO, overpayment becomes credit
  const total1 = d1.totalCents, total3 = 2 * 3500000;
  await registerPayment({ customerId: c.id, amountCents: 5_000_000, receivedOn: "2026-12-01", method: "transferencia", orderId: o3, userId: u.id });
  assert.equal((await getOrder(o3))!.balanceCents, total3 - 5_000_000, "payment went to the chosen remisión");
  const p2 = await registerPayment({ customerId: c.id, amountCents: total1 + 3_000_000, receivedOn: "2026-12-02", method: "efectivo", userId: u.id });
  assert.equal((await getOrder(o1))!.balanceCents, 0);
  assert.equal((await getOrder(o3))!.balanceCents, 0);
  let sum = (await customerSummaries()).get(c.id)!;
  assert.equal(sum.open, 0); assert.equal(sum.credit, 3_000_000 - (total3 - 5_000_000));

  // credit is applied to the next dispatch automatically
  const o4 = await createOrder({ ...base, lines: [{ productId: cob.id, qty: 1 }], allowPrices: true });
  await dispatchOrder({ orderId: o4, userId: u.id });
  sum = (await customerSummaries()).get(c.id)!;
  assert.equal((await getOrder(o4))!.balanceCents, 3_500_000 - (3_000_000 - (total3 - 5_000_000)));
  assert.equal(sum.credit, 0);

  // voiding a payment re-opens what it paid
  await voidPayment(p2, u.id);
  assert.equal((await getOrder(o1))!.balanceCents, total1, "voided payment re-opens the remisión");
  await assert.rejects(voidPayment(p2, u.id), /anulado/);

  // voiding a dispatch returns goods and moves its payments back to credit
  const before = await stock(cob.id);
  await voidDispatch(o3, u.id, "Devuelto completo");
  assert.equal(await stock(cob.id), before + 2);
  assert.equal((await getOrder(o3))!.status, "cancelled");
  // the 5.000.000 that paid o3 is now applied to the oldest open remisión (o1)
  assert.equal((await getOrder(o1))!.balanceCents, total1 - 5_000_000);

  // cash customer: due today, overdue logic and aging
  const o5 = await createOrder({ customerId: cash.id, locationId: loc.id, userId: u.id, lines: [{ productId: tela.id, qty: 1 }], allowPrices: true });
  await dispatchOrder({ orderId: o5, userId: u.id });
  await db.update(orders).set({ dueDate: "2026-10-01" }).where(eq(orders.id, o5));
  const r5 = (await openReceivables(cash.id))[0];
  assert.ok(r5.days_overdue > 30);
  const buckets = aging(await openReceivables(cash.id));
  assert.equal(buckets.find((b) => b.count === 1)!.key === "current", false);
  assert.ok((await customerSummaries()).get(cash.id)!.overdue > 0);
  const ov = await salesOverview();
  assert.ok(ov.overdue > 0 && ov.open > 0);
  await assert.rejects(registerPayment({ customerId: c.id, amountCents: 1, receivedOn: "2026-12-01", method: "efectivo", orderId: o5, userId: u.id }), /no es de este cliente/);
  await assert.rejects(registerPayment({ customerId: c.id, amountCents: 0, receivedOn: "2026-12-01", method: "efectivo", userId: u.id }), InventoryError);

  console.log("OK: sales tests passed");
  await sql.end();
}
main().catch((e) => { console.error(e); process.exit(1); });

// Business rules hardened in the logic review. Run with `npm test` against a throwaway database.
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { bankLines, customers, locations, moneyAccounts, orders, payments, products, stockMovements, users } from "../src/db/schema";
import { InventoryError, getProduct, recordMovement } from "../src/lib/inventory";
import { createOrder, dispatchOrder, registerPayment, voidDispatch, voidPayment } from "../src/lib/sales";
import { importStatement, listBankLines, matchLine, registerFromLine } from "../src/lib/reconcile";
import { hashPassword } from "../src/lib/password";
import { todayISO } from "../src/lib/format";

async function main() {
  const tag = Date.now().toString();
  const [loc] = await db.insert(locations).values({ name: "L" + tag }).returning();
  const [off] = await db.insert(locations).values({ name: "Off" + tag, active: false }).returning();
  const [u] = await db.insert(users).values({ name: "Log", username: "l" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const [p] = await db.insert(products).values({ sku: "LP" + tag, name: "Tela L", unit: "m", costCents: 100000, priceCents: 200000 }).returning();
  const cost = async () => (await getProduct(p.id))!.costCents;

  // Weighted average cost: 100 m at 1.000 + 100 m at 2.000 -> 1.500
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 100000 });
  assert.equal(await cost(), 100000);
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 200000 });
  assert.equal(await cost(), 150000, "weighted average");
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 10 }); // no cost given (bodega): average unchanged
  assert.equal(await cost(), 150000);

  // Stock loaded without a cost: the first real cost is taken as is, not averaged with zero
  const [nc] = await db.insert(products).values({ sku: "NC" + tag, name: "Sin costo", unit: "rollo" }).returning();
  await recordMovement({ productId: nc.id, locationId: loc.id, type: "purchase", quantity: 50 });
  await recordMovement({ productId: nc.id, locationId: loc.id, type: "purchase", quantity: 10, unitCostCents: 30000000 });
  assert.equal((await getProduct(nc.id))!.costCents, 30000000, "unknown cost takes the first real cost");
  await recordMovement({ productId: nc.id, locationId: loc.id, type: "purchase", quantity: 60, unitCostCents: 20000000 });
  assert.equal((await getProduct(nc.id))!.costCents, 25000000, "then averages normally");

  // Inactive warehouse: nothing comes in
  await assert.rejects(recordMovement({ productId: p.id, locationId: off.id, type: "purchase", quantity: 1 }), /inactiva/);

  // Remisión numbers: a dispatch that fails for lack of stock doesn't use a number
  const [c] = await db.insert(customers).values({ name: "Cli " + tag, creditDays: 30, creditLimitCents: 50_000_000 }).returning();
  const base = { customerId: c.id, locationId: loc.id, userId: u.id };
  const big = await createOrder({ ...base, lines: [{ productId: p.id, qty: 300 }], allowPrices: true, overrideCredit: true });
  const ok1 = await createOrder({ ...base, lines: [{ productId: p.id, qty: 10 }], allowPrices: true, overrideCredit: true });
  const ok2 = await createOrder({ ...base, lines: [{ productId: p.id, qty: 10 }], allowPrices: true, overrideCredit: true });
  const { n: n1 } = await dispatchOrder({ orderId: ok1, userId: u.id });
  await assert.rejects(dispatchOrder({ orderId: big, userId: u.id }), /Stock insuficiente/);
  const { n: n2 } = await dispatchOrder({ orderId: ok2, userId: u.id });
  assert.equal(n2, n1 + 1, "no gap in remisión numbers");
  const outs = await db.select().from(stockMovements).where(and(eq(stockMovements.productId, p.id), eq(stockMovements.type, "sale")));
  assert.ok(outs.every((m) => m.reference?.startsWith("REM-")), "sale movements carry the remisión");

  // Voided dispatch: goods come back at the cost they left with, so the average is not distorted
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 10, unitCostCents: 400000 });
  const before = await cost();
  await voidDispatch(ok1, u.id, "Prueba");
  const [ret] = await db.select().from(stockMovements).where(and(eq(stockMovements.productId, p.id), eq(stockMovements.type, "return")));
  assert.equal(ret.unitCostCents, 150000, "return at original sale cost");
  assert.notEqual(await cost(), before);

  // Credit limit: 500.000 COP. Two open orders (big 300 m and ok2 dispatched 10 m) already exceed it.
  await assert.rejects(createOrder({ ...base, lines: [{ productId: p.id, qty: 1 }], allowPrices: false }), /cupo de crédito/);
  await assert.rejects(createOrder({ ...base, lines: [{ productId: p.id, qty: 1 }], allowPrices: true }), /Autorizar sobrecupo/);
  await createOrder({ ...base, lines: [{ productId: p.id, qty: 1 }], allowPrices: false, overrideCredit: true }).then(
    () => assert.fail("bodega cannot override"), (e) => assert.ok(e instanceof InventoryError));
  const [cash] = await db.insert(customers).values({ name: "Contado " + tag, creditDays: 0, creditLimitCents: 1 }).returning();
  await createOrder({ customerId: cash.id, locationId: loc.id, userId: u.id, lines: [{ productId: p.id, qty: 1 }], allowPrices: false }); // cash customers: no limit check

  // Payments: no future dates; voiding a reconciled payment frees its bank line
  const tomorrow = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  await assert.rejects(registerPayment({ customerId: c.id, amountCents: 100, receivedOn: tomorrow, method: "efectivo", userId: u.id }), /futura/);
  const [acc] = await db.insert(moneyAccounts).values({ name: "Banco L" + tag, kind: "banco" }).returning();
  const pay = await registerPayment({ customerId: c.id, amountCents: 33_000_00, receivedOn: todayISO(), method: "transferencia", userId: u.id });
  await importStatement(acc.id, [{ postedOn: todayISO(), description: "L" + tag, reference: "", amountCents: 33_000_00 }], u.id);
  const [line] = await listBankLines({ status: "pending", accountId: acc.id });
  await matchLine(line.id, pay);
  await voidPayment(pay, u.id);
  const [after] = await db.select().from(bankLines).where(eq(bankLines.id, line.id));
  assert.deepEqual([after.status, after.paymentId], ["pending", null], "bank line back to pending");

  // Registering from a bank line is all-or-nothing
  const n = async () => (await db.select().from(payments).where(eq(payments.customerId, c.id))).length;
  const count = await n();
  await assert.rejects(registerFromLine(line.id, 999999999, u.id), InventoryError);
  assert.equal(await n(), count, "no orphan payment");
  assert.equal((await listBankLines({ status: "pending", accountId: acc.id })).length, 1);
  await registerFromLine(line.id, c.id, u.id);
  assert.equal((await listBankLines({ status: "matched", accountId: acc.id })).length, 1);

  console.log("logic review: ok");
  void orders;
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

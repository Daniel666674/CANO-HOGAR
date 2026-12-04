// Physical counts with approval, sales reports, PDF documents and WhatsApp links.
import assert from "node:assert/strict";
import { eq, sql as q } from "drizzle-orm";
import { db, sql } from "../src/db";
import { customers, locations, products, users } from "../src/db/schema";
import { listStock, recordMovement, InventoryError } from "../src/lib/inventory";
import { approveCount, cancelCount, countPlan, reopenCount, saveCountLines, startCount, submitCount } from "../src/lib/counts";
import { createOrder, dispatchOrder, registerPayment, voidDispatch } from "../src/lib/sales";
import { customerMonthly, lastMonths, monthlyTrend, productMargins } from "../src/lib/reports";
import { orderPdf, statementPdf } from "../src/lib/documents";
import { waPhone, waLink } from "../src/lib/whatsapp";
import { makeDocToken, readDocToken } from "../src/lib/auth";
import { hashPassword } from "../src/lib/password";
import { todayISO } from "../src/lib/format";

async function main() {
  process.env.SESSION_SECRET ??= "test-secret-local-0123456789";
  const tag = Date.now().toString();
  const [loc] = await db.insert(locations).values({ name: "CT" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Jesús", username: "ct" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const [toalla] = await db.insert(products).values({ sku: "CT-T" + tag, name: "Toallón blanco", unit: "und", costCents: 1000000, priceCents: 1800000 }).returning();
  const [tela] = await db.insert(products).values({ sku: "CT-M" + tag, name: "Tela embosada ñandú", unit: "m", costCents: 300000, priceCents: 600000 }).returning();
  const [colcha] = await db.insert(products).values({ sku: "CT-C" + tag, name: "Colcha doble", unit: "und", costCents: 5000000, priceCents: 9000000 }).returning();
  await recordMovement({ productId: toalla.id, locationId: loc.id, type: "purchase", quantity: 351 });
  await recordMovement({ productId: tela.id, locationId: loc.id, type: "purchase", quantity: 100 });
  await recordMovement({ productId: colcha.id, locationId: loc.id, type: "purchase", quantity: 10 });
  const stock = async (id: number) => (await listStock(loc.id)).find((p) => p.id === id)!.qty;

  /* ── Counts ── */
  const c1 = await startCount({ locationId: loc.id, userId: u.id, note: "Mensual" });
  await assert.rejects(startCount({ locationId: loc.id, userId: u.id }), /Ya hay un conteo abierto/, "one active count per warehouse");
  await assert.rejects(submitCount(c1, u.id), /ningún producto/);
  await assert.rejects(saveCountLines(c1, u.id, [{ productId: toalla.id, counted: 3.5 }]), /entero/);
  await assert.rejects(saveCountLines(c1, u.id, [{ productId: toalla.id, counted: -1 }]), /inválida/);
  await saveCountLines(c1, u.id, [{ productId: toalla.id, counted: 347 }, { productId: tela.id, counted: 99.5 }, { productId: colcha.id, counted: 10 }]);
  await saveCountLines(c1, u.id, [{ productId: colcha.id, counted: null }]); // cleared = not counted
  assert.equal((await countPlan(c1, loc.id)).length, 2);

  // A sale after counting must not be undone by the approval.
  await recordMovement({ productId: toalla.id, locationId: loc.id, type: "sale", quantity: 6 });
  assert.equal(await stock(toalla.id), 345);
  await submitCount(c1, u.id);
  await assert.rejects(saveCountLines(c1, u.id, [{ productId: toalla.id, counted: 1 }]), /ya fue enviado/);
  const plan = await countPlan(c1, loc.id);
  const pt = plan.find((r) => r.productId === toalla.id)!;
  assert.equal(pt.system, 351, "system quantity at the moment of counting");
  assert.equal(pt.diff, -4);
  assert.equal(pt.adjust, -4);

  // Sent back, corrected, sent again.
  await reopenCount(c1, "Recontar tela");
  await saveCountLines(c1, u.id, [{ productId: tela.id, counted: 100 }]);
  await submitCount(c1, u.id);
  const r1 = await approveCount(c1, u.id);
  assert.deepEqual(r1, { adjusted: 1, units: 4 });
  assert.equal(await stock(toalla.id), 341, "351 − 4 missing − 6 sold");
  assert.equal(await stock(tela.id), 100, "matching count: no adjustment");
  assert.equal(await stock(colcha.id), 10, "uncounted product untouched");
  await assert.rejects(approveCount(c1, u.id), /ya fue aprobado/);

  // Two counts of the same shelf never adjust twice.
  const c2 = await startCount({ locationId: loc.id, userId: u.id });
  await saveCountLines(c2, u.id, [{ productId: colcha.id, counted: 8 }]);
  await submitCount(c2, u.id);
  const [loc2] = await db.insert(locations).values({ name: "CT2" + tag }).returning();
  assert.ok(loc2);
  // Simulate a second count of the same product (same moment) being approved after the first.
  await db.execute(q`insert into counts (location_id, status, created_by) values (${loc.id}, 'submitted', ${u.id})`);
  const [{ id: c3 }] = await db.execute<{ id: number }>(q`select max(id)::int as id from counts`);
  await db.execute(q`insert into count_lines (count_id, product_id, counted, counted_by) values (${c3}, ${colcha.id}, 8, ${u.id})`);
  await approveCount(c2, u.id);
  assert.equal(await stock(colcha.id), 8);
  await approveCount(c3, u.id);
  assert.equal(await stock(colcha.id), 8, "second count of the same reality changes nothing");

  // Clamp: counted then everything else sold → never below zero.
  const c4 = await startCount({ locationId: loc.id, userId: u.id });
  await saveCountLines(c4, u.id, [{ productId: colcha.id, counted: 2 }]);
  await recordMovement({ productId: colcha.id, locationId: loc.id, type: "sale", quantity: 5 });
  await submitCount(c4, u.id);
  await approveCount(c4, u.id);
  assert.equal(await stock(colcha.id), 0);

  // Discard.
  const c5 = await startCount({ locationId: loc.id, userId: u.id });
  await cancelCount(c5, u.id, "Prueba");
  await assert.rejects(submitCount(c5, u.id), InventoryError);
  await assert.rejects(cancelCount(c5, u.id, null), /cerrado/);
  console.log("counts OK");

  /* ── Reports ── */
  const [cli] = await db.insert(customers).values({ name: "Almacén Ñapa " + tag, creditDays: 30, phone: "300 123 4567", contact: "María López" }).returning();
  await recordMovement({ productId: toalla.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 1000000 });
  const o1 = await createOrder({ customerId: cli.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: toalla.id, qty: 10, unitPriceCents: 2000000 }] });
  await dispatchOrder({ orderId: o1, userId: u.id });
  const o2 = await createOrder({ customerId: cli.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: toalla.id, qty: 50, unitPriceCents: 2000000 }] });
  await dispatchOrder({ orderId: o2, userId: u.id });
  await voidDispatch(o2, u.id, "Error de digitación");
  const today = todayISO();
  const pm = (await productMargins(today, today)).find((r) => r.id === toalla.id)!;
  // Sales today: 6 (counter) + 10 (order); the voided 50 don't count.
  assert.equal(pm.units, 16);
  assert.equal(pm.revenue, 6 * 1800000 + 10 * 2000000);
  assert.equal(pm.cost, 16 * 1000000);
  const months = lastMonths(6);
  assert.equal(months.length, 6); assert.equal(months[5], today.slice(0, 7));
  assert.equal(lastMonths(3, new Date("2026-01-15T12:00:00Z")).join(), "2025-11,2025-12,2026-01", "months cross the year");
  const cm = await customerMonthly(months);
  const mine = cm.find((r) => r.id === cli.id)!;
  assert.equal(mine.total, 10 * 2000000);
  assert.equal(mine.margin, 10 * 1000000);
  assert.equal(mine.orders, 1);
  assert.ok(cm.some((r) => r.id === null), "counter sales without an order have their own row");
  const tr = await monthlyTrend(months);
  assert.ok(tr[5].revenue >= pm.revenue);
  console.log("reports OK");

  /* ── Documents and WhatsApp ── */
  await registerPayment({ customerId: cli.id, amountCents: 500000, method: "transferencia", receivedOn: today, userId: u.id });
  const rem = await orderPdf(o1, "rem", true);
  assert.ok(rem && Buffer.from(rem.bytes.slice(0, 5)).toString() === "%PDF-");
  assert.match(rem.name, /^REM-\d{5}\.pdf$/);
  const o3 = await createOrder({ customerId: cli.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: tela.id, qty: 12.5 }] });
  assert.equal(await orderPdf(o3, "rem", true), null, "no remisión before dispatch");
  const ped = await orderPdf(o3, "ped", false);
  assert.ok(ped && ped.bytes.length > 500);
  await db.update(customers).set({ notes: "Cliente con emoji 😀 y “comillas” ✓" }).where(eq(customers.id, cli.id));
  const st = await statementPdf(cli.id);
  assert.ok(st && Buffer.from(st.bytes.slice(0, 5)).toString() === "%PDF-");
  assert.equal(await statementPdf(999999999), null);

  assert.equal(waPhone("300 123 4567"), "573001234567");
  assert.equal(waPhone("+57 310-555-0000"), "573105550000");
  assert.equal(waPhone("6044445566"), null, "landline: let WhatsApp ask");
  assert.equal(waPhone(null), null);
  assert.equal(waPhone("+1 (305) 555 0101"), "13055550101");
  assert.match(waLink(null, "Hola ñ"), /^https:\/\/wa\.me\/\?text=Hola%20%C3%B1$/);

  const t = await makeDocToken({ t: "est", id: cli.id, p: 1 });
  assert.deepEqual(await readDocToken(t).then((d) => d && { t: d.t, id: d.id, p: d.p }), { t: "est", id: cli.id, p: 1 });
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ k: "d", t: "est", id: cli.id + 1, p: 1, exp: Date.now() + 1e9 })).toString("base64url");
  assert.equal(await readDocToken(`${forged}.${sig}`), null, "changing the id breaks the signature");
  assert.equal(await readDocToken(body), null);
  console.log("documents OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

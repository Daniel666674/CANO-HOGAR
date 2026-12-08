// Quotes, commissions and salesperson follow-up: quoting at the customer's price, the public link,
// accepting and converting with the quoted prices, losing with a reason, expiry, commission per salesperson
// (on what was collected), follow-ups due and customers who stopped buying.
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { customerActivities, customers, locations, orderLines, orders, products, quotes, stockMovements, users } from "../src/db/schema";
import { saveList } from "../src/lib/price-lists";
import { dispatchOrder, registerPayment } from "../src/lib/sales";
import { canAccess, makeQuoteToken, readQuoteToken, readStoreToken } from "../src/lib/auth";
import { acceptQuote, convertQuote, copyQuote, createQuote, getQuote, listQuotes, loseQuote, markViewed, quoteStats, quoteView } from "../src/lib/quotes";
import { commissionDetail, commissionReport, monthRange, shiftMonth } from "../src/lib/commissions";
import { completeFollowUp, followUps, followUpsDue, logActivity, portfolio } from "../src/lib/crm";
import { quotePdf } from "../src/lib/documents";
import { hashPassword } from "../src/lib/password";
import { InventoryError } from "../src/lib/errors";
import { todayISO } from "../src/lib/format";

process.env.APP_URL ??= "https://tienda.test";
const rejects = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: unknown) => e instanceof InventoryError && re.test(e.message)); };

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "QT" + tag }).returning();
  const [admin] = await db.insert(users).values({ name: "Admin QT", username: "qta" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [seller] = await db.insert(users).values({ name: "Vendedor QT", username: "qtv" + tag, role: "vendedor", passwordHash: hashPassword("x12345678"), commissionPct: 5 }).returning();
  const [other] = await db.insert(users).values({ name: "Otra QT", username: "qto" + tag, role: "vendedor", passwordHash: hashPassword("x12345678") }).returning();
  const [a] = await db.insert(products).values({ sku: "QT-A" + tag, name: "Sábana cotizada", unit: "und", costCents: 2_000_000, priceCents: 5_000_000 }).returning();
  const [b] = await db.insert(products).values({ sku: "QT-B" + tag, name: "Tela cotizada", unit: "m", costCents: 300_000, priceCents: 1_000_000 }).returning();
  await db.insert(stockMovements).values([
    { productId: a.id, locationId: loc.id, type: "purchase", qtyChange: 100, userId: admin.id },
    { productId: b.id, locationId: loc.id, type: "purchase", qtyChange: 100, userId: admin.id },
  ]);
  const listId = await saveList({ name: "Mayorista QT " + tag, adjustPct: -10 });
  const [c] = await db.insert(customers).values({ name: "Cliente cotización " + tag, creditDays: 30, priceListId: listId, sellerId: seller.id, contact: "Luz Dary" }).returning();

  /* ── Quotes ── */
  await rejects(createQuote({ customerId: c.id, lines: [], validDays: 15, userId: seller.id, allowPrices: false }), /al menos un producto/);
  await rejects(createQuote({ customerId: c.id, lines: [{ productId: a.id, qty: 1 }, { productId: a.id, qty: 2 }], validDays: 15, userId: seller.id, allowPrices: false }), /dos veces/);
  await rejects(createQuote({ customerId: c.id, lines: [{ productId: a.id, qty: 1.5 }], validDays: 15, userId: seller.id, allowPrices: false }), /número entero/);
  // A salesperson's price is ignored: the quote uses the customer's list.
  const q1 = await createQuote({ customerId: c.id, lines: [{ productId: a.id, qty: 10, unitPriceCents: 100 }, { productId: b.id, qty: 2.5 }], validDays: 15, userId: seller.id, allowPrices: false });
  let q = (await getQuote(q1))!;
  assert.deepEqual(q.lines.map((l) => l.unitPriceCents), [4_500_000, 900_000], "list −10%");
  assert.deepEqual(q.lines.map((l) => l.listPriceCents), [5_000_000, 1_000_000]);
  assert.equal(q.totalCents, 10 * 4_500_000 + 2.5 * 900_000);
  assert.equal(q.sellerId, seller.id);
  assert.equal(q.view, "abierta");
  const pdf = await quotePdf(q1);
  assert.ok(pdf && pdf.bytes.length > 1000 && pdf.name.startsWith("COT-"));

  // Public link: opens only this quote and isn't a store link.
  const tok = await makeQuoteToken(q1);
  assert.equal((await readQuoteToken(tok))?.id, q1);
  assert.equal(await readStoreToken(tok), null);
  assert.equal(await readQuoteToken(tok + "x"), null);
  await markViewed(q1); const v1 = (await getQuote(q1))!.viewedAt; await markViewed(q1);
  assert.ok(v1); assert.equal((await getQuote(q1))!.viewedAt?.getTime(), v1!.getTime(), "first view is kept");

  // The customer accepts once; prices change afterwards but the order keeps the quoted ones.
  assert.equal(await acceptQuote(q1), true);
  assert.equal(await acceptQuote(q1), false, "can't accept twice");
  await db.update(products).set({ priceCents: 9_000_000 }).where(eq(products.id, a.id));
  const oid = await convertQuote(q1, other, loc.id);
  const ol = await db.select().from(orderLines).where(eq(orderLines.orderId, oid));
  assert.deepEqual(ol.map((l) => l.unitPriceCents).sort(), [4_500_000, 900_000].sort(), "order keeps the quoted prices");
  const [o] = await db.select().from(orders).where(eq(orders.id, oid));
  assert.equal(o.quoteId, q1); assert.equal(o.sellerId, seller.id, "credited to the customer's salesperson, not who converted it");
  q = (await getQuote(q1))!;
  assert.equal(q.status, "ganada"); assert.equal(q.orderId, oid);
  await rejects(convertQuote(q1, admin, loc.id), /ya se convirtió/);
  await rejects(loseQuote(q1, admin.id, "Precio"), /ya fue cerrada/);

  // Lost, with a reason.
  const q2 = await createQuote({ customerId: c.id, lines: [{ productId: b.id, qty: 4 }], validDays: 10, userId: seller.id, allowPrices: false });
  await rejects(loseQuote(q2, seller.id, "  "), /por qué/);
  await loseQuote(q2, seller.id, "Precio: otro proveedor");
  assert.equal((await getQuote(q2))!.status, "perdida");
  assert.equal(await acceptQuote(q2), false);

  // Expired: only an administrator converts it; a copy gets today's prices.
  const q3 = await createQuote({ customerId: c.id, lines: [{ productId: a.id, qty: 1 }], validDays: 5, userId: seller.id, allowPrices: false });
  await db.update(quotes).set({ validUntil: "2020-01-01" }).where(eq(quotes.id, q3));
  assert.equal((await getQuote(q3))!.view, "vencida");
  assert.equal(quoteView({ status: "abierta", validUntil: "2020-01-01" }), "vencida");
  assert.equal(await acceptQuote(q3), false, "an expired quote can't be accepted");
  await rejects(convertQuote(q3, seller, loc.id), /vencida/);
  const q4 = await copyQuote(q3, seller, 15);
  assert.equal((await getQuote(q4))!.lines[0].unitPriceCents, 8_100_000, "the copy uses today's price (90.000 −10%)");
  // An administrator may set a price.
  const q5 = await createQuote({ customerId: c.id, lines: [{ productId: a.id, qty: 1, unitPriceCents: 7_000_000 }], validDays: 5, userId: admin.id, allowPrices: true });
  assert.equal((await getQuote(q5))!.lines[0].unitPriceCents, 7_000_000);

  const mine = await listQuotes({ sellerId: seller.id, view: "todas" });
  assert.ok(mine.length >= 4);
  assert.ok((await listQuotes({ sellerId: seller.id, view: "vencida" })).some((r) => r.id === q3));
  assert.ok(!(await listQuotes({ sellerId: seller.id, view: "activas" })).some((r) => r.id === q3));
  const st = await quoteStats(90, seller.id);
  assert.equal(st.won_n, 1); assert.equal(st.lost_n, 1); assert.equal(st.expired_n, 1);
  assert.ok(Math.abs(st.winRate! - 1 / 3) < 1e-9);
  console.log("quotes OK");

  /* ── Commissions ── */
  await dispatchOrder({ orderId: oid, userId: admin.id });
  await registerPayment({ customerId: c.id, amountCents: 20_000_000, receivedOn: todayISO(), method: "transferencia", userId: admin.id });
  const m = todayISO().slice(0, 7);
  const rep = await commissionReport(m);
  const row = rep.rows.find((r) => r.sellerId === seller.id)!;
  assert.equal(row.sold, o.totalCents); assert.equal(row.collected, 20_000_000);
  assert.equal(row.pct, 5); assert.equal(row.own, true);
  assert.equal(row.base, rep.onPaid ? 20_000_000 : o.totalCents);
  assert.equal(row.commission, Math.round(row.base * 0.05));
  assert.ok(rep.rows.some((r) => r.sellerId === other.id && r.commission === 0), "active salespeople appear even with nothing");
  assert.equal((await commissionReport(m, other.id)).rows.length, 1, "a salesperson sees only their own row");
  const det = await commissionDetail(m, seller.id, true);
  assert.equal(det.reduce((t, d) => t + d.amount, 0), 20_000_000);
  assert.deepEqual(monthRange("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  console.log("commissions OK");

  /* ── Follow-up ── */
  await rejects(logActivity({ customerId: c.id, userId: seller.id, kind: "llamada", note: " " }), /qué pasó/);
  await rejects(logActivity({ customerId: c.id, userId: seller.id, kind: "llamada", note: "Llamé", nextStep: "Volver a llamar" }), /fecha/);
  const before = await followUpsDue(seller.id);
  const act = await logActivity({ customerId: c.id, userId: seller.id, kind: "llamada", note: "Quiere precio por 50", nextStep: "Enviar cotización", dueOn: todayISO() });
  assert.equal(await followUpsDue(seller.id), before + 1);
  assert.ok((await followUps(seller.id)).some((t) => t.id === act));
  // A new contact with «cerrar lo pendiente» settles the previous next step.
  await logActivity({ customerId: c.id, userId: seller.id, kind: "visita", note: "Le llevé muestras", closeOpen: true });
  assert.equal(await followUpsDue(seller.id), before);
  const act2 = await logActivity({ customerId: c.id, userId: seller.id, kind: "whatsapp", note: "Escribió", nextStep: "Confirmar", dueOn: "2020-01-02" });
  assert.equal((await followUps(seller.id))[0].id, act2, "overdue first");
  await completeFollowUp(act2);
  const [done] = await db.select().from(customerActivities).where(eq(customerActivities.id, act2));
  assert.ok(done.doneAt);

  // Stopped buying: a customer who bought every ~10 days and hasn't in 40.
  const [d] = await db.insert(customers).values({ name: "Cliente dormido " + tag, creditDays: 30, sellerId: seller.id }).returning();
  for (const ago of [70, 60, 50, 40]) {
    await db.insert(orders).values({ customerId: d.id, locationId: loc.id, status: "dispatched", totalCents: 1_000_000, sellerId: seller.id, dispatchedAt: new Date(Date.now() - ago * 864e5), dueDate: todayISO() });
  }
  const pf = await portfolio(seller.id);
  const pd = pf.find((r) => r.id === d.id)!;
  assert.equal(pd.orders, 4); assert.equal(pd.avgGap, 10); assert.equal(pd.daysSince, 40);
  assert.equal(pd.threshold, 20); assert.equal(pd.dormant, true);
  const pc = pf.find((r) => r.id === c.id)!;
  assert.equal(pc.dormant, false); assert.equal(pc.orders, 1);
  assert.ok(!pf.some((r) => r.sellerId !== seller.id), "only this salesperson's customers");
  console.log("follow-up OK");

  /* ── Access ── */
  for (const p of ["/quotes", "/quotes/new", "/crm", "/commissions"]) {
    assert.equal(canAccess("vendedor", p), true, p);
    assert.equal(canAccess("bodega", p), false, p);
  }
  console.log("access OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

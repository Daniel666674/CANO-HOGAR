// Imports (containers) and bank reconciliation against a real database. Run with `npm test`.
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { bankLines, customers, locations, moneyAccounts, products, shipmentDocs, users } from "../src/db/schema";
import { InventoryError, getProduct, listStock } from "../src/lib/inventory";
import { addCost } from "../src/lib/import-finance";
import { addLine, cancelShipment, createShipment, docClock, getShipment, landedCosts, markArrived, receiveShipment, setDoc } from "../src/lib/imports";
import { candidates, importStatement, listBankLines, matchLine, parseDate, parseStatement, registerFromLine, setLineStatus } from "../src/lib/reconcile";
import { openReceivables, registerPayment } from "../src/lib/sales";
import { hashPassword } from "../src/lib/password";

async function main() {
  // ── pure helpers
  const clock = (arrivedOn: string | null, missing: number, today: string) => docClock({ status: "port", arrivedOn, docDays: 15 }, missing, today);
  assert.equal(clock(null, 3, "2026-12-01").state, "waiting");
  assert.equal(clock("2026-12-01", 0, "2026-12-30").state, "done");
  assert.deepEqual([clock("2026-12-01", 1, "2026-12-04").state, clock("2026-12-01", 1, "2026-12-04").left], ["ok", 12]);
  assert.equal(clock("2026-12-01", 1, "2026-12-13").state, "soon");
  assert.equal(clock("2026-12-01", 1, "2026-12-16").label, "Vence hoy");
  assert.equal(clock("2026-12-01", 1, "2026-12-18").state, "late");
  assert.equal(clock("2026-12-01", 1, "2026-12-18").day, 15);

  const lc = landedCosts([{ id: 1, qty: 100, unitCostCents: 1000 }, { id: 2, qty: 10, unitCostCents: 10000 }], 20000);
  assert.deepEqual([lc.get(1), lc.get(2)], [1100, 11000]); // equal value -> equal share of the 200 COP extra
  const byQty = landedCosts([{ id: 1, qty: 30, unitCostCents: 0 }, { id: 2, qty: 10, unitCostCents: 0 }], 4000);
  assert.deepEqual([byQty.get(1), byQty.get(2)], [100, 100]);

  assert.equal(parseDate("05/12/2026"), "2026-12-05");
  assert.equal(parseDate("2026-12-05"), "2026-12-05");
  assert.equal(parseDate("20261205"), "2026-12-05");
  assert.equal(parseDate("31/02/2026"), null);
  const st = parseStatement("Extracto Bancolombia\nFecha;Descripción;Referencia;Débito;Crédito\n02/12/2026;TRANSF CONFECCIONES;88231;;4.250.000\n03/12/2026;PAGO PROVEEDOR;;1.200.000;\n04/12/2026;CONSIG;77;;850.000,50\n;;;;\n");
  assert.equal(st.rows.length, 2);
  assert.deepEqual(st.rows[0], { postedOn: "2026-12-02", description: "TRANSF CONFECCIONES", reference: "88231", amountCents: 425000000 });
  assert.equal(st.rows[1].amountCents, 85000050);
  assert.equal(st.debits, 1);
  const st2 = parseStatement("Date,Description,Amount\n2026-12-02,Deposit,1500000\n2026-12-03,Fee,-12000\n");
  assert.deepEqual([st2.rows.length, st2.rows[0].amountCents, st2.debits], [1, 150000000, 1]);
  assert.throws(() => parseStatement("a,b\n1,2"), InventoryError);

  // ── containers
  const tag = Date.now().toString();
  const [loc] = await db.insert(locations).values({ name: "I" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Imp", username: "i" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const [tela] = await db.insert(products).values({ sku: "IT" + tag, name: "Tela imp", unit: "m", costCents: 500000, priceCents: 900000 }).returning();
  const [cob] = await db.insert(products).values({ sku: "IC" + tag, name: "Cobija imp", unit: "und", costCents: 2000000, priceCents: 3500000 }).returning();

  const id = await createShipment({ container: "  test " + tag, locationId: loc.id, userId: u.id });
  const dup = await createShipment({ container: "TEST " + tag, locationId: loc.id, userId: u.id }); // repeated numbers are allowed
  assert.notEqual(dup, id); await cancelShipment(dup);
  let s = (await getShipment(id))!;
  assert.equal(s.container, "TEST " + tag);
  assert.deepEqual([s.status, s.docs.length, s.missing, s.clock.state], ["transit", 3, 3, "waiting"]);
  await assert.rejects(receiveShipment(id, new Map(), u.id), /Agrega los productos/);
  const l1 = await addLine(id, tela.id, 1000, 400000);
  const l2 = await addLine(id, cob.id, 100, null); // uses current product cost
  await assert.rejects(addLine(id, cob.id, 1.5, null), /entero/);
  await markArrived(id, "2026-11-20");
  s = (await getShipment(id))!;
  assert.equal(s.status, "port");
  for (const d of s.docs) await setDoc(d.id, { receivedOn: "2026-11-25", number: "N" });
  s = (await getShipment(id))!;
  assert.equal(s.missing, 0);
  await db.update(shipmentDocs).set({ receivedOn: null }).where(eq(shipmentDocs.shipmentId, id));
  await addCost({ shipmentId: id, concept: "flete", currency: "COP", amountCents: 6000000, userId: u.id }); // 60.000 COP extra
  // goods value: 1000 m × 4.000 = 4M; 100 × 20.000 = 2M -> freight split 2/3 and 1/3
  const n = await receiveShipment(id, new Map([[l1, 980], [l2, 100]]), u.id);
  assert.equal(n, 2);
  const stock = new Map((await listStock(loc.id)).map((p) => [p.id, p.qty]));
  assert.deepEqual([stock.get(tela.id), stock.get(cob.id)], [980, 100]);
  // landed: tela 400000 + 4M·(980·4000/(980·4000+100·20000))/980 ...; just check costs moved above supplier cost
  assert.ok((await getProduct(tela.id))!.costCents > 400000);
  assert.ok((await getProduct(cob.id))!.costCents > 2000000);
  s = (await getShipment(id))!;
  assert.equal(s.status, "received");
  assert.equal(s.lines.find((l) => l.id === l1)!.qtyReceived, 980);
  await assert.rejects(receiveShipment(id, new Map([[l1, 1]]), u.id), /ya se recibió/);
  await assert.rejects(cancelShipment(id), InventoryError);
  const c2 = await createShipment({ container: "X" + tag, locationId: loc.id, userId: u.id });
  await cancelShipment(c2);
  assert.equal((await getShipment(c2))!.status, "cancelled");

  // ── reconciliation
  const [acc] = await db.insert(moneyAccounts).values({ name: "Banco " + tag, kind: "banco" }).returning();
  const [cust] = await db.insert(customers).values({ name: "Cliente " + tag, creditDays: 30 }).returning();
  const pay = await registerPayment({ customerId: cust.id, amountCents: 77_000_00, receivedOn: "2026-11-28", method: "transferencia", userId: u.id });
  const rows = [
    { postedOn: "2026-11-30", description: "TRANSF " + tag, reference: "1", amountCents: 77_000_00 },
    { postedOn: "2026-11-30", description: "OTRO " + tag, reference: "2", amountCents: 55_000_00 },
    { postedOn: "2026-11-30", description: "INTERES " + tag, reference: "3", amountCents: 1_00 },
  ];
  assert.deepEqual(await importStatement(acc.id, rows, u.id), { added: 3, duplicates: 0 });
  assert.deepEqual(await importStatement(acc.id, rows, u.id), { added: 0, duplicates: 3 });
  const pend = await listBankLines({ status: "pending", accountId: acc.id });
  const [a, b, c] = ["TRANSF", "OTRO", "INTERES"].map((k) => pend.find((l) => l.description.startsWith(k))!);
  const cand = await candidates(pend);
  assert.deepEqual(cand.get(a.id)!.map((x) => x.id), [pay]);
  assert.equal(cand.get(b.id)!.length, 0);
  await matchLine(a.id, pay);
  await assert.rejects(matchLine(a.id, pay), /ya no está pendiente/);
  const [paid] = await db.select().from(bankLines).where(eq(bankLines.id, a.id));
  assert.deepEqual([paid.status, paid.paymentId], ["matched", pay]);
  assert.equal((await candidates([{ ...b, amountCents: 77_000_00 }])).get(b.id)!.length, 0); // payment already linked
  const before = (await openReceivables(cust.id)).length;
  const newPay = await registerFromLine(b.id, cust.id, u.id);
  assert.ok(newPay > 0);
  assert.equal((await listBankLines({ status: "matched", accountId: acc.id })).length, 2);
  assert.equal((await openReceivables(cust.id)).length, before); // no remisiones: credit stays on account
  await setLineStatus(c.id, "ignored");
  await setLineStatus(a.id, "pending");
  assert.equal((await listBankLines({ status: "pending", accountId: acc.id })).length, 1);
  assert.equal((await candidates(await listBankLines({ status: "pending", accountId: acc.id }))).get(a.id)!.length, 1); // payment free again

  console.log("imports + reconcile: ok");
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

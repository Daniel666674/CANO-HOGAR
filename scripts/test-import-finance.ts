// Import costing and supplier payables: TRM per abono, landed cost per unit, margin, break-even TRM, payables.
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { locations, products, shipmentLines, shipments, suppliers, users } from "../src/db/schema";
import { agingBucket, costShipment, itemStatus, splitDeposit } from "../src/lib/import-costing";
import {
  addCost, addInvoicePlan, addPayment, closeCosting, payableAlerts, payables, shipmentCosting, updateCost, voidCost, voidPayment,
} from "../src/lib/import-finance";
import { addLine, createShipment, getShipment, receiveShipment } from "../src/lib/imports";
import { getProduct, recordMovement } from "../src/lib/inventory";
import { hashPassword } from "../src/lib/password";
import { todayISO } from "../src/lib/format";

const iso = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

async function main() {
  /* ── Pure rules ── */
  assert.deepEqual(splitDeposit(9_591_200, 30), [2_877_360, 6_713_840], "US$ 95.912: 30% = 28.773,60 and 70% = 67.138,40");
  assert.deepEqual(splitDeposit(100, 33), [33, 67], "always adds up");

  const st = itemStatus({ id: 1, concept: "mercancia", currency: "USD", amountCents: 100_000, fxRate: null, dueOn: "2026-12-01", inCost: true },
    [{ costId: 1, amountCents: 40_000, copCents: 160_000_000 }], 4100, "2026-12-04");
  assert.equal(st.balance, 60_000);
  assert.equal(st.copPaid, 160_000_000, "paid part at the real TRM (4.000)");
  assert.equal(st.copPending, 246_000_000, "pending part at the estimated TRM (4.100)");
  assert.equal(st.fxPaid, 4000);
  assert.equal(st.state, "parcial");
  assert.equal(st.daysLate, 3);
  const noFx = itemStatus({ id: 2, concept: "flete", currency: "USD", amountCents: 500, fxRate: null, dueOn: null, inCost: true }, [], null, "2026-12-04");
  assert.equal(noFx.copPending, null, "USD without a TRM cannot be valued");
  assert.equal(agingBucket(3), "vencido"); assert.equal(agingBucket(0), "semana"); assert.equal(agingBucket(-7), "semana");
  assert.equal(agingBucket(-8), "mes"); assert.equal(agingBucket(-31), "despues"); assert.equal(agingBucket(null), "sinfecha");

  // A container like the current one: US$ 95.912 of blankets, 30% paid at TRM 4.000, balance estimated at 4.100,
  // freight US$ 4.000 paid at 4.050, nationalization $25M, trucking $4M, import VAT $80M (recoverable, not in cost).
  const scenario = {
    items: [
      { id: 1, concept: "mercancia", currency: "USD" as const, amountCents: 2_877_360, fxRate: null, dueOn: "2026-10-01", inCost: true },
      { id: 2, concept: "mercancia", currency: "USD" as const, amountCents: 6_713_840, fxRate: null, dueOn: "2026-12-10", inCost: true },
      { id: 3, concept: "flete", currency: "USD" as const, amountCents: 400_000, fxRate: null, dueOn: "2026-11-20", inCost: true },
      { id: 4, concept: "nacionalizacion", currency: "COP" as const, amountCents: 2_500_000_000, fxRate: null, dueOn: "2026-12-15", inCost: true },
      { id: 5, concept: "transporte", currency: "COP" as const, amountCents: 400_000_000, fxRate: null, dueOn: "2026-12-18", inCost: true },
      { id: 6, concept: "iva", currency: "COP" as const, amountCents: 8_000_000_000, fxRate: null, dueOn: "2026-12-15", inCost: false },
    ],
    payments: [{ costId: 1, amountCents: 2_877_360, copCents: 2_877_360 * 4000 }, { costId: 3, amountCents: 400_000, copCents: 400_000 * 4050 }],
    lines: [{ id: 1, qty: 18_700, unitPriceUsd: 5.129, unitCostCents: 0, priceCents: 2_600_000 }],
    fxRate: 4100, today: "2026-12-04",
  };
  const c = costShipment(scenario);
  assert.equal(c.landedTotal, 43_556_184_000, "landed total $435.561.840");
  assert.equal(c.vatTotal, 8_000_000_000, "VAT kept out of the cost");
  assert.equal(c.lines.get(1)!.landed, 2_329_208, "≈ $23.292 per blanket");
  assert.equal(c.profit, 5_063_810_400, "projected profit $50.638.104");
  assert.ok(Math.abs(c.marginPct! - 0.10415) < 0.0001, "margin ≈ 10,4%");
  assert.equal(c.usdPending, 6_713_840);
  assert.equal(c.fxExposureUsd, 6_713_840, "only the unpaid balance moves with the dollar");
  assert.equal(c.breakEvenFx, 4854.24, "above TRM 4.854 the container loses money");
  assert.equal(Math.round((c.fxExposureUsd * 100) / c.units), 35_903, "each +$100 of TRM adds ≈ $359 per blanket");
  assert.equal(c.groups.mercancia, 2_877_360 * 4000 + 6_713_840 * 4100);
  assert.equal(c.fxPaidAvg, 4006.1, "average TRM paid across the abonos");
  // Simulating TRM 4.854,24 leaves the profit at ~0.
  const be = costShipment({ ...scenario, fxOverride: 4854.24 });
  assert.ok(Math.abs(be.profit) < 18_700 * 100, "break-even simulation ≈ 0 profit");
  // Value split between two products by FOB value.
  const two = costShipment({ ...scenario, lines: [
    { id: 1, qty: 100, unitPriceUsd: 10, unitCostCents: 0, priceCents: 0 },
    { id: 2, qty: 100, unitPriceUsd: 30, unitCostCents: 0, priceCents: 0 },
  ] });
  assert.equal(two.lines.get(1)!.share, 0.25);
  assert.equal(two.lines.get(2)!.landed, 3 * two.lines.get(1)!.landed);
  assert.equal(two.breakEvenFx, null, "no prices: no break-even");
  console.log("costing OK");

  /* ── Database ── */
  const tag = Date.now().toString().slice(-7);
  const [loc] = await db.insert(locations).values({ name: "IF" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Admin IF", username: "if" + tag, passwordHash: hashPassword("x12345678") }).returning();
  const [maker] = await db.insert(suppliers).values({ name: "Maker " + tag, kind: "fabricante", currency: "USD", depositPct: 30 }).returning();
  const [fwd] = await db.insert(suppliers).values({ name: "Forwarder " + tag, kind: "agente_carga" }).returning();
  const [blanket] = await db.insert(products).values({ sku: "IF-B" + tag, name: "Cobija IF", unit: "und", costCents: 0, priceCents: 2_600_000 }).returning();

  const id = await createShipment({ container: "IFCU " + tag, supplierId: maker.id, locationId: loc.id, userId: u.id, orderedOn: iso(-60), etd: iso(-30), eta: iso(5) });
  // Missing or out-of-order information never blocks creating a container.
  const loose = await createShipment({ container: "", locationId: 999999, userId: u.id, orderedOn: iso(-1), etd: iso(-5), eta: "no sé", arrivedOn: iso(10), incoterm: "XYZ", fxRate: -1 });
  const [ls] = await db.select().from(shipments).where(eq(shipments.id, loose));
  assert.ok(ls.container.startsWith("POR ASIGNAR"), "unknown number gets a placeholder");
  assert.equal(ls.eta, iso(10)); assert.equal(ls.arrivedOn, null); assert.equal(ls.status, "transit");
  assert.equal(ls.incoterm, "FOB"); assert.equal(ls.fxRate, null); assert.ok(ls.locationId > 0);
  const twin = await createShipment({ container: ls.container, locationId: loc.id, userId: u.id });
  assert.notEqual(twin, loose, "a repeated number is allowed");
  const odd = await createShipment({ container: "IFY " + tag, locationId: loc.id, userId: u.id, fxRate: 4.05 }); // unlikely TRM: left to the official one
  const [os] = await db.select().from(shipments).where(eq(shipments.id, odd));
  assert.equal(os.fxRate, null); assert.equal(os.fxAuto, true);
  await addLine(id, blanket.id, 1000, null, 5);
  const [dep, bal] = await addInvoicePlan({ shipmentId: id, supplierId: maker.id, currency: "USD", totalCents: 500_000, depositPct: 30, depositDue: iso(-60), balanceDue: iso(-2), userId: u.id });
  await assert.rejects(addInvoicePlan({ shipmentId: id, supplierId: maker.id, currency: "USD", totalCents: 1, depositPct: 130, userId: u.id }), /porcentaje/);
  const fl = await addCost({ shipmentId: id, concept: "flete", supplierId: fwd.id, currency: "USD", amountCents: 50_000, dueOn: iso(3), userId: u.id });
  const iva = await addCost({ shipmentId: id, concept: "iva", currency: "COP", amountCents: 1_000_000_00, userId: u.id });
  await assert.rejects(addCost({ shipmentId: id, concept: "nada", currency: "COP", amountCents: 1, userId: u.id }), /concepto/);

  // Abonos
  await assert.rejects(addPayment({ costId: dep, paidOn: todayISO(), amountCents: 150_000, userId: u.id }), /TRM/, "USD needs the TRM paid");
  await assert.rejects(addPayment({ costId: dep, paidOn: iso(2), amountCents: 150_000, fxRate: 4000, userId: u.id }), /futura/);
  await assert.rejects(addPayment({ costId: iva, paidOn: todayISO(), amountCents: 1_000_000_01, userId: u.id }), /supera el saldo/, "no supplier: nowhere to keep the extra");
  await addPayment({ costId: dep, paidOn: iso(-59), amountCents: 100_000, fxRate: 4000, userId: u.id });
  const p2 = await addPayment({ costId: dep, paidOn: iso(-50), amountCents: 50_000, fxRate: 4100, userId: u.id });
  await assert.rejects(voidCost(dep, u.id), /abonos/);
  await assert.rejects(updateCost(dep, { amountCents: 100_000 }), /por debajo/);
  await voidPayment(p2, u.id);
  await addPayment({ costId: dep, paidOn: iso(-50), amountCents: 50_000, fxRate: 4200, userId: u.id });

  // Receiving without a TRM for the dollars still owed is blocked.
  await assert.rejects(receiveShipment(id, new Map([[ (await getShipment(id))!.lines[0].id, 1000 ]]), u.id), /TRM/);
  await db.update(shipments).set({ fxRate: 4000 }).where(eq(shipments.id, id));

  let f = (await shipmentCosting(id)).costing;
  // goods: 1.000 USD at 4.000 + 500 at 4.200 + 3.500 owed at 4.000; freight 500 USD at 4.000
  assert.equal(f.landedTotal, 100_000 * 4000 + 50_000 * 4200 + 350_000 * 4000 + 50_000 * 4000);
  assert.equal(f.vatTotal, 1_000_000_00);
  assert.equal(f.lines.values().next().value!.landed, 2_210_000, "$22.100 per unit");

  // Payables: balance overdue, freight due in 3 days, VAT without a date.
  const pay = (await payables()).rows.filter((r) => r.shipmentId === id);
  assert.deepEqual(pay.map((r) => [r.id, r.bucket]), [[bal, "vencido"], [fl, "semana"], [iva, "sinfecha"]]);
  const al = await payableAlerts();
  assert.ok(al.some((r) => r.id === bal) && al.some((r) => r.id === fl) && !al.some((r) => r.id === iva));
  assert.equal((await payables({ supplierId: fwd.id })).rows.length, 1);

  // Receive at the estimated cost, then pay the rest at a higher TRM and close the cost.
  const line = (await getShipment(id))!.lines[0];
  await receiveShipment(id, new Map([[line.id, 1000]]), u.id);
  assert.equal((await getProduct(blanket.id))!.costCents, 2_210_000, "enters the inventory at the landed cost");
  assert.equal((await db.select().from(shipmentLines).where(eq(shipmentLines.id, line.id)))[0].landedCents, 2_210_000);
  // Half the stock is sold, then the balance and freight are paid at TRM 4.300.
  await recordMovement({ productId: blanket.id, locationId: loc.id, type: "sale", quantity: 500 });
  await addPayment({ costId: bal, paidOn: todayISO(), amountCents: 350_000, fxRate: 4300, userId: u.id });
  await addPayment({ costId: fl, paidOn: todayISO(), amountCents: 50_000, fxRate: 4300, userId: u.id });
  f = (await shipmentCosting(id)).costing;
  const final = f.lines.values().next().value!.landed;
  assert.equal(final, 2_330_000, "real cost $23.300 per unit");
  assert.equal(f.pendingCop, 1_000_000_00, "only the VAT is left");
  // Paying more than an item owes: the extra stays as that supplier's credit and pays its next invoice.
  const other = await createShipment({ container: "IFCR " + tag, locationId: loc.id, userId: u.id });
  const truck = await addCost({ shipmentId: other, concept: "transporte", supplierId: fwd.id, currency: "COP", amountCents: 100_000_00, userId: u.id });
  await addPayment({ costId: truck, paidOn: todayISO(), amountCents: 150_000_00, userId: u.id });
  const { advancesBySupplier } = await import("../src/lib/supplier-payments");
  assert.deepEqual((await advancesBySupplier(fwd.id)).map((a) => [a.currency, a.cents]), [["COP", 50_000_00]], "the extra is the forwarder's credit");
  assert.equal((await payables({ supplierId: fwd.id })).rows.filter((r) => r.currency === "COP").length, 0, "the trucking is paid");
  const next = await addCost({ shipmentId: other, concept: "transporte", supplierId: fwd.id, currency: "COP", amountCents: 30_000_00, userId: u.id });
  assert.ok(!(await payables({ supplierId: fwd.id })).rows.some((r) => r.id === next), "its next invoice is paid from the credit");
  assert.deepEqual((await advancesBySupplier(fwd.id)).map((a) => a.cents), [20_000_00]);
  console.log("supplier credit OK");
  const { supplierHistory, supplierYears } = await import("../src/lib/supplier-history");
  const hm = (await supplierHistory(maker.id)).get(maker.id)!;
  assert.equal(hm.containers, 1); assert.equal(hm.billedUsd, 500_000); assert.equal(hm.products, 1);
  assert.equal(hm.fxPaid, Math.round(((100_000 * 4000 + 50_000 * 4200 + 350_000 * 4300) / 500_000) * 100) / 100, "average TRM paid");
  const hf = (await supplierHistory()).get(fwd.id)!;
  assert.equal(hf.containers, 2, "freight on one container, trucking on another"); assert.equal(hf.billedCop, 130_000_00); assert.equal(hf.billedUsd, 50_000);
  assert.equal((await supplierYears(fwd.id)).reduce((t, y) => t + y.containers, 0), 2);
  console.log("supplier history OK");
  const changes = await closeCosting(id, u.id);
  assert.equal(changes.length, 1);
  assert.equal((await getProduct(blanket.id))!.costCents, 2_330_000, "the 500 still in stock carry the new cost");
  assert.equal((await closeCosting(id, u.id)).length, 0, "closing again changes nothing");
  console.log("payables OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

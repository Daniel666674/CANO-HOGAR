// Sofía's autopilot, bank statement, night review and cash: what she does alone in the morning, what she asks,
// the owner's "1 y 3", payments from a statement matched by NIT / name / amount, the 9 p.m. findings and the cash
// projection. Runs against the local database (each run tags its data); WhatsApp is faked.
import assert from "node:assert/strict";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../src/db";
import { assistantEvents, assistantNotices, assistantPending, bankLines, customerActivities, customers, locations, moneyAccounts, payments, products, purchaseOrders, quotes, orders, sofiaActions, sofiaWatches, suppliers, users } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { recordMovement } from "../src/lib/inventory";
import { createOrder, dispatchOrder, registerPaymentTx, orderLabel } from "../src/lib/sales";
import { createQuote } from "../src/lib/quotes";
import { createShipment } from "../src/lib/imports";
import { addCost } from "../src/lib/import-finance";
import { getAllSettings } from "../src/lib/settings";
import { LIMITS, PILOT_HEADER, parseChoice, runAutopilot, runChoice, openActions, sendPilot } from "../src/lib/sofia/autopilot";
import { planCredits } from "../src/lib/sofia/statement";
import { REVIEW, review, runGuardian } from "../src/lib/sofia/guardian";
import { cashWarning, projection } from "../src/lib/sofia/cash";
import { executePending, runTool, toolsFor, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import { handleIncoming } from "../src/lib/sofia/agent";
import type { Sender } from "../src/lib/sofia/notices";
import { todayISO } from "../src/lib/format";

process.env.APP_URL ??= "https://app.test"; // links in collection messages (outside a request there is no host header)
const letters = (s: string) => s.split("").map((d) => "abcdefghij"[Number(d)]).join("");

async function main() {
  /* ── The owner's answer ── */
  assert.deepEqual(parseChoice("1 y 3"), [1, 3]);
  assert.deepEqual(parseChoice("la 2"), [2]);
  assert.deepEqual(parseChoice("1, 2 y 4."), [1, 2, 4]);
  assert.deepEqual(parseChoice("dale 2 por favor"), [2]);
  assert.equal(parseChoice("Todas"), "all");
  assert.equal(parseChoice("ninguna"), "none");
  assert.equal(parseChoice("2 cobijas grises"), null, "a real question is not a choice");
  assert.equal(parseChoice("cuánto debe el cliente 3"), null);
  console.log("choices OK");

  const tag = Date.now().toString().slice(-8);
  const w = letters(tag);
  const t = todayISO();
  const [loc] = await db.insert(locations).values({ name: "PILOTO" + tag }).returning();
  const mk = async (role: "admin" | "bodega" | "vendedor", phone: string | null, extra: Partial<typeof users.$inferInsert> = {}) => {
    const [u] = await db.insert(users).values({ name: `${role === "admin" ? "Juan" : role === "bodega" ? "Pedro" : "Laura"} ${role} ${tag}`, username: role.slice(0, 2) + "p" + tag, role, phone,
      locationId: role === "bodega" ? loc.id : null, passwordHash: hashPassword("x12345678"), ...extra }).returning();
    return u;
  };
  const owner = await mk("admin", "57301" + tag, { sofiaAutopilot: true });
  const wh = await mk("bodega", "57302" + tag);
  const seller = await mk("vendedor", null);
  const ownerU: SofiaUser = { id: owner.id, name: owner.name, role: "admin", locationId: null, enabled: true };
  const sent: { to: string; body: string }[] = [];
  const sender: Sender = {
    text: async (to, body) => { sent.push({ to, body }); },
    template: async (to, name, _l, params) => { sent.push({ to, body: `TEMPLATE ${name} ${params.join(",")}` }); },
    doc: async () => {},
  };
  Object.assign(LIMITS, { po: 1000, poLines: 1000, quotes: 1000, quiet: 1000, collect: 1000, pay: 1000, late: 1000 });

  /* ── Setup: a product to reorder, a quote with no answer, a late order, a debtor, a payment due ── */
  const [sup] = await db.insert(suppliers).values({ name: "Textiles Nacionales " + tag, currency: "COP", country: "Colombia" }).returning();
  const [prod] = await db.insert(products).values({ sku: "AP" + tag, name: "Cobija piloto " + tag, unit: "und", costCents: 2_000_000, priceCents: 4_000_000, reorderPoint: 50, supplierId: sup.id }).returning();
  await recordMovement({ productId: prod.id, locationId: loc.id, type: "purchase", quantity: 500 });
  const [cust] = await db.insert(customers).values({ name: `Almacenes ${w}`, phone: "3105551234", creditDays: 30 }).returning();
  const q = await createQuote({ customerId: cust.id, lines: [{ productId: prod.id, qty: 10 }], validDays: 30, userId: seller.id, allowPrices: false });
  await db.update(quotes).set({ createdAt: new Date(Date.now() - 5 * 864e5), sellerId: seller.id }).where(eq(quotes.id, q));
  const late = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: prod.id, qty: 2 }], userId: seller.id, allowPrices: false });
  await db.update(orders).set({ createdAt: new Date("2001-01-01T12:00:00Z") }).where(eq(orders.id, late));
  const debt = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: prod.id, qty: 480 }], userId: seller.id, allowPrices: false });
  await dispatchOrder({ orderId: debt, userId: owner.id });
  await db.update(orders).set({ dueDate: "2001-02-01" }).where(eq(orders.id, debt));
  const ship = await createShipment({ container: "PLT" + tag, supplierId: sup.id, userId: owner.id, locationId: loc.id });
  const cost = await addCost({ shipmentId: ship, concept: "flete_nacional", supplierId: sup.id, currency: "COP", amountCents: 3_500_000_00, dueOn: "2001-03-01", userId: owner.id }).catch(async () =>
    addCost({ shipmentId: ship, concept: "mercancia", supplierId: sup.id, currency: "COP", amountCents: 3_500_000_00, dueOn: "2001-03-01", userId: owner.id }));

  /* ── Preview: says what it would do, saves nothing ── */
  const s = { ...(await getAllSettings()), sofia_autopilot_auto: true };
  const pre = await runAutopilot(ownerU, { sender, s, preview: true });
  assert.ok(pre && pre.body.includes(`Haría sola: Orden de compra a ${sup.name}`), pre?.body);
  assert.equal((await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, sup.id))).length, 0, "preview creates nothing");
  assert.equal((await openActions(owner.id)).length, 0);

  /* ── The real morning ── */
  const r = await runAutopilot(ownerU, { sender, s, extra: ["💰 *Caja*: prueba"] });
  assert.ok(r && r.body.startsWith(PILOT_HEADER), r?.body);
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, sup.id));
  assert.ok(po, "a purchase-order draft for the national supplier");
  assert.equal(po.locationId !== null, true);
  assert.match(po.notes ?? "", /Borrador de Sofía/);
  const acts = await db.select().from(customerActivities).where(eq(customerActivities.customerId, cust.id));
  const task = acts.find((a) => a.nextStep?.includes(`COT-`));
  assert.ok(task && task.userId === seller.id && task.dueOn === t, "the seller gets the call for the quote, today");
  const toWh = sent.filter((x) => x.to === wh.phone);
  assert.equal(toWh.length, 1, "the warehouse is nudged once (template: no recent chat)");
  assert.match(r.body, new RegExp(`Le avisé a Pedro en PILOTO${tag}`));
  assert.match(r.body, /💰 \*Caja\*: prueba/);
  const open = await openActions(owner.id);
  const cobro = open.find((a) => a.kind === "cobros");
  const pago = open.find((a) => a.key === `pago:${cost}`);
  assert.ok(cobro && pago, JSON.stringify(open.map((a) => a.key)));
  assert.ok((cobro.payload as { customers: number[] }).customers.includes(cust.id));
  assert.ok(r.body.includes(`${pago.n}. Pago a ${sup.name}`), r.body);
  assert.ok(!open.some((a) => a.auto), "auto items are done, not asked");
  console.log("morning OK");

  /* ── Same morning again: nothing repeated ── */
  const again = await runAutopilot(ownerU, { sender, s });
  assert.ok(!again?.body.includes(`Orden de compra a ${sup.name}`), "the draft is not made twice");
  assert.equal((await db.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, sup.id))).length, 1);
  assert.equal(sent.filter((x) => x.to === wh.phone).length, 1, "the warehouse is not nudged twice the same day");
  console.log("memory OK");

  /* ── «1 y 3» answered in the chat: no Claude needed ── */
  const open2 = await openActions(owner.id);
  const nCobro = open2.find((a) => a.kind === "cobros")!.n, nPago = open2.find((a) => a.key === `pago:${cost}`)!.n;
  const conv = "pil" + tag;
  await db.insert(assistantEvents).values({ runId: crypto.randomUUID(), conv, userId: owner.id, channel: "simulador", type: "out", text: again!.body });
  const outbox: string[] = [];
  const reply = await handleIncoming({
    conv, channel: "simulador", user: ownerU, text: `${nCobro} y ${nPago}`,
    model: async () => { throw new Error("Claude should not be called"); },
    send: async (x) => { outbox.push(x); },
  });
  assert.ok(reply?.startsWith("Listo:"), reply ?? "");
  assert.match(reply!, /mensajes? de cobro/);
  assert.match(reply!, new RegExp(`Te recuerdo el pago a ${sup.name}`));
  assert.ok(outbox.some((x) => x.includes("saldo pendiente")), "collection texts go to the owner, ready to forward");
  const [watch] = await db.select().from(sofiaWatches).where(eq(sofiaWatches.userId, owner.id)).orderBy(desc(sofiaWatches.id)).limit(1);
  assert.ok(watch && watch.text.includes(sup.name) && watch.kind === "recordatorio");
  const done = await db.select().from(sofiaActions).where(and(eq(sofiaActions.userId, owner.id), eq(sofiaActions.key, `pago:${cost}`)));
  assert.ok(done.some((d) => d.status === "done"), JSON.stringify(done.map((d) => d.status)));
  // Answering again does not run it twice; "ninguna" closes the rest.
  assert.equal((await runChoice(ownerU, [nPago], { sender, s }))?.text.includes("Te recuerdo") ?? false, false);
  const none = await runChoice(ownerU, "none", { sender, s });
  assert.ok(!none || none.text.includes("no hago nada"));
  assert.equal((await openActions(owner.id)).length, 0);
  // Not the list's turn: a bare number goes to the model.
  await db.insert(assistantEvents).values({ runId: crypto.randomUUID(), conv, userId: owner.id, channel: "simulador", type: "out", text: "¿Cuál de las 2 cobijas?" });
  let asked = false;
  await handleIncoming({ conv, channel: "simulador", user: ownerU, text: "2", model: async () => { asked = true; return { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: null, service_tier: null }, container: null, context_management: null } as never; } });
  assert.ok(asked, "a number that answers something else is not taken from the list");
  console.log("owner answer OK");

  /* ── Queued with the summary: no second template ── */
  await sendPilot({ id: owner.id, name: owner.name, role: "admin", phone: owner.phone, locationId: null }, { body: `${PILOT_HEADER} x`, keys: ["piloto:t"], count: 1 }, s, sender, true);
  const [qn] = await db.select().from(assistantNotices).where(and(eq(assistantNotices.userId, owner.id), eq(assistantNotices.kind, "piloto"))).orderBy(desc(assistantNotices.id)).limit(1);
  assert.equal(qn.status, "queued");
  console.log("queued list OK");

  /* ── Tools by role ── */
  const bodU: SofiaUser = { id: wh.id, name: wh.name, role: "bodega", locationId: loc.id, enabled: true };
  for (const n of ["piloto_automatico", "ejecutar_acciones", "flujo_caja", "actualizar_saldo_bancos", "proponer_pagos_extracto", "revision_del_dia"]) {
    assert.ok(toolsFor(ownerU).some((x) => x.name === n), n);
    assert.ok(!toolsFor(bodU).some((x) => x.name === n), `warehouse has no ${n}`);
  }
  assert.ok(!toolsFor(ownerU, true, false).some((x) => x.name === "proponer_pagos_extracto"), "money off: no statement");

  /* ── Bank statement → payments ── */
  const [acc] = await db.insert(moneyAccounts).values({ name: "Banco piloto " + tag }).returning();
  const nit = "8" + tag;
  const [byNit] = await db.insert(customers).values({ name: "Distribuciones Q " + tag, nit: `${nit}-1`, creditDays: 30 }).returning();
  const [byName] = await db.insert(customers).values({ name: `Ferreteria ${w}x`, creditDays: 30 }).returning();
  const [byAmount] = await db.insert(customers).values({ name: "Cliente valor " + tag, creditDays: 30 }).returning();
  const [manual] = await db.insert(customers).values({ name: "Cliente manual " + tag, creditDays: 30 }).returning();
  const odd = 1_234_567_00 + Number(tag.slice(-4)) * 100 + 37;
  const oa = await createOrder({ customerId: byAmount.id, locationId: loc.id, lines: [{ productId: prod.id, qty: 1, unitPriceCents: odd }], userId: owner.id, allowPrices: true });
  await recordMovement({ productId: prod.id, locationId: loc.id, type: "purchase", quantity: 10 });
  await dispatchOrder({ orderId: oa, userId: owner.id });
  const manualAmt = 777_000_00 + Number(tag.slice(-3)) * 100;
  const mp = await db.transaction((tx) => registerPaymentTx(tx, { customerId: manual.id, amountCents: manualAmt, receivedOn: t, method: "transferencia", accountId: null, reference: null, note: null, userId: owner.id }));
  const credits = [
    { fecha: t, valor: 500000, descripcion: `TRANSF DESDE NIT ${nit} DISTRIB`, referencia: "R1" + tag },
    { fecha: t, valor: 250000, descripcion: `PAGO PSE FERRETERIA ${w.toUpperCase()}X`, referencia: "R2" + tag },
    { fecha: t, valor: odd / 100, descripcion: "TRANSFERENCIA INTERBANCARIA", referencia: "R3" + tag },
    { fecha: t, valor: manualAmt / 100, descripcion: "TRANSFERENCIA", referencia: "R4" + tag },
    { fecha: t, valor: 1234.5, descripcion: "CONSIGNACION EFECTIVO OFICINA", referencia: "R5" + tag },
  ];
  const plan = await planCredits(acc.id, credits.map((c) => ({ postedOn: c.fecha, description: c.descripcion, reference: c.referencia, amountCents: Math.round(c.valor * 100) })));
  assert.deepEqual(plan.map((p) => p.kind), ["nuevo", "nuevo", "nuevo", "conciliar", "sin_cliente"], JSON.stringify(plan));
  assert.equal((plan[0] as { customerId: number }).customerId, byNit.id);
  assert.equal((plan[1] as { customerId: number }).customerId, byName.id);
  assert.equal((plan[2] as { customerId: number }).customerId, byAmount.id);
  assert.equal((plan[3] as { paymentId: number }).paymentId, mp);
  const sconv = "ext" + tag;
  const sctx: ToolCtx = { user: ownerU, conv: sconv, runId: crypto.randomUUID(), dryRun: false, outbox: [] };
  const prop = await runTool("proponer_pagos_extracto", { cuenta_id: acc.id, movimientos: credits }, sctx);
  assert.equal(prop.ok, true, JSON.stringify(prop.result));
  const [pend] = await db.select().from(assistantPending).where(eq(assistantPending.conv, sconv)).orderBy(desc(assistantPending.id)).limit(1);
  assert.match(pend.summary, /Registro 3 pagos/);
  assert.match(pend.summary, /Sin cliente/);
  assert.equal((await db.select().from(payments).where(eq(payments.customerId, byNit.id))).length, 0, "nothing saved before «sí»");
  const ex = await executePending(pend, ownerU, true, true);
  assert.equal(ex.ok, true, ex.text);
  assert.match(ex.text, /Registré 3 pagos/);
  assert.match(ex.text, /concilié 1/);
  assert.equal((await db.select().from(payments).where(eq(payments.customerId, byNit.id)))[0].amountCents, 50_000_000);
  assert.equal((await db.select().from(payments).where(eq(payments.customerId, byAmount.id)))[0].amountCents, odd);
  const lines = await db.select().from(bankLines).where(eq(bankLines.accountId, acc.id));
  assert.equal(lines.length, 5);
  assert.equal(lines.filter((l) => l.status === "matched").length, 4);
  assert.equal(lines.find((l) => l.paymentId === mp)?.status, "matched");
  const twice = await runTool("proponer_pagos_extracto", { cuenta_id: acc.id, movimientos: credits.slice(0, 4) }, { ...sctx, runId: crypto.randomUUID() });
  assert.equal((twice.result as { nada?: boolean }).nada, true, "the same statement again: nothing new");
  console.log("statement OK");

  /* ── Night review ── */
  const under = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: prod.id, qty: 1, unitPriceCents: 1_000_000 }], userId: seller.id, allowPrices: true });
  const cheap = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: prod.id, qty: 1, unitPriceCents: 2_500_000 }], userId: seller.id, allowPrices: true });
  for (let k = 0; k < 2; k++) await db.transaction((tx) => registerPaymentTx(tx, { customerId: cust.id, amountCents: 99_900_00, receivedOn: t, method: "efectivo", accountId: null, reference: null, note: null, userId: owner.id }));
  REVIEW.max = 10_000;
  const f = await review({ ...s, guardian_discount_pct: 20 });
  const of = (k: string) => f.find((x) => x.kind === k)?.lines.join("\n") ?? "";
  assert.ok(of("bajo_costo").includes(orderLabel(under)), of("bajo_costo"));
  assert.ok(of("descuento").includes(orderLabel(cheap)), of("descuento"));
  assert.ok(!of("descuento").includes(orderLabel(under)), "under cost is not repeated as a discount");
  assert.ok(f.find((x) => x.kind === "pago_repetido")?.lines.some((l) => l.includes(`Almacenes ${w}`)), JSON.stringify(f));
  const before = sent.length;
  const g = await runGuardian({ sender, now: new Date(`${t}T21:00:00-05:00`) });
  if (!g.skipped) assert.ok(sent.slice(before).some((x) => x.to === owner.phone), "the owner gets the review");
  console.log("night review OK");

  /* ── Cash ── */
  const p = await projection({ ...s, cash_balance: 10_000_000, cash_balance_on: t });
  assert.equal(p.weeks[0].end, 10_000_000_00 + p.weeks[0].inflow - p.weeks[0].outflow);
  assert.equal(p.weeks[3].end, p.weeks[2].end + p.weeks[3].inflow - p.weeks[3].outflow);
  assert.ok(p.weeks[0].outflow >= p.flow.overdueOut, "overdue supplier payments count this week");
  assert.deepEqual(await cashWarning({ ...s, cash_balance_on: "" }), [], "no balance, no warning");
  const warn = await cashWarning({ ...s, cash_balance: 0, cash_balance_on: t, cash_min: 100_000_000_000 });
  assert.equal(warn.length, 1); assert.match(warn[0], /Caja/);
  const fc = await runTool("flujo_caja", {}, sctx);
  assert.equal(fc.ok, true); assert.equal((fc.result as { semanas: unknown[] }).semanas.length, 4);
  const dry = await runTool("actualizar_saldo_bancos", { saldo: 85_000_000 }, { ...sctx, dryRun: true });
  assert.equal((dry.result as { guardado: boolean }).guardado, false, "test mode does not save the balance");
  console.log("cash OK");

  console.log("autopilot OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

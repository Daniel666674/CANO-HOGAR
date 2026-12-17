// Payments with their receipt: transfers to suppliers from WhatsApp (several at once, in dollars, with the TRM
// paid), what is left over as an advance that pays the next invoice, annulling, and customer payments with proof.
// Runs against the local database; everything it creates carries a unique tag. WhatsApp downloads are faked.
import assert from "node:assert/strict";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../src/db";
import { assistantPending, customers, importCosts, importPayments, locations, paymentProofs, payments, supplierPayments, suppliers, users } from "../src/db/schema";
import { executePending, runTool, toolsFor, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import { hashPassword } from "../src/lib/password";
import { createShipment } from "../src/lib/imports";
import { addCost, addInvoicePlan, payables, voidPayment } from "../src/lib/import-finance";
import { checkProof, openItems, savedProofMedia, spread, voidSupplierPayment, MAX_PROOF_BYTES } from "../src/lib/supplier-payments";
import type { Attachment } from "../src/lib/sofia/toolkit";

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(800, 7), Buffer.from([0xff, 0xd9])]);
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(600, 32), Buffer.from("\n%%EOF")]);
const XLSX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("xl/workbook.xml"), Buffer.alloc(100)]);

/** Fakes WhatsApp's media API: MEDIA…J → JPEG, MEDIA…P → PDF, MEDIA…X → Excel. */
function fakeMedia() {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url);
    const file = u.match(/^https:\/\/media\.test\/(\w+)$/);
    if (file) return new Response(new Uint8Array(file[1].endsWith("J") ? JPG : file[1].endsWith("P") ? PDF : XLSX));
    const m = u.match(/\/(MEDIA\w+)$/);
    if (m) return new Response(JSON.stringify({ url: `https://media.test/${m[1]}`, mime_type: "x", file_size: 900 }));
    throw new Error("unexpected fetch " + u);
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "PAGOS" + tag }).returning();
  const mk = async (role: "admin" | "bodega") => {
    const [u] = await db.insert(users).values({ name: `${role} PAGOS`, username: role.slice(0, 2) + "g" + tag, role, locationId: role === "bodega" ? loc.id : null, passwordHash: hashPassword("x12345678") }).returning();
    return { id: u.id, name: u.name, role: u.role, locationId: u.locationId, enabled: true } as SofiaUser;
  };
  const admin = await mk("admin"), bod = await mk("bodega");
  const ctx = (attachments: Attachment[] = []): ToolCtx => ({ user: admin, conv: "pg" + tag, runId: crypto.randomUUID(), dryRun: false, outbox: [], attachments });
  const pending = async () => (await db.select().from(assistantPending).where(eq(assistantPending.conv, "pg" + tag)).orderBy(desc(assistantPending.id)).limit(1))[0];
  const img = (id: string): Attachment => ({ mediaId: `MEDIA${id}${tag}J`, mime: "image/jpeg", name: null, kind: "image" });
  const doc = (id: string): Attachment => ({ mediaId: `MEDIA${id}${tag}P`, mime: "application/pdf", name: "SWIFT.pdf", kind: "document" });

  /* ── The pure part: how a transfer spreads ── */
  const items = [
    { costId: 1, shipmentId: 10, container: "A", label: "a", dueOn: "2026-01-01", balance: 300 },
    { costId: 2, shipmentId: 20, container: "B", label: "b", dueOn: "2026-02-01", balance: 500 },
  ];
  assert.deepEqual(spread(items, 400).parts.map((p) => [p.costId, p.amount]), [[1, 300], [2, 100]], "oldest due first");
  assert.deepEqual(spread(items, 400, { shipmentId: 20 }).parts.map((p) => [p.costId, p.amount]), [[2, 400]], "the container they named first");
  assert.equal(spread(items, 1000).advance, 200, "the rest is an advance");
  assert.throws(() => checkProof(XLSX), /foto .* PDF/);
  assert.throws(() => checkProof(Buffer.concat([JPG, Buffer.alloc(MAX_PROOF_BYTES)])), /máximo/);
  assert.equal(checkProof(PDF), "application/pdf");
  console.log("spread and checks OK");

  /* ── Setup: SINOWWAY's invoice, 30% deposit and 70% balance ── */
  const [sup] = await db.insert(suppliers).values({ name: "SINOWWAY " + tag }).returning();
  const [cust] = await db.insert(customers).values({ name: "Cliente Pagos " + tag }).returning();
  const ship = await createShipment({ container: "EGHU" + tag.slice(-7), supplierId: sup.id, userId: admin.id, locationId: loc.id });
  const [dep, bal] = await addInvoicePlan({ shipmentId: ship, supplierId: sup.id, currency: "USD", totalCents: 100_000_00, depositPct: 30, depositDue: "2026-11-01", balanceDue: "2026-12-30", fxRate: 4000, userId: admin.id });

  assert.ok(toolsFor(admin).some((t) => t.name === "proponer_abono_proveedor"));
  assert.ok(!toolsFor(bod).some((t) => ["proponer_abono_proveedor", "cuentas_por_pagar", "proponer_adjuntar_comprobante"].includes(t.name)), "warehouse: no payments");
  assert.ok(!toolsFor(admin, true, false).some((t) => t.name === "proponer_abono_proveedor"), "money switched off");

  const look = await runTool("cuentas_por_pagar", { proveedor: "sinowway " + tag }, ctx());
  assert.equal(look.ok, true, JSON.stringify(look.result));
  const [found] = (look.result as { proveedores: { proveedor_id: number; saldo_usd: string; obligaciones: { costo_id: number }[] }[] }).proveedores;
  assert.equal(found.proveedor_id, sup.id); assert.equal(found.saldo_usd, "US$ 100.000,00");
  assert.deepEqual(found.obligaciones.map((o) => o.costo_id), [dep, bal]);
  console.log("lookup OK");

  /* ── "Abono de 30 mil y 40 mil dólares", with the two receipts ── */
  const two = (more: Record<string, unknown> = {}) => ({ proveedor_id: sup.id, moneda: "USD", contenedor_id: 0, abonos: [
    { valor: 30000, trm: 4050, fecha: "", cuenta_id: 0, referencia: "SW-1", comprobante: 1, ...more },
    { valor: 40000, trm: 4100.5, fecha: "", cuenta_id: 0, referencia: "SW-2", comprobante: 2 },
  ] });
  const files = [img("A"), doc("B")];
  const noTrm = await runTool("proponer_abono_proveedor", two({ trm: 0 }), ctx(files));
  assert.equal(noTrm.ok, false); assert.match(JSON.stringify(noTrm.result), /falta la TRM/);
  const sameFile = await runTool("proponer_abono_proveedor", { ...two(), abonos: [two().abonos[0], { ...two().abonos[1], comprobante: 1 }] }, ctx(files));
  assert.equal(sameFile.ok, false); assert.match(JSON.stringify(sameFile.result), /dos transferencias/);
  const xls = await runTool("proponer_abono_proveedor", two(), ctx([{ mediaId: "MX" + tag, mime: "application/vnd.ms-excel", name: "a.xls", kind: "document" }, doc("B")]));
  assert.equal(xls.ok, false); assert.match(JSON.stringify(xls.result), /no es foto ni PDF/);

  const prep = await runTool("proponer_abono_proveedor", two(), ctx(files));
  assert.equal(prep.ok, true, JSON.stringify(prep.result));
  const summary = (prep.result as { resumen: string }).resumen;
  assert.match(summary, /Abonos a SINOWWAY .*: US\$ 70\.000,00/);
  assert.match(summary, /1\. US\$ 30\.000,00 a TRM \$ 4\.050 = \$\s121\.500\.000.*ref\. SW-1 · comprobante: foto 1/);
  assert.match(summary, /→ US\$ 30\.000,00 a Anticipo 30%/);
  assert.match(summary, /2\. US\$ 40\.000,00 a TRM \$ 4\.100,5.*comprobante: «SWIFT\.pdf»/);
  assert.match(summary, /→ US\$ 40\.000,00 a Saldo 70%/);
  assert.equal(await db.$count(supplierPayments, eq(supplierPayments.supplierId, sup.id)), 0, "nothing saved before «sí»");

  let restore = fakeMedia();
  try {
    const done = await executePending(await pending(), admin);
    assert.equal(done.ok, true, done.text);
    assert.match(done.text, /Abonos a SINOWWAY .* registrados/); assert.match(done.text, /con el comprobante/);
  } finally { restore(); }
  const sps = await db.select().from(supplierPayments).where(eq(supplierPayments.supplierId, sup.id)).orderBy(supplierPayments.id);
  assert.equal(sps.length, 2);
  assert.deepEqual(sps.map((s) => [s.amountCents, s.fxRate, s.reference]), [[30_000_00, 4050, "SW-1"], [40_000_00, 4100.5, "SW-2"]]);
  const proofs = await db.select({ mime: paymentProofs.mime, src: paymentProofs.source, name: paymentProofs.name }).from(paymentProofs).where(inArray(paymentProofs.id, sps.map((s) => s.proofId!)));
  assert.deepEqual(proofs.map((p) => p.mime).sort(), ["application/pdf", "image/jpeg"]);
  assert.ok(proofs.every((p) => p.src === "whatsapp" && p.name.startsWith("Abono SINOWWAY")));
  assert.equal((await savedProofMedia(files.map((f) => f.mediaId))).size, 2, "Sofía stops offering those files");
  const ip = await db.select().from(importPayments).where(and(inArray(importPayments.costId, [dep, bal]), isNull(importPayments.voidedAt))).orderBy(importPayments.id);
  assert.deepEqual(ip.map((p) => [p.costId, p.amountCents, p.copCents]), [[dep, 30_000_00, 121_500_000_00], [bal, 40_000_00, 164_020_000_00]], "each at its own TRM");
  let open = await openItems(sup.id, "USD");
  assert.deepEqual(open.map((o) => [o.costId, o.balance]), [[bal, 30_000_00]]);
  console.log("two transfers with receipts OK");

  /* ── Paying more than owed: the rest is an advance that pays the next invoice ── */
  const over = await runTool("proponer_abono_proveedor", { proveedor_id: sup.id, moneda: "USD", contenedor_id: 0, abonos: [{ valor: 50000, trm: 4000, comprobante: 0 }] }, ctx());
  assert.equal(over.ok, true, JSON.stringify(over.result));
  assert.match((over.result as { resumen: string }).resumen, /US\$ 20\.000,00 queda como saldo a favor del proveedor/);
  assert.match(JSON.stringify(over.result), /sin comprobante/);
  const overDone = await executePending(await pending(), admin);
  assert.equal(overDone.ok, true, overDone.text); assert.match(overDone.text, /US\$ 20\.000,00 de saldo a favor/); assert.match(overDone.text, /próxima factura/);
  assert.equal((await openItems(sup.id, "USD")).length, 0);
  const ship2 = await createShipment({ container: "MSCU" + tag.slice(-7), supplierId: sup.id, userId: admin.id, locationId: loc.id });
  const next = await addCost({ shipmentId: ship2, concept: "mercancia", supplierId: sup.id, currency: "USD", amountCents: 25_000_00, fxRate: 4000, userId: admin.id });
  open = await openItems(sup.id, "USD");
  assert.deepEqual(open.map((o) => [o.costId, o.balance]), [[next, 5_000_00]], "the advance paid the new invoice");
  const [applied] = await db.select().from(importPayments).where(eq(importPayments.costId, next));
  assert.equal(applied.copCents, 80_000_000_00, "at the advance's TRM");
  const pesos = await addCost({ shipmentId: ship2, concept: "flete", supplierId: sup.id, currency: "COP", amountCents: 1_000_000_00, userId: admin.id });
  assert.equal(await db.$count(importPayments, eq(importPayments.costId, pesos)), 0, "dollars never pay a pesos bill");
  console.log("advance OK");

  /* ── Annulling ── */
  await assert.rejects(voidPayment(applied.id, admin.id), /anula la transferencia completa/);
  const third = (await db.select().from(supplierPayments).where(eq(supplierPayments.supplierId, sup.id)).orderBy(desc(supplierPayments.id)).limit(1))[0];
  await voidSupplierPayment(third.id, admin.id);
  open = await openItems(sup.id, "USD");
  assert.deepEqual(open.map((o) => [o.costId, o.balance]).sort(), [[bal, 30_000_00], [next, 25_000_00]].sort(), "what it paid is owed again");
  await assert.rejects(voidSupplierPayment(third.id, admin.id), /ya estaba anulada/);
  const { rows } = await payables({ supplierId: sup.id });
  assert.equal(rows.find((r) => r.id === bal)!.status.balance, 30_000_00);
  console.log("annul OK");

  /* ── Customer payment with its receipt, and a receipt that arrives later ── */
  const custPay = await runTool("proponer_pago", { cliente_id: cust.id, valor: 2_500_000, fecha: "", metodo: "transferencia", cuenta_id: 0, referencia: "T-77", pedido_remision: "", comprobante: 1 }, ctx([img("C")]));
  assert.equal(custPay.ok, true, JSON.stringify(custPay.result));
  assert.match((custPay.result as { resumen: string }).resumen, /comprobante: foto 1/);
  restore = fakeMedia();
  try {
    const d = await executePending(await pending(), admin);
    assert.equal(d.ok, true, d.text); assert.match(d.text, /📎 con comprobante/);
  } finally { restore(); }
  const [p1] = await db.select().from(payments).where(eq(payments.customerId, cust.id));
  assert.ok(p1.proofId, "the payment keeps its receipt");

  const noProof = await runTool("proponer_pago", { cliente_id: cust.id, valor: 100_000, fecha: "", metodo: "efectivo", cuenta_id: 0, referencia: "", pedido_remision: "" }, ctx());
  assert.equal(noProof.ok, true); assert.match((noProof.result as { resumen: string }).resumen, /sin comprobante/);
  assert.equal((await executePending(await pending(), admin)).ok, true);
  const list = await runTool("pagos_registrados", { cliente_id: cust.id, proveedor_id: 0 }, ctx());
  const later = (list.result as { pagos: { pago_id: number; comprobante: boolean }[] }).pagos.find((x) => !x.comprobante)!;
  const att = await runTool("proponer_adjuntar_comprobante", { tipo: "cliente", pago_id: later.pago_id, comprobante: 1 }, ctx([doc("D")]));
  assert.equal(att.ok, true, JSON.stringify(att.result));
  restore = fakeMedia();
  try { assert.equal((await executePending(await pending(), admin)).ok, true); } finally { restore(); }
  const [p2] = await db.select().from(payments).where(eq(payments.id, later.pago_id));
  assert.ok(p2.proofId);

  // A "photo" that is not one: nothing is saved.
  const bad = await runTool("proponer_adjuntar_comprobante", { tipo: "proveedor", pago_id: sps[0].id, comprobante: 1 }, ctx([{ mediaId: `MEDIAE${tag}X`, mime: "image/jpeg", name: null, kind: "image" }]));
  assert.equal(bad.ok, true);
  restore = fakeMedia();
  try {
    const r = await executePending(await pending(), admin);
    assert.equal(r.ok, false); assert.match(r.text, /foto .* PDF/);
  } finally { restore(); }
  const [still] = await db.select().from(supplierPayments).where(eq(supplierPayments.id, sps[0].id));
  assert.equal(still.proofId, sps[0].proofId, "the old receipt stays");
  const transfers = await runTool("pagos_registrados", { cliente_id: 0, proveedor_id: sup.id }, ctx());
  assert.equal((transfers.result as { transferencias: unknown[] }).transferencias.length, 2, "annulled ones are not listed");
  console.log("customer receipts OK");
  console.log("payments with proof OK");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });

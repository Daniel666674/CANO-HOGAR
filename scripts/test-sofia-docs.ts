// Sofía sends documents and drafts: PDFs by WhatsApp, collection messages to forward, sales for a period,
// Monday's week in the morning summary and the monthly report on the first working day. Local database, fake model.
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { assistantEvents, assistantNotices, customers, locations, orders, products, reminders, users } from "../src/db/schema";
import { createOrder, dispatchOrder, registerPayment } from "../src/lib/sales";
import { recordMovement } from "../src/lib/inventory";
import { runTool, toolsFor, type Outgoing, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import { buildDigest, deliver, isMonday, isReportDay, splitDocs, takeQueued, type Sender } from "../src/lib/sofia/notices";
import { handleIncoming, type ModelClient } from "../src/lib/sofia/agent";
import { addDays, lastWeeks, monthReport, periodStats, previousMonth } from "../src/lib/owner-report";
import { monthReportPdf } from "../src/lib/documents";
import { getAllSettings } from "../src/lib/settings";
import { todayISO } from "../src/lib/format";
import { hashPassword } from "../src/lib/password";
import type Anthropic from "@anthropic-ai/sdk";

process.env.APP_URL = "https://app.test"; // links in collection messages (outside a request there is no host header)

const isPdf = (b: Uint8Array) => Buffer.from(b.slice(0, 5)).toString() === "%PDF-";

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "DOC" + tag }).returning();
  const mk = async (role: "admin" | "bodega" | "vendedor", n = "") => {
    const [u] = await db.insert(users).values({ name: `${role}${n} DOC`, username: role.slice(0, 2) + n + "d" + tag, role, locationId: role === "bodega" ? loc.id : null, passwordHash: hashPassword("x12345678") }).returning();
    return { id: u.id, name: u.name, role: u.role, locationId: u.locationId, enabled: true } as SofiaUser;
  };
  const admin = await mk("admin"), bod = await mk("bodega"), ven = await mk("vendedor"), ven2 = await mk("vendedor", "2");
  const [p] = await db.insert(products).values({ sku: "DOC-" + tag, name: "Toalla Doc " + tag, unit: "und", costCents: 1_000_000, priceCents: 2_500_000 }).returning();
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 200, unitCostCents: 1_000_000 });
  const [cust] = await db.insert(customers).values({ name: "Almacén Doc " + tag, nit: "901" + tag, creditDays: 30, phone: "300 123 " + tag.slice(-4), contact: "Marta Ruiz", sellerId: ven.id }).returning();

  // An order by the seller, dispatched, then moved to last week and made overdue.
  const order = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: p.id, qty: 10 }], userId: ven.id, allowPrices: false });
  const orderIdNum = typeof order === "number" ? order : (order as { id: number }).id;
  await dispatchOrder({ orderId: orderIdNum, userId: admin.id });
  const w = lastWeeks();
  await db.update(orders).set({ dispatchedAt: new Date(w.from + "T15:00:00Z"), dueDate: addDays(todayISO(), -12) }).where(eq(orders.id, orderIdNum));
  const [o] = await db.select().from(orders).where(eq(orders.id, orderIdNum));
  assert.ok(o.remisionNumber, "dispatched");

  const ctx = (user: SofiaUser, dryRun = false): ToolCtx => ({ user, conv: "doc" + tag + user.id, runId: crypto.randomUUID(), dryRun, outbox: [] });

  /* ── enviar_documento ── */
  const names = (u: SofiaUser) => toolsFor(u).map((t) => t.name);
  assert.ok(names(admin).includes("enviar_documento") && names(admin).includes("preparar_cobros") && names(admin).includes("ventas_periodo"));
  assert.ok(names(bod).includes("enviar_documento") && !names(bod).includes("preparar_cobros") && !names(bod).includes("ventas_periodo"), "bodega: documents, no money");

  const cA = ctx(admin);
  const rem = await runTool("enviar_documento", { tipo: "remision", numero: `PED-${orderIdNum}` }, cA);
  assert.equal(rem.ok, true, JSON.stringify(rem.result));
  assert.equal(cA.outbox!.length, 1);
  const doc = cA.outbox![0] as Extract<Outgoing, { type: "doc" }>;
  assert.equal(doc.type, "doc"); assert.ok(isPdf(doc.bytes)); assert.match(doc.name, /^REM-\d+\.pdf$/);

  const cB = ctx(bod);
  assert.equal((await runTool("enviar_documento", { tipo: "remision", numero: String(orderIdNum) }, cB)).ok, true, "bodega gets the remisión");
  assert.equal((await runTool("enviar_documento", { tipo: "estado_cuenta", cliente_id: cust.id }, cB)).ok, false, "bodega: no statements");
  assert.equal((await runTool("enviar_documento", { tipo: "informe_mes" }, ctx(ven))).ok, false, "seller: no monthly report");
  assert.equal((await runTool("enviar_documento", { tipo: "pedido", numero: String(orderIdNum) }, ctx(ven2))).ok, false, "another seller's order");
  const stV = ctx(ven);
  assert.equal((await runTool("enviar_documento", { tipo: "estado_cuenta", cliente_id: cust.id }, stV)).ok, true, "seller: statement of their overdue customer");
  assert.equal((await runTool("enviar_documento", { tipo: "estado_cuenta", cliente_id: cust.id }, ctx(ven2))).ok, false);
  const bad = await runTool("enviar_documento", { tipo: "informe_mes", mes: "2026-13" }, ctx(admin));
  assert.equal(bad.ok, false);

  const cR = ctx(admin);
  const rep = await runTool("enviar_documento", { tipo: "informe_mes", mes: w.from.slice(0, 7) }, cR);
  assert.equal(rep.ok, true, JSON.stringify(rep.result));
  const repDoc = cR.outbox![0] as Extract<Outgoing, { type: "doc" }>;
  assert.ok(isPdf(repDoc.bytes) && repDoc.bytes.length > 3000); assert.match(repDoc.name, /^Informe /);
  const mr = await monthReport(w.from.slice(0, 7));
  assert.ok(mr.cur.sales >= 25_000_000, "the order counts in its month");
  assert.ok(mr.sellers.some((s) => s.name === ven.name), "the seller shows in the month");
  console.log("documents OK");

  /* ── preparar_cobros ── */
  const before = (await db.select().from(reminders).where(eq(reminders.customerId, cust.id))).length;
  const dry = ctx(admin, true);
  const r1 = await runTool("preparar_cobros", { cliente_id: cust.id }, dry);
  assert.equal(r1.ok, true, JSON.stringify(r1.result));
  const res1 = r1.result as { mensajes: number; clientes: { abrir_chat: string; debe: string }[] };
  assert.equal(res1.mensajes, 1);
  assert.match(res1.clientes[0].abrir_chat, /^https:\/\/wa\.me\/57300123\d{4}$/);
  const draft = dry.outbox![0] as Extract<Outgoing, { type: "text" }>;
  assert.equal(draft.type, "text");
  assert.match(draft.body, /Hola Marta/); assert.match(draft.body, /vencida hace 12 días/); assert.match(draft.body, /https:\/\/app\.test\/d\//);
  assert.equal((await db.select().from(reminders).where(eq(reminders.customerId, cust.id))).length, before, "test mode records nothing");
  await runTool("preparar_cobros", { cliente_id: cust.id }, ctx(admin));
  assert.equal((await db.select().from(reminders).where(eq(reminders.customerId, cust.id))).length, before + 1, "recorded like the app's «Recordar»");
  const mine = ctx(ven);
  const rv = await runTool("preparar_cobros", { maximo: 10 }, mine);
  assert.ok((rv.result as { clientes: { cliente: string }[] }).clientes.some((c) => c.cliente === cust.name), "seller: their customer");
  const other = await runTool("preparar_cobros", { cliente_id: cust.id }, ctx(ven2));
  assert.equal(other.ok, false, "seller: not someone else's customer");
  assert.equal((await runTool("preparar_cobros", {}, ctx(bod))).ok, false);
  console.log("collections OK");

  /* ── ventas_periodo ── */
  const vp = await runTool("ventas_periodo", { desde: w.from, hasta: w.to }, ctx(admin));
  assert.equal(vp.ok, true, JSON.stringify(vp.result));
  const vr = vp.result as { pedidos: number; mejores_clientes: { cliente: string }[]; margen_pct?: number };
  assert.ok(vr.pedidos >= 1 && vr.mejores_clientes.length >= 1);
  const vs = (await runTool("ventas_periodo", { desde: w.from, hasta: w.to }, ctx(ven))).result as typeof vr;
  assert.deepEqual(vs.mejores_clientes.map((c) => c.cliente), [cust.name], "seller: their customer");
  const vv = (await runTool("ventas_periodo", { desde: w.from, hasta: w.to }, ctx(ven2))).result as { pedidos: number; margen_pct?: number };
  assert.equal(vv.pedidos, 0, "seller: only their own sales"); assert.equal(vv.margen_pct, undefined, "seller: no margin");
  assert.equal((await runTool("ventas_periodo", { desde: "ayer" }, ctx(admin))).ok, false);
  const ps = await periodStats(w.from, w.to, ven.id);
  assert.ok(ps.sales >= 25_000_000 && ps.orders >= 1);
  console.log("sales by period OK");

  /* ── Monday: the week; first working day: the monthly report ── */
  const monday = new Date("2026-12-14T12:00:00Z"), friday = new Date("2026-12-11T12:00:00Z");
  assert.equal(isMonday(monday), true); assert.equal(isMonday(friday), false);
  assert.equal(isReportDay(new Date("2026-12-01T12:00:00Z")), true);
  assert.equal(isReportDay(new Date("2026-11-02T12:00:00Z")), true, "Nov 1 2026 is a Sunday: the 2nd");
  assert.equal(isReportDay(new Date("2026-12-02T12:00:00Z")), false);
  assert.equal(previousMonth("2026-01-01"), "2025-12");
  const thisMonday = new Date(addDays(w.to, 1) + "T12:00:00Z"); // the Monday after "last week"
  const dgA = await buildDigest({ ...admin, phone: null }, { now: thisMonday });
  assert.match(dgA.body, /La semana pasada/); assert.match(dgA.body, /Mejores clientes: /); assert.match(dgA.body, /Despachado: \*\$/);
  const dgV = await buildDigest({ ...ven, phone: null }, { now: thisMonday });
  assert.match(dgV.body, /Te despacharon/);
  const dgB = await buildDigest({ ...bod, phone: null }, { now: thisMonday });
  assert.doesNotMatch(dgB.body, /La semana pasada/, "bodega: no sales");
  const first = new Date("2026-12-01T12:00:00Z");
  const dgM = await buildDigest({ ...admin, phone: null }, { now: first });
  assert.deepEqual(dgM.docs, [{ kind: "informe_mes", ym: "2026-11" }]); assert.match(dgM.body, /informe del mes en PDF/);
  assert.ok(dgM.count >= 1, "the report is news by itself");
  assert.equal((await buildDigest({ ...ven, phone: null }, { now: first })).docs, undefined, "report only for admins");
  assert.equal((await buildDigest({ ...admin, phone: null }, { now: first, noDocs: true })).docs, undefined);

  // Delivery: inside the 24 hours the PDF goes right after the text; outside, it waits as a marker.
  const phA = "57311" + tag.slice(-7);
  await db.update(users).set({ phone: phA }).where(eq(users.id, admin.id));
  const sent: { kind: string; name?: string; body?: string }[] = [];
  const fake: Sender = {
    text: async (_to, body) => { sent.push({ kind: "texto", body }); },
    template: async () => { sent.push({ kind: "plantilla" }); },
    doc: async (_to, bytes, name) => { assert.ok(isPdf(bytes)); sent.push({ kind: "doc", name }); },
  };
  const s0 = await getAllSettings();
  const out = await deliver({ ...admin, phone: phA }, "resumen", dgM, s0, fake);
  assert.equal(out.status, "queued");
  const [row] = await db.select().from(assistantNotices).where(eq(assistantNotices.id, out.id!));
  assert.match(row.body, /\[\[doc:informe_mes:2026-11\]\]/);
  const split = splitDocs(row.body);
  assert.deepEqual(split.docs, [{ kind: "informe_mes", ym: "2026-11" }]); assert.doesNotMatch(split.text, /\[\[/);
  // She answers "ver": the text, then the PDF.
  const got: string[] = [], docs: string[] = [];
  const seen = await handleIncoming({ conv: phA, channel: "whatsapp", user: admin, text: "ver", waId: "v" + tag, send: async (t) => { got.push(t); }, sendDoc: async (_b, n) => { docs.push(n); } });
  assert.doesNotMatch(seen ?? "", /\[\[/); assert.equal(got.length, 1); assert.doesNotMatch(got[0], /\[\[/);
  assert.deepEqual(docs, ["Informe noviembre de 2026.pdf"]);
  assert.deepEqual(await takeQueued(admin.id), []);
  sent.length = 0;
  const inside = await deliver({ ...admin, phone: phA }, "resumen", dgM, s0, fake);
  assert.equal(inside.status, "sent");
  assert.deepEqual(sent.map((x) => x.kind), ["texto", "doc"], "text first, then the PDF");
  console.log("week and monthly report OK");

  /* ── Through the agent: a tool's PDF and drafts go out after the answer ── */
  const steps = [
    () => [{ type: "tool_use", name: "enviar_documento", input: { tipo: "remision", numero: String(orderIdNum) } }, { type: "tool_use", name: "preparar_cobros", input: { cliente_id: cust.id } }],
    () => [{ type: "text", text: "Te mando la remisión y el mensaje de cobro 👇" }],
  ];
  let i = 0;
  const model: ModelClient = async () => {
    const blocks = steps[i++]() as ({ type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> })[];
    return {
      id: "fake", type: "message", role: "assistant", model: "fake", container: null, context_management: null, stop_sequence: null, diagnostics: null, stop_details: null,
      stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as never,
      content: blocks.map((b, k) => b.type === "text" ? { type: "text", text: b.text, citations: null } : { type: "tool_use", id: `tu${k}${tag}`, name: b.name, input: b.input }) as never,
    } as Anthropic.Beta.Messages.BetaMessage;
  };
  const order2: string[] = [];
  const conv = "57312" + tag.slice(-7);
  await handleIncoming({ conv, channel: "whatsapp", user: admin, text: "mándame la remisión y cóbrale", waId: "a" + tag, model,
    send: async (t) => { order2.push("texto:" + t.slice(0, 20)); }, sendDoc: async (_b, n) => { order2.push("doc:" + n); } });
  assert.equal(order2.length, 3, order2.join(" | "));
  assert.match(order2[0], /^texto:Te mando la remisi/); assert.match(order2[1], /^doc:REM-/); assert.match(order2[2], /^texto:Hola Marta/);
  const evs = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, conv), eq(assistantEvents.type, "out")));
  assert.ok(evs.some((e) => (e.data as { documento?: string } | null)?.documento?.startsWith("REM-")), "the PDF shows in the conversation log");
  console.log("agent sends documents and drafts OK");

  // The report renders on an empty month too.
  assert.ok(isPdf((await monthReportPdf("2001-01")).bytes));
}

main().then(async () => { console.log("sofia documents OK"); await sql.end(); }).catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

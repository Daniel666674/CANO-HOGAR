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
import { createShipment, getShipment } from "../src/lib/imports";
import { addShipmentFile, DOC, DOCX, listShipmentFiles, sniff, XLS, XLSX } from "../src/lib/shipment-files";
import { executePending } from "../src/lib/sofia/tools";
import { parseWebhook } from "../src/lib/sofia/whatsapp";
import { assistantPending, shipmentFiles } from "../src/db/schema";
import { desc } from "drizzle-orm";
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
  assert.deepEqual(dgM.docs, [{ kind: "informe_mes", ym: "2026-11" }, { kind: "valor_sofia", ym: "2026-11" }]); assert.match(dgM.body, /informe del mes y lo que hice por el equipo, en PDF/);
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
  assert.deepEqual(split.docs, [{ kind: "informe_mes", ym: "2026-11" }, { kind: "valor_sofia", ym: "2026-11" }]); assert.doesNotMatch(split.text, /\[\[/);
  // She answers "ver": the text, then the PDF.
  const got: string[] = [], docs: string[] = [];
  const seen = await handleIncoming({ conv: phA, channel: "whatsapp", user: admin, text: "ver", waId: "v" + tag, send: async (t) => { got.push(t); }, sendDoc: async (_b, n) => { docs.push(n); } });
  assert.doesNotMatch(seen ?? "", /\[\[/); assert.equal(got.length, 1); assert.doesNotMatch(got[0], /\[\[/);
  assert.deepEqual(docs, ["Informe noviembre de 2026.pdf", "Lo que Sofia hizo en noviembre de 2026.pdf"]);
  assert.deepEqual(await takeQueued(admin.id), []);
  sent.length = 0;
  const inside = await deliver({ ...admin, phone: phA }, "resumen", dgM, s0, fake);
  assert.equal(inside.status, "sent");
  assert.deepEqual(sent.map((x) => x.kind), ["texto", "doc", "doc"], "text first, then the PDFs");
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

  /* ── Container documents: files in the app, Sofía sends them and saves what she is forwarded ── */
  const pdf = (n: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(n, 32), Buffer.from("\n%%EOF")]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
  assert.equal(sniff(pdf(10)), "application/pdf"); assert.equal(sniff(jpg), "image/jpeg"); assert.equal(sniff(Buffer.from("hola, no soy un archivo")), null);
  // Word and Excel: recognized by content, not by name; with macros, refused.
  const zip = (...names: string[]) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26), ...names.map((n) => Buffer.from(n + "\0")), Buffer.alloc(40, 7)]);
  const ole = (...streams: string[]) => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504), ...streams.map((n) => Buffer.from(n, "utf16le"))]);
  const docx = zip("[Content_Types].xml", "word/document.xml"), xlsx = zip("[Content_Types].xml", "xl/workbook.xml");
  assert.equal(sniff(docx), DOCX); assert.equal(sniff(xlsx), XLSX);
  assert.equal(sniff(ole("Root Entry", "WordDocument")), DOC); assert.equal(sniff(ole("Root Entry", "Workbook")), XLS);
  assert.equal(sniff(zip("xl/workbook.xml", "xl/vbaProject.bin")), null, "xlsm with macros");
  assert.equal(sniff(ole("WordDocument", "Macros", "_VBA_PROJECT")), null, "doc with macros");
  assert.equal(sniff(zip("mimetype", "content.xml")), null, "other zip files");
  const cont = "TGHU " + tag.slice(-7);
  const shipId = await createShipment({ container: cont, blNumber: "BL" + tag, userId: admin.id, locationId: loc.id });
  const sh = (await getShipment(shipId))!;
  const bl = sh.docs.find((d) => d.kind === "bl")!;
  await assert.rejects(addShipmentFile({ shipmentId: shipId, docId: bl.id, name: "x.txt", data: Buffer.from("texto plano cualquiera"), userId: admin.id }), /Solo se pueden guardar PDF, fotos/);
  const up = await addShipmentFile({ shipmentId: shipId, docId: bl.id, name: "bl escaneado.PDF", data: pdf(500), userId: admin.id });
  assert.equal(up.name, "bl escaneado.pdf"); assert.equal(up.marked, true);
  assert.ok((await getShipment(shipId))!.docs.find((d) => d.id === bl.id)!.receivedOn, "uploading the file marks the document received");
  await addShipmentFile({ shipmentId: shipId, name: null, data: jpg, userId: admin.id });
  assert.equal((await listShipmentFiles(shipId)).length, 2);
  await assert.rejects(addShipmentFile({ shipmentId: shipId, name: "macros.xlsm", data: zip("xl/workbook.xml", "xl/vbaProject.bin"), userId: admin.id }), /sin macros/);

  assert.ok(!names(ven).includes("documentos_contenedor"), "sellers: no import documents");
  const cd = ctx(bod);
  const r0 = await runTool("documentos_contenedor", { contenedor: cont.replace(" ", ""), documento: "BL", enviar: true }, cd);
  assert.equal(r0.ok, true, JSON.stringify(r0.result));
  assert.equal(cd.outbox!.length, 1, "only the BL");
  const sentDoc = cd.outbox![0] as Extract<Outgoing, { type: "doc" }>;
  assert.equal(sentDoc.mime, "application/pdf"); assert.equal(sentDoc.name, "bl escaneado.pdf"); assert.match(sentDoc.caption ?? "", new RegExp(cont));
  const all = ctx(admin);
  await runTool("documentos_contenedor", { contenedor_id: shipId, enviar: true }, all);
  assert.equal(all.outbox!.length, 2, "everything, the photo too");
  assert.equal((all.outbox![1] as Extract<Outgoing, { type: "doc" }>).mime, "image/jpeg");
  const look = (await runTool("documentos_contenedor", { contenedor_id: shipId }, ctx(admin))).result as { documentos: { documento: string; archivos: string[] }[] };
  assert.equal(look.documentos.find((d) => /BL/.test(d.documento))!.archivos.length, 1);
  assert.equal((await runTool("documentos_contenedor", { contenedor: "NOEXISTE999" }, ctx(admin))).ok, false);

  // Someone forwards the declaración de importación to Sofía and asks her to save it.
  const noFile = await runTool("proponer_guardar_documento", { contenedor_id: shipId, documento_id: 0 }, ctx(bod));
  assert.equal(noFile.ok, false, "nothing was sent");
  const wa = parseWebhook({ entry: [{ changes: [{ value: { contacts: [], messages: [{ id: "d1", from: "573000000000", type: "document", document: { id: "MEDIA1", mime_type: "application/pdf", filename: "DIM 482.pdf", caption: "la declaración" } }] } }] }] });
  assert.deepEqual(wa[0].media, { id: "MEDIA1", mime: "application/pdf", filename: "DIM 482.pdf" }); assert.equal(wa[0].text, "la declaración");
  const convW = "57313" + tag.slice(-7);
  const [blFresh] = (await getShipment(shipId))!.docs.filter((d) => d.kind === "packing"); // still pending
  const steps2 = [
    () => [{ type: "text", text: "Recibí 4 archivos 👍 ¿En qué contenedor los guardo?" }],
    () => [{ type: "tool_use", name: "proponer_guardar_documento", input: { contenedor_id: shipId, archivos: [
      { archivo: 1, documento_id: blFresh.id }, { archivo: 2, nuevo_documento: "Póliza de seguro" }, { archivo: 4, nuevo_documento: "certificado de ORIGEN", nombre: "Certificado de origen" },
      { archivo: 3, nuevo_documento: "Liquidación de aduana" },
    ] } }],
    () => [{ type: "text", text: "Lo dejo listo." }],
  ];
  let j = 0;
  const model2: ModelClient = async () => {
    const blocks = steps2[j++]() as ({ type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> })[];
    return {
      id: "fake", type: "message", role: "assistant", model: "fake", container: null, context_management: null, stop_sequence: null, diagnostics: null, stop_details: null,
      stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as never,
      content: blocks.map((b, k) => b.type === "text" ? { type: "text", text: b.text, citations: null } : { type: "tool_use", id: `tw${k}${tag}`, name: b.name, input: b.input }) as never,
    } as Anthropic.Beta.Messages.BetaMessage;
  };
  const seenReq: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const spy: ModelClient = async (req) => { seenReq.push(structuredClone(req)); return model2(req); };
  // Three files forwarded together, no words: only the last one answers (the first two arrive in the same webhook call).
  const said: string[] = [];
  const send = async (t: string) => { said.push(t); };
  const fileMsg = (n: number, att: { mediaId: string; mime: string; name: string | null; kind: "image" | "document" }, more: boolean) =>
    handleIncoming({ conv: convW, channel: "whatsapp", user: bod, text: att.kind === "image" ? "[foto]" : `[documento: ${att.name}]`, waId: `f${n}` + tag, model: spy, send,
      ...(att.kind === "document" ? { pdfs: [{ data: pdf(20).toString("base64") }] } : {}), attachment: att, burst: true, moreComing: more });
  const t0 = Date.now();
  // Same webhook call: processed in order, the first two know more are coming.
  await fileMsg(1, { mediaId: "MEDIA1" + tag, mime: "application/pdf", name: "PL 482.pdf", kind: "document" }, true);
  await fileMsg(2, { mediaId: "MEDIA2" + tag, mime: "image/jpeg", name: null, kind: "image" }, true);
  await fileMsg(4, { mediaId: "MEDIA4" + tag, mime: XLSX, name: "Liquidación aduana.xlsx", kind: "document" }, true);
  await fileMsg(3, { mediaId: "MEDIA3" + tag, mime: "application/pdf", name: "CO 482.pdf", kind: "document" }, false);
  assert.ok(Date.now() - t0 >= 4500, "the last file waits a moment for more");
  assert.equal(said.length, 1, "one answer for the three files: " + said.join(" | "));
  assert.equal(seenReq.length, 1);
  const firstUser = seenReq[0].messages[seenReq[0].messages.length - 1].content as { type: string }[];
  assert.deepEqual(firstUser.map((b) => b.type), ["document", "text"], "the model reads the last PDF");
  const sys = JSON.stringify(seenReq[0].system);
  assert.match(sys, /1\. PDF «PL 482\.pdf».*2\. foto.*3\. Excel «Liquidación aduana\.xlsx».*4\. PDF «CO 482\.pdf»/, "she knows the four files, oldest first");
  // Next message: where to save them.
  const reply2 = await handleIncoming({ conv: convW, channel: "whatsapp", user: bod, text: `guárdalos en el contenedor ${cont}`, waId: "w4" + tag, model: model2 });
  assert.match(reply2 ?? "", /¿Confirmo\?/);
  assert.match(reply2 ?? "", /Guardar 4 archivos/); assert.match(reply2 ?? "", /documento nuevo «Póliza de seguro»/);
  const [pend] = await db.select().from(assistantPending).where(eq(assistantPending.conv, convW)).orderBy(desc(assistantPending.id)).limit(1);
  assert.equal(pend.kind, "guardar_documento"); assert.equal((pend.payload as { items: unknown[] }).items.length, 4);
  // «sí»: downloaded from WhatsApp (faked here) and saved.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL) => {
    const u = String(url);
    if (u === "https://media.test/MEDIA2" + tag) return new Response(new Uint8Array(jpg));
    if (u === "https://media.test/MEDIA4" + tag) return new Response(new Uint8Array(xlsx));
    if (u.startsWith("https://media.test/")) return new Response(new Uint8Array(pdf(500)));
    const m = u.match(/\/(MEDIA\d\w*)$/);
    if (m) return new Response(JSON.stringify({ url: `https://media.test/${m[1]}`, mime_type: "x", file_size: 600 }));
    throw new Error("unexpected fetch " + u);
  }) as typeof fetch;
  try {
    const done = await executePending(pend, bod);
    assert.equal(done.ok, true, done.text); assert.match(done.text, /Guardé 4 archivos/); assert.match(done.text, /«Liquidación aduana\.xlsx» como Liquidación de aduana/);
    assert.match(done.text, /«Certificado de origen\.pdf» como certificado de ORIGEN/);
  } finally { globalThis.fetch = realFetch; }
  const saved = await db.select().from(shipmentFiles).where(and(eq(shipmentFiles.shipmentId, shipId), eq(shipmentFiles.source, "whatsapp")));
  assert.equal(saved.length, 4); assert.equal(saved.find((f) => f.name.endsWith(".xlsx"))!.mime, XLSX); assert.ok(saved.every((f) => f.createdBy === bod.id && f.waMediaId));
  const after = (await getShipment(shipId))!;
  assert.ok(after.docs.find((d) => d.id === blFresh.id)!.receivedOn, "the packing list is now received");
  assert.ok(after.docs.some((d) => d.label === "Póliza de seguro" && d.receivedOn), "new document created and received");
  // Asking for one of the new documents sends just that one.
  const back = ctx(bod);
  await runTool("documentos_contenedor", { contenedor_id: shipId, documento: "certificado origen", enviar: true }, back);
  assert.equal(back.outbox!.length, 1); assert.equal((back.outbox![0] as Extract<Outgoing, { type: "doc" }>).name, "Certificado de origen.pdf");
  const backX = ctx(bod);
  await runTool("documentos_contenedor", { contenedor_id: shipId, documento: "liquidacion", enviar: true }, backX);
  assert.equal(backX.outbox!.length, 1); assert.equal((backX.outbox![0] as Extract<Outgoing, { type: "doc" }>).mime, XLSX, "Excel goes back as Excel");
  // Saved files are not offered again.
  j = 0; seenReq.length = 0;
  await handleIncoming({ conv: convW, channel: "whatsapp", user: bod, text: "gracias", waId: "w5" + tag, model: spy });
  assert.doesNotMatch(JSON.stringify(seenReq[0].system), /aún no están guardados/);
  console.log("container documents OK");

  // The report renders on an empty month too.
  assert.ok(isPdf((await monthReportPdf("2001-01")).bytes));
}

main().then(async () => { console.log("sofia documents OK"); await sql.end(); }).catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

// Sofía, more: supplier invoice → container lines, reminders and watches, and the monthly value report.
// Runs against the local database; everything it creates carries a unique tag.
import assert from "node:assert/strict";
import { and, desc, eq } from "drizzle-orm";
import type Anthropic from "@anthropic-ai/sdk";
import { sql } from "drizzle-orm";
import { db } from "../src/db";
import { assistantPending, locations, products, shipmentLines, users } from "../src/db/schema";
import { recordMovement } from "../src/lib/inventory";
import { executePending, runTool, toolsFor, type SofiaUser, type ToolCtx } from "../src/lib/sofia/tools";
import { handleIncoming, type ModelClient } from "../src/lib/sofia/agent";
import { hashPassword } from "../src/lib/password";
import { createShipment, getShipment } from "../src/lib/imports";
import { addShipmentFile } from "../src/lib/shipment-files";
import { bogota, runWatches } from "../src/lib/sofia/watches";
import type { Sender } from "../src/lib/sofia/notices";
import { assistantEvents, shipments, sofiaWatches } from "../src/db/schema";
import { humanLine, humanRows, valueHeadline, valueReport } from "../src/lib/sofia/value";
import { valueReportPdf } from "../src/lib/documents";
import { money } from "../src/lib/format";

const pdf = (n: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(n, 32), Buffer.from("\n%%EOF")]);

/** A fake model that plays a script of turns and records every request. */
function scripted(steps: (() => ({ type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> })[])[], seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[], tag: string): ModelClient {
  let j = 0;
  return async (req) => {
    seen.push(structuredClone(req));
    const blocks = steps[Math.min(j++, steps.length - 1)]();
    return {
      id: "fake", type: "message", role: "assistant", model: "fake", container: null, context_management: null, stop_sequence: null, diagnostics: null, stop_details: null,
      stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as never,
      content: blocks.map((b, k) => b.type === "text" ? { type: "text", text: b.text, citations: null } : { type: "tool_use", id: `t${j}${k}${tag}`, name: b.name, input: b.input }) as never,
    } as Anthropic.Beta.Messages.BetaMessage;
  };
}

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "PLUS" + tag }).returning();
  const mk = async (role: "admin" | "bodega" | "vendedor") => {
    const [u] = await db.insert(users).values({ name: `${role} PLUS`, username: role.slice(0, 2) + "p" + tag, role, locationId: role === "bodega" ? loc.id : null, passwordHash: hashPassword("x12345678"), phone: "57320" + tag.slice(-7) + role.length }).returning();
    return { id: u.id, name: u.name, role: u.role, locationId: u.locationId, enabled: true } as SofiaUser;
  };
  const admin = await mk("admin"), bod = await mk("bodega"), ven = await mk("vendedor");
  const ctx = (user: SofiaUser): ToolCtx => ({ user, conv: "plus" + tag + user.id, runId: crypto.randomUUID(), dryRun: false, outbox: [] });
  const names = (u: SofiaUser) => toolsFor(u).map((t) => t.name);

  /* ── Supplier invoice → container lines ── */
  const [toalla] = await db.insert(products).values({ sku: "TOA-" + tag, name: `Toalla Playa Rayas ${tag}`, unit: "und", costCents: 900_000 }).returning();
  const [cobija] = await db.insert(products).values({ sku: "COB-" + tag, name: `Cobija Burbuja Gris ${tag}`, unit: "und", barcode: "77" + tag }).returning();
  const [tela] = await db.insert(products).values({ sku: "TEL-" + tag, name: `Tela Polar Azul ${tag}`, unit: "m" }).returning();
  const shipId = await createShipment({ container: "MSKU " + tag.slice(-7), blNumber: "BLP" + tag, userId: admin.id, locationId: loc.id });
  assert.ok(names(bod).includes("proponer_lineas_contenedor") && names(bod).includes("leer_archivo"));
  assert.ok(!names(ven).includes("proponer_lineas_contenedor"), "sellers: no imports");

  // The toalla is already on the container (loaded by hand): the invoice updates it instead of adding it twice.
  await db.insert(shipmentLines).values({ shipmentId: shipId, productId: toalla.id, qtyExpected: 50, unitCostCents: 900_000 });
  const lines = [
    { referencia: "toa-" + tag, descripcion: "BEACH TOWEL STRIPES", cantidad: 1200, precio_usd: 2.35 },     // by reference, case-insensitive
    { referencia: "77" + tag, descripcion: "FLEECE BLANKET", cantidad: 800, precio_usd: 4.1 },           // by barcode
    { referencia: "", descripcion: `tela polar azul ${tag}`, cantidad: 350.5, precio_usd: 1.2 },         // by name (meters: decimals ok)
    { referencia: "NEW-" + tag, descripcion: "Cortina Blackout Beige " + tag, cantidad: 300, precio_usd: 3 },    // not in the catalog
    { referencia: "", descripcion: "BEACH TOWEL STRIPES", cantidad: 0, precio_usd: 2.35 },               // bad quantity
  ];
  const total = 1200 * 2.35 + 800 * 4.1 + 350.5 * 1.2;
  const cA = ctx(admin);
  const r1 = await runTool("proponer_lineas_contenedor", { contenedor_id: shipId, lineas: lines, total_usd: total + 900, crear_faltantes: false }, cA);
  assert.equal(r1.ok, true, JSON.stringify(r1.result));
  const out1 = r1.result as { resumen: string; sin_producto?: { referencia: string }[]; problemas?: string[] };
  assert.match(out1.resumen, /Cargar al contenedor MSKU \d+ 3 productos/);
  assert.match(out1.resumen, /ya estaba: 50 und/, "the existing line is shown as an update");
  assert.match(out1.resumen, /No se cargan.*NEW-/);
  assert.match(out1.resumen, /La suma da .* y la factura dice/, "total mismatch warned");
  assert.equal(out1.sin_producto?.[0].referencia, "NEW-" + tag);
  assert.equal(out1.problemas?.length, 1);

  // Again, now creating what is missing and with the right total.
  const r2 = await runTool("proponer_lineas_contenedor", { contenedor_id: shipId, lineas: lines.slice(0, 4), total_usd: total + 900, crear_faltantes: true }, cA);
  assert.equal(r2.ok, true);
  const res2 = (r2.result as { resumen: string }).resumen;
  assert.match(res2, /4 productos por US\$ 7\.\d{3},\d{2}/); assert.doesNotMatch(res2, /La suma da/); assert.match(res2, /Productos nuevos que se crean \(1\)/);
  const [pend] = await db.select().from(assistantPending).where(eq(assistantPending.conv, cA.conv)).orderBy(desc(assistantPending.id)).limit(1);
  assert.equal(pend.kind, "lineas_contenedor");
  const done = await executePending(pend, admin);
  assert.equal(done.ok, true, done.text); assert.match(done.text, /2 productos nuevos en el contenedor, 1 actualizado, 1 creado en el catálogo/);
  const sh = (await getShipment(shipId))!;
  assert.equal(sh.lines.length, 4);
  const byProd = new Map(sh.lines.map((l) => [l.productId, l]));
  assert.equal(Number(byProd.get(toalla.id)!.qtyExpected), 1200, "updated, not duplicated");
  assert.equal(Number(byProd.get(toalla.id)!.unitPriceUsd), 2.35);
  assert.equal(Number(byProd.get(tela.id)!.qtyExpected), 350.5);
  assert.ok(sh.lines.some((l) => l.sku === "NEW-" + tag && Number(l.qtyExpected) === 300), "new product created and loaded");

  // Warehouse staff: quantities yes, dollar prices no (and nothing gets created).
  const shipB = await createShipment({ container: "TGBU " + tag.slice(-7), userId: admin.id, locationId: loc.id });
  const cB = ctx(bod);
  const rb = await runTool("proponer_lineas_contenedor", { contenedor_id: shipB, lineas: [lines[1], lines[3]], total_usd: 0, crear_faltantes: true }, cB);
  assert.equal(rb.ok, true);
  assert.doesNotMatch((rb.result as { resumen: string }).resumen, /US\$/, "no prices for bodega");
  const [pb] = await db.select().from(assistantPending).where(eq(assistantPending.conv, cB.conv)).orderBy(desc(assistantPending.id)).limit(1);
  assert.equal((await executePending(pb, bod)).ok, true);
  const shB = (await getShipment(shipB))!;
  assert.equal(shB.lines.length, 2, "the product the admin created is found now"); assert.ok(shB.lines.every((l) => l.unitPriceUsd == null));
  // Nothing matches: an error with the list, so Sofía can ask.
  const none = await runTool("proponer_lineas_contenedor", { contenedor_id: shipB, lineas: [{ referencia: "ZZZ", descripcion: "qwerty asdfg", cantidad: 3, precio_usd: 1 }], total_usd: 0, crear_faltantes: false }, cB);
  assert.equal(none.ok, true); assert.match(JSON.stringify(none.result), /No encontré ningún producto/);
  // A received container is closed.
  await db.execute(sql`update shipments set status = 'received' where id = ${shipB}`);
  assert.equal((await runTool("proponer_lineas_contenedor", { contenedor_id: shipB, lineas: [lines[1]], total_usd: 0, crear_faltantes: false }, cB)).ok, false);

  // leer_archivo: the invoice saved in the container goes back to the model in the same turn.
  await addShipmentFile({ shipmentId: shipId, docId: sh.docs.find((d) => d.kind === "invoice")!.id, name: "Commercial invoice", data: pdf(300), userId: admin.id });
  const seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const model = scripted([
    () => [{ type: "tool_use", name: "leer_archivo", input: { archivo: 0, contenedor_id: shipId, documento: "factura" } }],
    () => [{ type: "text", text: "Ya la leí: son 4 productos." }],
  ], seen, tag);
  const reply = await handleIncoming({ conv: "57321" + tag.slice(-7), channel: "whatsapp", user: bod, text: `lee la factura del contenedor ${shipId}`, waId: "inv1" + tag, model });
  assert.match(reply ?? "", /Ya la leí/);
  const last = seen[1].messages[seen[1].messages.length - 1].content as { type: string }[];
  assert.deepEqual(last.map((b) => b.type), ["tool_result", "document"], "the PDF follows the tool result");
  assert.equal((await runTool("leer_archivo", { archivo: 3, contenedor_id: 0, documento: "" }, ctx(bod))).ok, false, "no recent files");
  console.log("invoice to container OK");

  /* ── Reminders and watches ── */
  const sentTo: { to: string; body: string }[] = [];
  const sender: Sender = { text: async (to, body) => { sentTo.push({ to, body }); }, template: async () => { throw new Error("no template in tests"); }, doc: async () => {} };
  // Inside the 24-hour window: the person wrote to Sofía just now.
  const phoneOf = async (u: SofiaUser) => (await db.select({ p: users.phone }).from(users).where(eq(users.id, u.id)))[0].p!;
  for (const u of [admin, bod, ven]) await db.insert(assistantEvents).values({ runId: crypto.randomUUID(), conv: await phoneOf(u), userId: u.id, channel: "whatsapp", type: "in", text: "hola" });
  const cV = ctx(ven);
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const rem = await runTool("crear_aviso", { tipo: "recordatorio", texto: "Llamar a Marta por el pago", fecha: tomorrow, hora: "15:00" }, cV);
  assert.equal(rem.ok, true, JSON.stringify(rem.result)); assert.match(JSON.stringify(rem.result), /creado/);
  assert.equal((await runTool("crear_aviso", { tipo: "recordatorio", texto: "x", fecha: "2020-01-01", hora: "" }, cV)).ok, false, "past");
  assert.equal((await runTool("crear_aviso", { tipo: "recordatorio", texto: "x", fecha: tomorrow, hora: "25:00" }, cV)).ok, false, "bad hour");
  assert.equal((await runTool("crear_aviso", { tipo: "contenedor", contenedor_id: shipId }, cV)).ok, false, "sellers: no containers");
  const shipW = await createShipment({ container: "WATC " + tag.slice(-7), userId: admin.id, locationId: loc.id });
  const cw = await runTool("crear_aviso", { tipo: "contenedor", contenedor_id: shipW }, ctx(bod));
  assert.equal(cw.ok, true, JSON.stringify(cw.result));
  // Stock: bodega watches their own warehouse; already below = told, not saved.
  await recordMovement({ productId: cobija.id, locationId: loc.id, type: "purchase", quantity: 40, unitCostCents: 100_000 });
  const below = await runTool("crear_aviso", { tipo: "stock", producto_id: cobija.id, bodega_id: 0, menos_de: 50 }, ctx(bod));
  assert.match(JSON.stringify(below.result), /ya_esta_por_debajo/);
  const sw = await runTool("crear_aviso", { tipo: "stock", producto_id: cobija.id, bodega_id: 0, menos_de: 30 }, ctx(bod));
  assert.equal(sw.ok, true); assert.match(JSON.stringify(sw.result), /hoy_hay.*40 und en PLUS/);
  const mine = await runTool("mis_avisos", {}, ctx(bod));
  assert.equal((mine.result as { avisos: unknown[] }).avisos.length, 2);
  assert.equal((await runTool("cancelar_aviso", { aviso_id: (rem.result as { aviso_id: number }).aviso_id }, ctx(bod))).ok, false, "someone else's reminder");

  // Nothing due yet.
  const ours = new Set([await phoneOf(admin), await phoneOf(bod), await phoneOf(ven)]);
  const mineSent = () => sentTo.filter((x) => ours.has(x.to));
  await runWatches({ sender });
  assert.equal(mineSent().length, 0, "nothing due yet");
  // The container arrives, the stock drops, and the reminder's time comes.
  await db.update(shipments).set({ status: "port", arrivedOn: "2026-12-10" }).where(eq(shipments.id, shipW));
  await recordMovement({ productId: cobija.id, locationId: loc.id, type: "sale", quantity: 15 });
  await runWatches({ sender, now: new Date(bogota(tomorrow, "15:00").getTime() + 60e3) });
  assert.equal(mineSent().length, 3, JSON.stringify(mineSent()));
  const toVen = mineSent().map((x) => x.body).join("\n---\n");
  assert.match(toVen, /⏰ \*Recordatorio\*\nLlamar a Marta por el pago/);
  assert.match(toVen, /🚢 \*El contenedor WATC \d+ llegó a puerto\* \(2026-12-10\)/);
  assert.match(toVen, /📉 \*Cobija Burbuja Gris \d+\* bajó a 25 und en PLUS/);
  const left = await db.select().from(sofiaWatches).where(and(eq(sofiaWatches.status, "active"), eq(sofiaWatches.userId, bod.id)));
  assert.equal(left.length, 0, "each one fires once");
  await runWatches({ sender, now: new Date(Date.now() + 3 * 864e5) });
  assert.equal(mineSent().length, 3, "nothing twice");
  // The reminder also shows in the person's conversation.
  const outs = await db.select().from(assistantEvents).where(and(eq(assistantEvents.userId, ven.id), eq(assistantEvents.type, "out")));
  assert.ok(outs.some((e) => /Recordatorio/.test(e.text ?? "")));
  console.log("reminders and watches OK");

  /* ── "Lo que Sofía hizo": the value report ── */
  // A month nobody uses, compared before and after, so earlier runs never get in the way.
  const VM = "2003-03";
  const before = await valueReport(VM);
  const at = (d: string) => new Date(d);
  const ev = (type: string, when: string, extra: Partial<typeof assistantEvents.$inferInsert> = {}) =>
    ({ runId: "val" + tag, conv: "val" + tag, userId: admin.id, type, createdAt: at(when), ...extra });
  await db.insert(assistantEvents).values([
    ev("in", "2003-03-10T09:00:00-05:00", { text: "¿cuántas toallas hay?" }),
    ev("in", "2003-03-10T23:30:00-05:00", { text: "mándame el pedido" }),                  // at night
    ev("in", "2003-03-11T10:00:00-05:00", { userId: ven.id, text: "hola" }),
    ev("out", "2003-03-10T09:00:05-05:00", { text: "Hay 40" }),
    ev("out", "2003-03-11T10:00:04-05:00", { userId: ven.id, text: "Hola" }),
    ev("out", "2003-03-10T23:30:09-05:00", { text: "PDF", data: { documento: "PED-1" } }),  // a document, not a reply
    ev("confirmed", "2003-03-10T09:01:00-05:00", { data: { tipo: "pedido" } }),
    ev("done", "2003-03-10T09:00:06-05:00", { data: { ms: 2000 } }),
    // Never counted: the simulator and test mode.
    ev("in", "2003-03-12T10:00:00-05:00", { channel: "simulador", text: "prueba" }),
    ev("in", "2003-03-12T10:00:00-05:00", { text: "ensayo", data: { ensayo: true } }),
    ev("confirmed", "2003-03-12T10:01:00-05:00", { channel: "simulador", data: { tipo: "pago" } }),
  ]);
  const after = await valueReport(VM);
  const work = (r: typeof after, k: string) => r.work.find((w) => w.kind === k)!.count;
  assert.equal(after.msgs - before.msgs, 3, "real messages only");
  assert.equal(after.replies - before.replies, 2);
  assert.equal(after.docs - before.docs, 1);
  assert.equal(after.afterHours - before.afterHours, 1, "the 11:30 p.m. message");
  assert.equal(work(after, "cambio") - work(before, "cambio"), 1, "the simulator's payment is not counted");
  assert.equal(work(after, "respuesta") - work(before, "respuesta"), 2);
  assert.ok(after.team.some((p) => p.userId === admin.id && p.msgs >= 2));
  assert.equal(after.partial, false);
  // The math: minutes × count, shown next to the result.
  const mins = after.work.reduce((t, w) => t + w.count * w.min, 0);
  assert.equal(after.hours, Math.round((mins / 60) * 10) / 10);
  assert.equal(after.value, Math.round((mins / 60) * after.hourValue));
  assert.match(valueHeadline(after, money), /^En marzo de 2003 Sofía atendió \d+ mensajes de \d+ personas? y le ahorró al equipo unas [\d,]+ horas/);
  // Against hiring a person.
  assert.ok(after.human, "the comparison is on by default");
  assert.equal(after.human!.afterHours, after.afterHours);
  assert.equal(humanRows(after, money).length, 8);
  assert.match(humanLine(after, money), /Un asistente de oficina de tiempo completo costaría \$/);
  assert.match(humanLine(after, money), /mensajes llegaron cuando esa persona no habría estado/);
  // The PDF, and who can ask for it on WhatsApp.
  const vpdf = await valueReportPdf(VM);
  assert.equal(Buffer.from(vpdf.bytes).subarray(0, 5).toString(), "%PDF-");
  assert.equal(vpdf.name, "Lo que Sofia hizo en marzo de 2003.pdf");
  const vc = ctx(admin);
  const sent = await runTool("enviar_documento", { tipo: "valor_sofia", mes: VM }, vc);
  assert.ok(sent.ok, JSON.stringify(sent));
  assert.equal(vc.outbox?.length, 1);
  assert.equal((await runTool("enviar_documento", { tipo: "valor_sofia", mes: VM }, ctx(ven))).ok, false, "admins only");
  assert.equal((await runTool("enviar_documento", { tipo: "valor_sofia", mes: "2999-01" }, ctx(admin))).ok, false, "a future month");
  console.log("value report OK");

  console.log("sofia plus OK");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });

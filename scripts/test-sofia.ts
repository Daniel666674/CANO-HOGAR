// Sofía (WhatsApp assistant) against a real local database, with a SCRIPTED fake model: no Claude calls are made.
// It checks the plumbing (permissions, prepare → "¿Confirmo?" → save, test mode, duplicates, unknown numbers), not the model's answers.
import assert from "node:assert/strict";
import { SOFIA_MODEL, supportsFallback } from "@/lib/sofia/pricing";
import { createHmac } from "node:crypto";
import { and, eq, like, sql as q } from "drizzle-orm";
import { db, sql } from "../src/db";
import { appSettings, assistantConvs, assistantEvents, assistantNotices, assistantPending, assistantRules, customerReturns, customers, locations, orders, payments, productBins, productPacks, products, stockMovements, users } from "../src/db/schema";
import { executePending } from "../src/lib/sofia/tools";
import { alertKey, buildDigest, deliver, isUrgent, recentKeys, runNotices, takeQueued, type Sender } from "../src/lib/sofia/notices";
import { cleanRule, RuleError, rulesFor, rulesPrompt } from "../src/lib/sofia/rules";
import { getAllSettings } from "../src/lib/settings";
import { saveSettings } from "../src/lib/settings";
import { attention, byPerson, daily, hours, inbox, logPage, proposals, run, summary, toolUsage, unknownNumbers } from "../src/lib/sofia/stats";
import { listStock, recordMovement } from "../src/lib/inventory";
import { handleIncoming, type ModelClient } from "../src/lib/sofia/agent";
import { runTool, toolsFor, type SofiaUser } from "../src/lib/sofia/tools";
import { normalizePhone, formatPhone } from "../src/lib/sofia/phone";
import { parseWebhook, verifySignature } from "../src/lib/sofia/whatsapp";
import { hashPassword } from "../src/lib/password";
import type Anthropic from "@anthropic-ai/sdk";

type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };
const msg = (blocks: Block[]): Anthropic.Beta.Messages.BetaMessage => ({ diagnostics: null, stop_details: null,
  id: "fake", type: "message", role: "assistant", model: "fake-model", container: null, context_management: null, stop_sequence: null,
  stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
  usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as never,
  content: blocks.map((b, i) => b.type === "text" ? { type: "text", text: b.text, citations: null } : { type: "tool_use", id: `tu_${i}_${Math.random()}`, name: b.name, input: b.input }) as never,
});
/** Plays back the given answers in order and keeps every request it received. */
function script(...steps: ((req: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => Block[])[]) {
  const seen: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming[] = [];
  const model: ModelClient = async (req) => {
    seen.push(structuredClone(req));
    const step = steps[seen.length - 1];
    if (!step) throw new Error("fake model: no more steps");
    return msg(step(req));
  };
  return { model, seen };
}
/** The JSON the last tool returned to the model. */
const lastResult = (req: Anthropic.Beta.Messages.MessageCreateParamsNonStreaming) => {
  const m = req.messages[req.messages.length - 1];
  const c = (m.content as { type: string; content: string }[]).find((b) => b.type === "tool_result")!;
  return JSON.parse(c.content);
};

// Model choice: Haiku by default, Sonnet allowed, never Opus.
function modelChoice() {
  const prev = process.env.SOFIA_MODEL;
  const check = (v: string | undefined, want: string) => {
    if (v === undefined) delete process.env.SOFIA_MODEL; else process.env.SOFIA_MODEL = v;
    if (SOFIA_MODEL() !== want) throw new Error(`SOFIA_MODEL=${v} gave ${SOFIA_MODEL()}, expected ${want}`);
  };
  check(undefined, "claude-haiku-5-5");
  check("claude-sonnet-5-5", "claude-sonnet-5-5");
  check("claude-opus-5-5", "claude-haiku-5-5");
  check("cualquier-cosa", "claude-haiku-5-5");
  if (supportsFallback("claude-haiku-5-5") || !supportsFallback("claude-sonnet-5-5")) throw new Error("fallback only on Sonnet");
  if (prev === undefined) delete process.env.SOFIA_MODEL; else process.env.SOFIA_MODEL = prev;
  console.log("sofia model choice: ok");
}

async function main() {
  modelChoice();
  delete process.env.ANTHROPIC_API_KEY;

  /* ── Phone numbers, signature, webhook payload ── */
  assert.equal(normalizePhone("300 123 4567"), "573001234567");
  assert.equal(normalizePhone("+57 300-123-4567"), "573001234567");
  assert.equal(normalizePhone("604 444"), null);
  assert.equal(formatPhone("573001234567"), "+57 300 123 4567");
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "573001112233", profile: { name: "Jesús" } }], messages: [{ id: "wamid.1", from: "573001112233", type: "text", text: { body: "hola" } }, { id: "wamid.2", from: "573001112233", type: "audio" }] } }] }] });
  const sig = "sha256=" + createHmac("sha256", "s3cret").update(raw).digest("hex");
  assert.equal(verifySignature(raw, sig, "s3cret"), true);
  assert.equal(verifySignature(raw + " ", sig, "s3cret"), false);
  assert.equal(verifySignature(raw, null, "s3cret"), false);
  assert.equal(verifySignature(raw, sig, undefined), false);
  const parsed = parseWebhook(JSON.parse(raw));
  assert.deepEqual(parsed.map((m) => [m.id, m.type, m.text, m.name]), [["wamid.1", "text", "hola", "Jesús"], ["wamid.2", "audio", null, "Jesús"]]);
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "x" }] } }] }] }), []);
  const photo = parseWebhook({ entry: [{ changes: [{ value: { messages: [{ id: "wamid.3", from: "573001112233", type: "image", image: { id: "media-9", mime_type: "image/jpeg", caption: " factura " } }] } }] }] });
  assert.deepEqual(photo.map((m) => [m.type, m.text, m.media]), [["image", "factura", { id: "media-9", mime: "image/jpeg" }]]);
  console.log("phone, signature, webhook OK");

  /* ── Setup ── */
  await db.delete(appSettings).where(like(appSettings.key, "sofia_%")); // defaults: on, changes allowed
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "SOF" + tag }).returning();
  const [loc2] = await db.insert(locations).values({ name: "SOF2" + tag }).returning();
  const mk = async (role: "admin" | "bodega" | "vendedor", locationId: number | null) => {
    const [u] = await db.insert(users).values({ name: `${role} SOF`, username: role.slice(0, 2) + "s" + tag, role, locationId, passwordHash: hashPassword("x12345678") }).returning();
    return { id: u.id, name: u.name, role: u.role, locationId: u.locationId } as SofiaUser;
  };
  const admin = await mk("admin", null), bod = await mk("bodega", loc.id), ven = await mk("vendedor", null);
  const [p] = await db.insert(products).values({ sku: "SOF-" + tag, name: "Cobija Burbuja Sof" + tag, unit: "und", costCents: 2_000_000, priceCents: 3_500_000 }).returning();
  await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 80, barcode: "SOFB" + tag });
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 100, unitCostCents: 2_000_000 });
  const stock = async (l = loc.id) => (await listStock(l)).find((x) => x.id === p.id)!.qty;
  const ctx = (u: SofiaUser, conv = "t:" + u.id + tag, dryRun = false) => ({ user: u, conv, runId: "r", dryRun });

  /* ── Permissions per role ── */
  const names = (u: SofiaUser) => toolsFor(u).map((t) => t.name);
  assert.ok(names(admin).includes("cartera") && names(admin).includes("proponer_entrada"));
  assert.ok(!names(bod).includes("cartera") && !names(bod).includes("buscar_clientes") && names(bod).includes("proponer_ajuste"));
  assert.ok(!names(ven).some((n) => ["proponer_entrada", "proponer_ajuste", "proponer_traslado", "proponer_deshacer"].includes(n)) && !names(ven).includes("cartera") && !names(ven).includes("importaciones"));
  assert.ok(toolsFor(admin).every((t) => (t.input_schema as { additionalProperties?: boolean }).additionalProperties === false));
  assert.ok(!toolsFor(admin).some((t) => t.strict), "no strict tools: the API rejects that grammar size");
  assert.equal((await runTool("proponer_entrada", { producto_id: p.id, bodega_id: loc.id, cantidad: 1, referencia: "", nota: "" }, ctx(ven))).ok, false, "vendedor can't even call it");
  assert.equal((await runTool("cartera", { dias_minimos: 0, cliente: "" }, ctx(bod))).ok, false);
  const other = await runTool("proponer_entrada", { producto_id: p.id, bodega_id: loc2.id, cantidad: 5, referencia: "", nota: "" }, ctx(bod));
  assert.equal(other.ok, false);
  assert.match(JSON.stringify(other.result), /otra bodega/);
  const bodSearch = await runTool("buscar_productos", { texto: "burbuja sof" + tag }, ctx(bod));
  const found = (bodSearch.result as { resultados: Record<string, unknown>[] }).resultados;
  assert.equal(found.length, 1);
  assert.equal(found[0].precio, undefined, "bodega sees no prices");
  assert.equal(found[0].costo, undefined);
  assert.deepEqual(found[0].presentaciones, ["Bulto de 80 und"]);
  const venSearch = (await runTool("buscar_productos", { texto: "SOF-" + tag }, ctx(ven))).result as { resultados: Record<string, unknown>[] };
  assert.ok(venSearch.resultados[0].precio && venSearch.resultados[0].costo === undefined, "vendedor: price yes, cost no");
  const tooMuch = await runTool("proponer_ajuste", { producto_id: p.id, bodega_id: loc.id, direccion: "restar", cantidad: 500, motivo: "dano", nota: "" }, ctx(bod));
  assert.match(JSON.stringify(tooMuch.result), /solo hay/);
  const wrongReason = await runTool("proponer_ajuste", { producto_id: p.id, bodega_id: loc.id, direccion: "sumar", cantidad: 1, motivo: "dano", nota: "" }, ctx(bod));
  assert.match(JSON.stringify(wrongReason.result), /solo sirve para restar/);
  await db.update(assistantPending).set({ status: "expired" }).where(eq(assistantPending.userId, bod.id));
  console.log("permissions OK");

  /* ── Unknown number and duplicates ── */
  const stranger = "57399" + tag.slice(-7);
  const sent: string[] = [];
  const r1 = await handleIncoming({ conv: stranger, channel: "whatsapp", user: null, text: "hola", waId: "w1" + tag, send: async (t) => { sent.push(t); } });
  assert.match(r1 ?? "", /solo para el equipo/);
  assert.equal(sent.length, 1);
  assert.equal(await handleIncoming({ conv: stranger, channel: "whatsapp", user: null, text: "hola", waId: "w1" + tag }), null, "same WhatsApp id = ignored");
  assert.equal(await handleIncoming({ conv: stranger, channel: "whatsapp", user: null, text: "??", waId: "w2" + tag, send: async (t) => { sent.push(t); } }), "");
  assert.equal(sent.length, 1, "only one polite answer per day");
  console.log("unknown numbers and duplicates OK");

  /* ── No Claude key: polite answer, logged error ── */
  const conv0 = "nokey" + tag;
  assert.match((await handleIncoming({ conv: conv0, channel: "simulador", user: admin, text: "hola" })) ?? "", /mantenimiento/);
  const [err] = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, conv0), eq(assistantEvents.type, "error")));
  assert.match(err.text ?? "", /ANTHROPIC_API_KEY/);

  /* ── Entry: prepare, nothing saved, "sí" saves ── */
  const conv = "57300" + tag.slice(-7);
  const a = script(
    () => [{ type: "tool_use", name: "buscar_productos", input: { texto: "cobija burbuja sof" + tag } }],
    (req) => {
      const r = lastResult(req);
      return [{ type: "tool_use", name: "proponer_entrada", input: { producto_id: r.resultados.find((x: { producto_id: number }) => x.producto_id === p.id)?.producto_id, bodega_id: loc.id, cantidad: 240, referencia: "FAC-9", nota: "" } }];
    },
    (req) => [{ type: "text", text: `Listo para registrar: ${lastResult(req).resumen}. ¿Confirmo?` }],
  );
  const reply = await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "Entraron 3 bultos de 80 de cobija burbuja, factura FAC-9", waId: "w3" + tag, model: a.model });
  assert.match(reply ?? "", /Entrada: 240 und de Cobija Burbuja Sof\d+ \(3 bultos de 80\) en SOF\d+ · ref\. FAC-9/);
  assert.match(reply ?? "", /¿Confirmo\?/);
  assert.equal(await stock(), 100, "nothing saved before the yes");
  // What the model was given: only bodega tools, who is writing, strict alternation, caching, low effort, fallbacks.
  const req0 = a.seen[0];
  assert.ok(!(req0.tools ?? []).some((t) => (t as { name: string }).name === "cartera"));
  // No strict schemas: the API rejects the grammar of this many strict tools ("compiled grammar is too large").
  assert.ok(!(req0.tools ?? []).some((t) => (t as { strict?: boolean }).strict), "no strict tools");
  assert.match(JSON.stringify(req0.system), /bodega SOF/);
  assert.equal(req0.messages.at(-1)?.role, "user");
  assert.deepEqual([req0.output_config?.effort, req0.fallbacks], ["low", undefined]); // Haiku: no server-side fallback
  assert.equal(a.seen[2].messages.length, 5, "user, tool call, result, tool call, result");
  const yes = await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "Sí, dale", waId: "w4" + tag });
  assert.match(yes ?? "", /^Listo ✅ Entrada: 240 und/);
  assert.equal(await stock(), 340);
  const [mv] = await db.select().from(stockMovements).where(eq(stockMovements.productId, p.id)).orderBy(stockMovements.id).then((r) => r.slice(-1));
  assert.deepEqual([mv.type, mv.qtyChange, mv.userId, mv.reference], ["purchase", 240, bod.id, "FAC-9"]);
  assert.equal(await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "Sí, dale", waId: "w4" + tag }), null, "a WhatsApp retry of the yes saves nothing twice");
  assert.equal(await stock(), 340);
  console.log("entry with confirmation OK");

  /* ── Conversation memory: the next message carries the earlier ones ── */
  const b = script(() => [{ type: "text", text: "Hay 340." }]);
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "¿y cuántas quedan?", waId: "w5" + tag, model: b.model });
  const hist = b.seen[0].messages;
  assert.equal(hist[0].role, "user");
  assert.ok(hist.length >= 3 && hist.every((m, i) => m.role === (i % 2 ? "assistant" : "user")), "alternating history");

  /* ── Undo by WhatsApp ── */
  const c = script(
    () => [{ type: "tool_use", name: "proponer_deshacer", input: { movimiento_id: mv.id, motivo: "Eran 24, no 240" } }],
    () => [{ type: "text", text: "Voy a anular ese movimiento." }],
  );
  const undo = await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "Me equivoqué, anula esa entrada", waId: "w6" + tag, model: c.model });
  assert.match(undo ?? "", /Anular MOV-\d+/, "the summary is always shown, even if the model forgot it");
  assert.match(undo ?? "", /¿Confirmo\?/);
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "si", waId: "w7" + tag });
  assert.equal(await stock(), 100);
  console.log("undo OK");

  /* ── "No" cancels; another message drops the proposal; expired proposals are not saved ── */
  const tr = () => script(
    () => [{ type: "tool_use", name: "proponer_traslado", input: { producto_id: p.id, desde_bodega_id: loc.id, hacia_bodega_id: loc2.id, cantidad: 10, nota: "" } }],
    () => [{ type: "text", text: "¿Confirmo?" }],
  );
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "pasa 10 a la otra bodega", waId: "w8" + tag, model: tr().model });
  assert.match((await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "no, cancela", waId: "w9" + tag })) ?? "", /no guardé nada/);
  assert.equal(await stock(loc2.id), 0);
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "pasa 10 a la otra bodega", waId: "w10" + tag, model: tr().model });
  const d = script(() => [{ type: "text", text: "Ok, ¿cuántas entonces?" }]);
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "mejor pregunto otra cosa", waId: "w11" + tag, model: d.model });
  assert.match(JSON.stringify(d.seen[0].system), /se descartó/);
  assert.equal((await db.select().from(assistantPending).where(and(eq(assistantPending.conv, conv), eq(assistantPending.status, "pending")))).length, 0);
  await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "pasa 10 a la otra bodega", waId: "w12" + tag, model: tr().model });
  await db.update(assistantPending).set({ createdAt: new Date(Date.now() - 20 * 60e3) }).where(and(eq(assistantPending.conv, conv), eq(assistantPending.status, "pending")));
  assert.match((await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "sí", waId: "w13" + tag })) ?? "", /ya venció/);
  assert.equal(await stock(loc2.id), 0);
  console.log("cancel, drop and expiry OK");

  /* ── Simulator test mode: the whole flow runs, nothing is written ── */
  const sim = "sim:" + admin.id + tag;
  const e = script(
    () => [{ type: "tool_use", name: "proponer_ajuste", input: { producto_id: p.id, bodega_id: loc.id, direccion: "restar", cantidad: 5, motivo: "dano", nota: "mojadas" } }],
    () => [{ type: "text", text: "Ajuste listo. ¿Confirmo?" }],
  );
  await handleIncoming({ conv: sim, channel: "simulador", user: admin, text: "se dañaron 5", dryRun: true, model: e.model });
  assert.match((await handleIncoming({ conv: sim, channel: "simulador", user: admin, text: "ok", dryRun: true })) ?? "", /Modo ensayo: no se guardó nada/);
  assert.equal(await stock(), 100);

  /* ── Unsupported message (audio) and refusal ── */
  assert.match((await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "[nota de voz]", waId: "w14" + tag, fixedReply: "Por ahora solo leo mensajes de texto" })) ?? "", /solo leo/);
  const refuse: ModelClient = async () => ({ ...msg([{ type: "text", text: "" }]), stop_reason: "refusal" });
  assert.match((await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "x", waId: "w15" + tag, model: refuse })) ?? "", /no lo puedo hacer/);
  const boom: ModelClient = async () => { throw new Error("red caída"); };
  assert.match((await handleIncoming({ conv, channel: "whatsapp", user: bod, text: "y", waId: "w16" + tag, model: boom })) ?? "", /problema técnico/);
  // A photo: the model gets the image and the caption in the same turn; the log keeps only the text.
  const pic = script((req) => {
    const last = req.messages[req.messages.length - 1];
    const blocks = last.content as { type: string; source?: { media_type: string; data: string }; text?: string }[];
    assert.ok(Array.isArray(blocks), "photo turn sends blocks");
    assert.deepEqual(blocks.map((b) => b.type), ["image", "text"]);
    assert.equal(blocks[0].source?.media_type, "image/png");
    assert.match(blocks[1].text ?? "", /\[foto\] factura/);
    return [{ type: "text", text: "Veo una factura de 3 bultos." }];
  });
  const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const convPic = "pic" + tag;
  assert.match((await handleIncoming({ conv: convPic, channel: "whatsapp", user: bod, text: "[foto] factura", images: [{ data: tinyPng, mediaType: "image/png" }], waId: "wpic" + tag, model: pic.model })) ?? "", /factura de 3 bultos/);
  const [picIn] = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, convPic), eq(assistantEvents.type, "in")));
  assert.equal(picIn.text, "[foto] factura");
  assert.equal((picIn.data as { fotos?: number }).fotos, 1);
  assert.ok(!JSON.stringify(picIn).includes(tinyPng), "the photo itself is not stored");
  console.log("test mode, audio, photos, refusal, errors OK");

  // Every run ends with "done" (the office uses it to know she is free again).
  const runs = await db.execute<{ run_id: string; done: number }>(q`select run_id, count(*) filter (where type = 'done')::int as done from assistant_events where conv in (${conv}, ${sim}) group by run_id`);
  assert.ok(runs.length > 5 && runs.every((r) => r.done === 1));

  /* ── Control center rules: taken over, paused, per-person access, changes off, spending cap ── */
  const c2 = "57311" + tag.slice(-7);
  const never: ModelClient = async () => { throw new Error("must not think"); };
  await db.insert(assistantConvs).values({ conv: c2, human: true, takenBy: admin.id, takenAt: new Date() });
  assert.equal(await handleIncoming({ conv: c2, channel: "whatsapp", user: bod, text: "hola", waId: "x1" + tag, model: never }), "", "taken over: quiet");
  const [held] = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, c2), eq(assistantEvents.type, "held")));
  assert.match(held.text ?? "", /atendida por admin SOF/);
  const box = await inbox({ f: "atencion" });
  assert.ok(box.some((r) => r.conv === c2 && r.waiting === 1 && r.human), "shows up as waiting for a person");
  await db.update(assistantConvs).set({ human: false }).where(eq(assistantConvs.conv, c2));

  await saveSettings({ sofia_enabled: false, sofia_pause_message: "Pausa de prueba" }, admin.id);
  const out1: string[] = [];
  assert.equal(await handleIncoming({ conv: c2, channel: "whatsapp", user: bod, text: "hola", waId: "x2" + tag, model: never, send: async (t) => { out1.push(t); } }), "Pausa de prueba");
  assert.equal(await handleIncoming({ conv: c2, channel: "whatsapp", user: bod, text: "¿?", waId: "x3" + tag, model: never, send: async (t) => { out1.push(t); } }), "", "pause message once per hour");
  assert.equal(out1.length, 1);
  await saveSettings({ sofia_enabled: true }, admin.id);

  const off = { ...bod, enabled: false };
  assert.match((await handleIncoming({ conv: "57322" + tag.slice(-7), channel: "whatsapp", user: off, text: "hola", waId: "x4" + tag, model: never })) ?? "", /acceso a Sofía está pausado/);

  await saveSettings({ sofia_changes: false }, admin.id);
  assert.ok(!toolsFor(bod, false).some((t) => t.name.startsWith("proponer_")));
  assert.equal((await runTool("proponer_entrada", { producto_id: p.id, bodega_id: loc.id, cantidad: 1, referencia: "", nota: "" }, { ...ctx(bod), allowChanges: false })).ok, false);
  const ro = script((req) => {
    assert.ok(!(req.tools ?? []).some((t) => (t as { name: string }).name.startsWith("proponer_")), "no change tools offered");
    assert.match(JSON.stringify(req.system), /desactivados/);
    return [{ type: "text", text: "Eso se hace en la app." }];
  });
  await handleIncoming({ conv: c2, channel: "whatsapp", user: bod, text: "entraron 5", waId: "x5" + tag, model: ro.model });
  await saveSettings({ sofia_changes: true }, admin.id);

  // Spending cap: with a real-model call path (no fake model) and spend above the cap she stops thinking.
  process.env.ANTHROPIC_API_KEY = "test-not-used";
  await saveSettings({ sofia_daily_cap_usd: 1 }, admin.id);
  await db.insert(assistantEvents).values({ runId: "cap" + tag, conv: "cap" + tag, channel: "simulador", type: "think", outputTokens: 2_400_000 }); // US$ 1,20 at Haiku prices
  assert.match((await handleIncoming({ conv: c2, channel: "whatsapp", user: bod, text: "hola", waId: "x6" + tag })) ?? "", /mantenimiento por hoy/);
  delete process.env.ANTHROPIC_API_KEY;
  await db.delete(assistantEvents).where(eq(assistantEvents.conv, "cap" + tag));
  await db.delete(appSettings).where(like(appSettings.key, "sofia_%"));

  // Stats queries run and agree with what happened.
  const sum = await summary(new Date(Date.now() - 3600e3));
  assert.ok(sum.msgs > 10 && sum.saved >= 2 && sum.held >= 2 && sum.avgMs != null);
  const days = await daily(7);
  assert.equal(days.length, 7);
  assert.ok(days[6].msgs >= sum.msgs - 1);
  const r = await run((await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, conv), eq(assistantEvents.type, "proposal"))).limit(1))[0].runId);
  assert.ok(r && r.events[0].type === "in" && r.events.some((e) => e.type === "tool") && r.ms != null);
  assert.ok((await logPage({ type: "tool", q: "buscar" })).total >= 1);
  assert.ok((await proposals({ status: "done" })).rows.some((x) => x.userId === bod.id));
  assert.ok((await unknownNumbers()).some((n) => n.conv === stranger));
  const att = await attention();
  assert.ok(att.errors.length >= 1 && Array.isArray(att.held));
  assert.equal((await hours(new Date(Date.now() - 3600e3))).reduce((a, b) => a + b, 0) >= 10, true);
  assert.ok((await toolUsage(new Date(Date.now() - 3600e3))).some((t) => t.name === "buscar_productos"));
  assert.ok((await byPerson(new Date(Date.now() - 3600e3))).get(bod.id)!.msgs > 5);
  console.log("control center rules and stats OK");

  /* ── Lo que Sofía sabe: rules by role, in the instructions ── */
  assert.throws(() => cleanRule({ title: "", body: "x", topic: "precios", audience: "todos", active: true }), RuleError);
  assert.throws(() => cleanRule({ title: "t", body: "x".repeat(1501), topic: "precios", audience: "todos", active: true }), RuleError);
  assert.deepEqual(cleanRule({ title: "  Desc  uentos ", body: "a\r\n\n\n\nb", topic: "raro", audience: "nadie", active: true }),
    { title: "Desc uentos", body: "a\n\nb", topic: "otro", audience: "todos", active: true });
  const ruleRows = await db.insert(assistantRules).values([
    { title: "Regla todos " + tag, body: "Descuentos solo los autoriza la administración.", topic: "precios", audience: "todos" },
    { title: "Regla bodega " + tag, body: "Fotos antes de descargar mercancía averiada.", topic: "bodega", audience: "bodega" },
    { title: "Regla vendedor " + tag, body: "Mayorista desde 12 unidades.", topic: "precios", audience: "vendedor" },
    { title: "Regla apagada " + tag, body: "No debe aparecer.", topic: "otro", audience: "todos", active: false },
  ]).returning({ id: assistantRules.id });
  const forBod = (await rulesFor("bodega")).map((r) => r.title);
  assert.ok(forBod.includes("Regla todos " + tag) && forBod.includes("Regla bodega " + tag));
  assert.ok(!forBod.includes("Regla vendedor " + tag) && !forBod.includes("Regla apagada " + tag));
  assert.match(rulesPrompt(await rulesFor("vendedor")) ?? "", /Mayorista desde 12/);
  assert.equal(rulesPrompt([]), null);
  const rs = script(() => [{ type: "text", text: "Listo" }]);
  await handleIncoming({ conv: "rules" + tag, channel: "simulador", user: bod, text: "¿qué hago con mercancía dañada?", model: rs.model });
  const sys = rs.seen[0].system as { text: string; cache_control?: unknown }[];
  assert.equal(sys.length, 3, "instructions, rules, today");
  assert.match(sys[1].text, /Fotos antes de descargar/);
  assert.doesNotMatch(sys[1].text, /Mayorista|No debe aparecer/);
  assert.ok(sys[1].cache_control && !sys[0].cache_control, "cache point after the rules");
  const [thinkEv] = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, "rules" + tag), eq(assistantEvents.type, "think")));
  assert.ok(((thinkEv.data as { reglas?: number }).reglas ?? 0) >= 2);
  await db.delete(assistantRules).where(q`${assistantRules.id} in (${q.join(ruleRows.map((r) => q`${r.id}`), q`, `)})`);
  console.log("rules OK");

  /* ── Avisos: summary, template outside the window, queued text on reply ── */
  const phA = "57301" + tag.slice(-7), phB = "57302" + tag.slice(-7);
  await db.update(users).set({ phone: phA, sofiaDigest: true }).where(eq(users.id, admin.id));
  await db.update(users).set({ phone: phB, sofiaAlerts: true }).where(eq(users.id, bod.id));
  const outbox: { to: string; kind: string; body?: string; params?: string[] }[] = [];
  let breakTemplate = false;
  const fake: Sender = {
    text: async (to, body) => { outbox.push({ to, kind: "texto", body }); },
    template: async (to, name, lang, params) => { if (breakTemplate) throw new Error("WhatsApp 400: template not approved"); outbox.push({ to, kind: `plantilla:${name}:${lang}`, params }); },
  };
  const uA = { ...admin, phone: phA }, uB = { ...bod, phone: phB };
  const dg = await buildDigest(uA, { base: "https://x.test" });
  assert.match(dg.body, /Buenos días, admin/);
  assert.match(dg.body, /\*Ayer\*/);
  assert.match(dg.body, /https:\/\/x\.test\/alerts/);
  const dgV = await buildDigest({ ...ven, phone: null }, {});
  // On Mondays the seller also gets their own week (with what they collected): only the daily part is checked here.
  assert.doesNotMatch(dgV.body.split("La semana pasada")[0], /Urgente|Cobrado/, "vendedor: no company-wide alerts, no collections");
  assert.equal(alertKey({ key: "cartera", level: "bad", area: "Cartera", title: "X debe $ 1.200.000", detail: "", href: "/customers/1" }),
    alertKey({ key: "cartera", level: "bad", area: "Cartera", title: "X debe $ 900.000", detail: "", href: "/customers/1" }), "same alert when the amount changes");
  assert.equal(isUrgent({ key: "reorder", level: "warn", area: "Inventario", title: "", detail: "", href: "" }), true);
  assert.equal(isUrgent({ key: "cycle", level: "info", area: "Inventario", title: "", detail: "", href: "" }), false);

  const s0 = await getAllSettings();
  const quiet = await deliver(uB, "resumen", { body: "nada", keys: [], count: 0 }, s0, fake);
  assert.equal(quiet.status, "skipped", "nothing to say outside the window = no paid template");
  const q1 = await deliver(uB, "alerta", { body: "⚠️ *Aviso de Sofía*\n- Contenedor X atrasado", keys: ["k1" + tag], count: 1 }, s0, fake);
  assert.equal(q1.status, "queued");
  assert.deepEqual(outbox.pop(), { to: phB, kind: "plantilla:sofia_aviso:es", params: ["bodega", "1"] });
  assert.ok((await recentKeys(bod.id)).has("k1" + tag));
  const got: string[] = [];
  const seeReply = await handleIncoming({ conv: phB, channel: "whatsapp", user: { ...bod, enabled: true }, text: "Ver", waId: "see" + tag, send: async (t) => { got.push(t); } });
  assert.match(seeReply ?? "", /Contenedor X atrasado/);
  assert.equal(got.length, 1);
  const [delivered] = await db.select().from(assistantNotices).where(eq(assistantNotices.id, q1.id!));
  assert.equal(delivered.status, "delivered");
  assert.deepEqual(await takeQueued(bod.id), [], "delivered only once");
  const inside = await deliver(uB, "alerta", { body: "otro aviso", keys: ["k2" + tag], count: 1 }, s0, fake);
  assert.equal(inside.status, "sent", "she wrote a minute ago: free text");
  assert.deepEqual(outbox.pop(), { to: phB, kind: "texto", body: "otro aviso" });
  const [outEv] = await db.select().from(assistantEvents).where(and(eq(assistantEvents.conv, phB), eq(assistantEvents.text, "otro aviso")));
  assert.equal((outEv.data as { aviso: string }).aviso, "alerta", "shows up in the conversation");
  breakTemplate = true;
  const bad = await deliver(uA, "resumen", dg, s0, fake, true);
  assert.equal(bad.status, "failed");
  assert.match(bad.error ?? "", /template not approved/);
  breakTemplate = false;
  await saveSettings({ sofia_template: "" }, admin.id);
  const noTpl = await deliver(uA, "resumen", dg, await getAllSettings(), fake, true);
  assert.match(noTpl.error ?? "", /no hay plantilla/);
  await db.delete(appSettings).where(eq(appSettings.key, "sofia_template"));

  const run1 = await runNotices("manana", { sender: fake, base: "https://x.test", ignoreSunday: true });
  assert.ok(run1.people.some((x) => x.name === admin.name && x.kind === "resumen"), "admin gets the summary");
  assert.ok(!run1.people.some((x) => x.name === bod.name && x.kind === "resumen"), "bodega only asked for alerts");
  await saveSettings({ sofia_notices: false }, admin.id);
  assert.match((await runNotices("tarde", { sender: fake, ignoreSunday: true })).skipped ?? "", /apagados/);
  await db.delete(appSettings).where(eq(appSettings.key, "sofia_notices"));
  assert.match((await runNotices("manana", { ignoreSunday: true })).skipped ?? "", /WhatsApp sin conectar/, "never sends for real without WhatsApp");

  const asked = await handleIncoming({ conv: "res" + tag, channel: "simulador", user: admin, text: "Resumen" });
  assert.match(asked ?? "", /Buenos días/, "«resumen» answers without Claude");
  await db.delete(assistantNotices).where(q`${assistantNotices.userId} in (${admin.id}, ${bod.id})`);
  await db.update(users).set({ phone: null, sofiaDigest: false, sofiaAlerts: false }).where(q`${users.id} in (${admin.id}, ${bod.id})`);
  console.log("notices OK");

  /* ── Everything else: orders, dispatch, payments, customers, products, prices, returns, bins ── */
  const tn = (u: SofiaUser, money = true) => toolsFor(u, true, money).map((t) => t.name);
  assert.ok(["proponer_pedido", "proponer_anular_pedido", "proponer_cliente", "ver_pedido"].every((n) => tn(ven).includes(n)));
  assert.ok(!["proponer_pago", "proponer_despacho", "proponer_precio", "proponer_producto", "proponer_recibir_oc"].some((n) => tn(ven).includes(n)));
  assert.ok(["proponer_despacho", "proponer_recibir_oc", "proponer_devolucion", "proponer_cierre_dia", "proponer_contenedor"].every((n) => tn(bod).includes(n)));
  assert.ok(!["proponer_cliente", "proponer_pago", "proponer_precio", "aprobaciones_pendientes"].some((n) => tn(bod).includes(n)));
  assert.ok(tn(admin).includes("proponer_pago") && !tn(admin, false).includes("proponer_pago") && !tn(admin, false).includes("proponer_precio"));
  const pend = async (r: { ok: boolean; result: unknown }) => {
    assert.equal(r.ok, true, JSON.stringify(r.result));
    const id = (r.result as { propuesta_id: number }).propuesta_id;
    return (await db.select().from(assistantPending).where(eq(assistantPending.id, id)))[0];
  };
  const [cust] = await db.insert(customers).values({ name: "Almacén Sof " + tag, nit: "900" + tag, creditDays: 30 }).returning();
  const before = await stock();
  // A salesperson orders 5 at list price; a different price is not hers to set.
  const badPrice = await runTool("proponer_pedido", { cliente_id: cust.id, bodega_id: loc.id, lineas: [{ producto_id: p.id, cantidad: 5, precio_unitario: 1000 }], referencia_cliente: "", nota: "", autorizar_sobrecupo: false, despachar_de_una: false }, ctx(ven));
  assert.match(JSON.stringify(badPrice.result), /Solo un administrador/);
  const po1 = await pend(await runTool("proponer_pedido", { cliente_id: cust.id, bodega_id: loc.id, lineas: [{ producto_id: p.id, cantidad: 5, precio_unitario: 0 }], referencia_cliente: "OC-77", nota: "", autorizar_sobrecupo: false, despachar_de_una: true }, ctx(ven, "ops" + tag)));
  assert.match(po1.summary, /Pedido para Almacén Sof.*5 und.*\$\s?35\.000/);
  assert.doesNotMatch(po1.summary, /despachar/, "a salesperson can't dispatch");
  const ex1 = await executePending(po1, ven);
  assert.equal(ex1.ok, true, ex1.text);
  const [ord] = await db.select().from(orders).where(eq(orders.customerId, cust.id));
  assert.equal(ord.status, "confirmed");
  assert.equal(ord.createdBy, ven.id);
  assert.match(ex1.text, new RegExp(`PED-0*${ord.id}`));
  // Others can't see a salesperson's order; bodega dispatches it.
  assert.match(JSON.stringify((await runTool("ver_pedido", { pedido: String(ord.id) }, ctx({ ...ven, id: admin.id + 999999 }))).result), /no es tuyo/);
  const vp = (await runTool("ver_pedido", { pedido: `PED-${ord.id}` }, ctx(bod))).result as { lineas: { linea_id: number; precio?: string }[] };
  assert.equal(vp.lineas[0].precio, undefined, "bodega: no prices");
  const dp = await pend(await runTool("proponer_despacho", { pedido: String(ord.id), lineas_parciales: [{ linea_id: vp.lineas[0].linea_id, cantidad: 3 }], factura: "" }, ctx(bod, "ops2" + tag)));
  const ex2 = await executePending(dp, bod);
  assert.equal(ex2.ok, true, ex2.text);
  assert.match(ex2.text, /REM-.*Lo que faltó quedó en PED-/);
  assert.equal(await stock(), before - 3);
  // Payment and price: administrators only, and can be switched off.
  const pay = await pend(await runTool("proponer_pago", { cliente_id: cust.id, valor: 50000, fecha: "", metodo: "transferencia", cuenta_id: 0, referencia: "TR-1", pedido_remision: String(ord.id) }, ctx(admin, "ops3" + tag)));
  assert.equal((await executePending(pay, admin, true, false)).ok, false, "money off");
  const pay2 = await pend(await runTool("proponer_pago", { cliente_id: cust.id, valor: 50000, fecha: "", metodo: "transferencia", cuenta_id: 0, referencia: "TR-1", pedido_remision: String(ord.id) }, ctx(admin, "ops3" + tag)));
  assert.equal((await executePending(pay2, admin)).ok, true);
  assert.equal((await db.select().from(payments).where(eq(payments.customerId, cust.id)))[0].amountCents, 5_000_000);
  assert.equal((await runTool("proponer_pago", { cliente_id: cust.id, valor: 1, fecha: "", metodo: "efectivo", cuenta_id: 0, referencia: "", pedido_remision: "" }, ctx(bod))).ok, false);
  const pr = await pend(await runTool("proponer_precio", { producto_id: p.id, nuevo_precio: 15000 }, ctx(admin, "ops4" + tag)));
  assert.match(pr.summary, /debajo del costo/);
  assert.equal((await executePending(pr, admin)).ok, true);
  assert.equal((await db.select().from(products).where(eq(products.id, p.id)))[0].priceCents, 1_500_000);
  // New customer (salesperson) and product (admin, unique reference).
  const nc = await pend(await runTool("proponer_cliente", { nombre: "Cliente Nuevo " + tag, nit: "900" + tag, ciudad: "Cali", contacto: "", telefono: "", direccion: "", correo: "", dias_credito: 90, cupo: 0 }, ctx(ven, "ops5" + tag)));
  assert.match(nc.summary, /Ya existe «Almacén Sof/);
  assert.doesNotMatch(nc.summary, /90 días/, "credit days are not a salesperson's call");
  assert.equal((await executePending(nc, ven)).ok, true);
  assert.equal((await db.select().from(customers).where(eq(customers.name, "Cliente Nuevo " + tag))).length, 1);
  assert.match(JSON.stringify((await runTool("proponer_producto", { sku: "sof-" + tag, nombre: "x", unidad: "und", categoria: "", precio: 0, costo: 0, minimo: 0, codigo_barras: "" }, ctx(admin))).result), /Ya existe la referencia/);
  const np = await pend(await runTool("proponer_producto", { sku: "SOFN-" + tag, nombre: "Toalla nueva " + tag, unidad: "und", categoria: "Toallas", precio: 20000, costo: 9000, minimo: 10, codigo_barras: "" }, ctx(admin, "ops6" + tag)));
  assert.equal((await executePending(np, admin)).ok, true);
  assert.equal((await db.select().from(products).where(eq(products.sku, "SOFN-" + tag))).length, 1);
  // Return: in review, then 2 good and 1 damaged.
  const rt = await pend(await runTool("proponer_devolucion", { producto_id: p.id, bodega_id: loc.id, cantidad: 3, pedido: String(ord.id), cliente_id: 0, nota: "" }, ctx(bod, "ops7" + tag)));
  assert.equal((await executePending(rt, bod)).ok, true);
  const [ret] = await db.select().from(customerReturns).where(eq(customerReturns.orderId, ord.id));
  assert.equal(ret.status, "pending");
  assert.match(JSON.stringify((await runTool("proponer_revisar_devolucion", { devolucion_id: ret.id, buenas: 1, danadas: 1, nota: "" }, ctx(bod))).result), /debe dar/);
  const rv = await pend(await runTool("proponer_revisar_devolucion", { devolucion_id: ret.id, buenas: 2, danadas: 1, nota: "" }, ctx(bod, "ops8" + tag)));
  assert.equal((await executePending(rv, bod)).ok, true);
  assert.equal(await stock(), before - 3 + 2);
  // Bin, and a test-mode order that saves nothing.
  const bn = await pend(await runTool("proponer_ubicacion", { producto_id: p.id, bodega_id: loc.id, ubicacion: "b-07-1" }, ctx(bod, "ops9" + tag)));
  assert.equal((await executePending(bn, bod)).ok, true);
  assert.equal((await db.select().from(productBins).where(and(eq(productBins.productId, p.id), eq(productBins.locationId, loc.id))))[0].bin, "B-07-1");
  const dry = await pend(await runTool("proponer_pedido", { cliente_id: cust.id, bodega_id: loc.id, lineas: [{ producto_id: p.id, cantidad: 1, precio_unitario: 0 }], referencia_cliente: "", nota: "", autorizar_sobrecupo: false, despachar_de_una: false }, ctx(ven, "ops10" + tag, true)));
  assert.match((await executePending(dry, ven)).text, /Modo ensayo/);
  assert.equal((await db.select().from(orders).where(eq(orders.customerId, cust.id))).length, 2, "original + backorder only");
  // A salesperson cancels her own pending order (the backorder).
  const [back] = await db.select().from(orders).where(and(eq(orders.customerId, cust.id), eq(orders.status, "confirmed")));
  const ca = await pend(await runTool("proponer_anular_pedido", { pedido: String(back.id), motivo: "el cliente ya no lo quiere" }, ctx(ven, "ops11" + tag)));
  assert.equal((await executePending(ca, ven)).ok, true);
  assert.equal((await db.select().from(orders).where(eq(orders.id, back.id)))[0].status, "cancelled");

  // The whole loop by WhatsApp: the model prepares an order with several lines, the person says «sí».
  const convO = "order-chat" + tag;
  const om = script(
    () => [{ type: "tool_use", name: "proponer_pedido", input: { cliente_id: cust.id, bodega_id: loc.id, lineas: [{ producto_id: p.id, cantidad: 2, precio_unitario: 0 }], referencia_cliente: "", nota: "", autorizar_sobrecupo: false, despachar_de_una: false } }],
    () => [{ type: "text", text: "Te preparé el pedido. ¿Confirmo?" }],
  );
  assert.match((await handleIncoming({ conv: convO, channel: "simulador", user: admin, text: "pedido de 2 cobijas para almacén sof", model: om.model })) ?? "", /Confirmo/);
  assert.match((await handleIncoming({ conv: convO, channel: "simulador", user: admin, text: "sí" })) ?? "", /PED-.*creado/);
  assert.equal((await db.select().from(orders).where(and(eq(orders.customerId, cust.id), eq(orders.status, "confirmed")))).length, 1);
  console.log("orders, payments, customers, products, returns OK");

  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });


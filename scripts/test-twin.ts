// Bodega virtual: bins → rack sections, plan validation, the automatic first plan, saving, stock per section
// and live positions of people and Sofía.
import assert from "node:assert/strict";
import { db, sql } from "../src/db";
import { assistantEvents, locations, productBins, products, stockMovements, users } from "../src/db/schema";
import { autoLayout, cleanLayout, locateBin, moduleRect, parseBin, spotPoint, type Rack } from "../src/lib/twin-shape";
import { getLayout, liveActivity, resetLayout, saveLayout, twinStock } from "../src/lib/twin";
import { canAccess } from "../src/lib/auth";
import { hashPassword } from "../src/lib/password";

async function main() {
  /* ── Bins ── */
  assert.deepEqual(parseBin("A-2-3"), { code: "A", module: 2, level: 3 });
  assert.deepEqual(parseBin("a 2"), { code: "A", module: 2, level: null });
  assert.deepEqual(parseBin("B10"), { code: "B", module: 10, level: null });
  assert.equal(parseBin("12"), null);
  assert.equal(parseBin("PASILLOS 3"), null, "a long word is not a rack code");
  const rack = (code: string, modules = 6, extra: Partial<Rack> = {}): Rack => ({ id: "r" + code, kind: "rack", code, x: 1, y: 1, w: 7.2, h: 1.1, modules, levels: 3, heightM: 2.5, ...extra });
  const racks = [rack("A"), rack("B", 4), rack("R1", 5)];
  assert.deepEqual(locateBin("A-2-3", racks), { rackId: "rA", module: 2, level: 3 });
  assert.deepEqual(locateBin("B-9", racks), { rackId: "rB", module: 4, level: undefined }, "past the last section → last section");
  assert.deepEqual(locateBin("R1-3", racks), { rackId: "rR1", module: 3, level: undefined }, "codes with digits");
  assert.equal(locateBin("Z-1", racks), null);
  assert.equal(locateBin(null, racks), null);
  const m2 = moduleRect(racks[0], 2);
  assert.ok(Math.abs(m2.x - 2.2) < 1e-9 && Math.abs(m2.w - 1.2) < 1e-9);
  const vt = rack("V", 4, { w: 1, h: 8 });
  assert.equal(moduleRect(vt, 3).y, 5, "vertical racks split along their length");
  console.log("bins OK");

  /* ── Plan validation and the automatic plan ── */
  assert.throws(() => cleanLayout({ elements: [{ kind: "rack", code: "A" }, { kind: "rack", code: "a" }] }), /dos estanterías/);
  assert.throws(() => cleanLayout({ elements: [{ kind: "rack", code: "" }] }), /código/);
  const c = cleanLayout({ widthM: 10, depthM: 8, elements: [{ kind: "rack", code: "a-1", x: 50, y: -3, w: 4, h: 1, modules: 999, levels: 0 }, { kind: "zona", role: "raro", x: 1, y: 1, w: 30, h: 2 }] });
  const r0 = c.elements[0] as Rack;
  assert.equal(r0.code, "A1"); assert.equal(r0.x, 6, "kept inside the plan"); assert.equal(r0.y, 0);
  assert.equal(r0.modules, 60); assert.equal(r0.levels, 1);
  assert.equal(c.elements[1].kind === "zona" && c.elements[1].role, "otro"); assert.equal(c.elements[1].w, 10);
  const a1 = autoLayout(["A-1", "A-9-2", "C-3", "basura"]);
  const a2 = autoLayout(["A-1", "A-9-2", "C-3", "basura"]);
  assert.deepEqual(a1, a2, "the automatic plan is the same every time (live positions depend on it)");
  const ar = a1.elements.filter((e): e is Rack => e.kind === "rack");
  assert.deepEqual(ar.map((r) => r.code), ["A", "C"]);
  assert.equal(ar[0].modules, 9);
  assert.ok(a1.elements.some((e) => e.kind === "zona" && e.role === "despacho"));
  for (const e of a1.elements) assert.ok(e.x >= 0 && e.y >= 0 && e.x + e.w <= a1.widthM + 1e-9 && e.y + e.h <= a1.depthM + 1e-9, "inside the plan");
  const p = spotPoint(a1, { rackId: ar[0].id, module: 1 });
  assert.ok(p.y > ar[0].y + ar[0].h, "a person picking stands in the aisle");
  const z = spotPoint(a1, { zone: "despacho" });
  assert.ok(z.y > ar[1].y, "dispatch zone point");
  console.log("plan OK");

  /* ── Saved plan, stock per section, live positions ── */
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "TW" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Pedro Bodega", username: "tw" + tag, role: "bodega", passwordHash: hashPassword("x12345678") }).returning();
  const [pa] = await db.insert(products).values({ sku: "TW-A" + tag, name: "Cobija gemela", unit: "und", costCents: 1_000_000, priceCents: 2_000_000, reorderPoint: 5 }).returning();
  const [pb] = await db.insert(products).values({ sku: "TW-B" + tag, name: "Sábana gemela", unit: "und", costCents: 1_000_000, priceCents: 2_000_000 }).returning();
  const [pc] = await db.insert(products).values({ sku: "TW-C" + tag, name: "Toalla sin lugar", unit: "und", costCents: 1_000_000, priceCents: 2_000_000 }).returning();
  await db.insert(stockMovements).values([
    { productId: pa.id, locationId: loc.id, type: "purchase", qtyChange: 4, userId: u.id, createdAt: new Date(Date.now() - 3600e3) },
    { productId: pb.id, locationId: loc.id, type: "purchase", qtyChange: 20, userId: u.id, createdAt: new Date(Date.now() - 3600e3) },
    { productId: pc.id, locationId: loc.id, type: "purchase", qtyChange: 7, userId: u.id, createdAt: new Date(Date.now() - 3600e3) },
  ]);
  await db.insert(productBins).values([{ productId: pa.id, locationId: loc.id, bin: "K-2-1" }, { productId: pb.id, locationId: loc.id, bin: "K-2-3" }]);

  const first = await getLayout(loc.id);
  assert.equal(first.saved, false);
  assert.ok(first.layout.elements.some((e) => e.kind === "rack" && e.code === "K"), "drawn from the bins in use");
  const saved = await saveLayout(loc.id, { widthM: 20, depthM: 12, elements: [
    { id: "k", kind: "rack", code: "K", x: 2, y: 2, w: 6, h: 1, modules: 5, levels: 3, heightM: 3 },
    { id: "rec", kind: "zona", role: "recepcion", label: "Muelle", x: 2, y: 8, w: 5, h: 3 },
    { id: "of", kind: "zona", role: "oficina", label: "Oficina", x: 14, y: 1, w: 5, h: 3 },
  ] }, u.id);
  assert.equal(saved.elements.length, 3);
  const again = await getLayout(loc.id);
  assert.equal(again.saved, true); assert.equal(again.layout.widthM, 20);

  const st = await twinStock(loc.id, again.layout);
  assert.deepEqual(st.cells["k:2"].map((i) => [i.name, i.level, i.low]), [["Cobija gemela", 1, true], ["Sábana gemela", 3, false]]);
  assert.deepEqual(st.unplaced.map((i) => i.name), ["Toalla sin lugar"]);
  assert.equal(st.units, 31); assert.equal(st.skus, 3);

  // A dispatch a few minutes ago puts the person at the product's rack section; a receipt without bin, in reception.
  await db.insert(stockMovements).values({ productId: pc.id, locationId: loc.id, type: "purchase", qtyChange: 3, userId: u.id, createdAt: new Date(Date.now() - 10 * 60e3) });
  let live = await liveActivity(loc.id, again.layout);
  let pedro = live.actors.find((a) => a.key === "u" + u.id)!;
  assert.deepEqual(pedro.spot, { zone: "recepcion" }); assert.equal(pedro.active, true);
  await db.insert(stockMovements).values({ productId: pb.id, locationId: loc.id, type: "sale", qtyChange: -2, userId: u.id, note: "Registrado por WhatsApp (Sofía)", createdAt: new Date(Date.now() - 60e3) });
  live = await liveActivity(loc.id, again.layout);
  pedro = live.actors.find((a) => a.key === "u" + u.id)!;
  assert.deepEqual(pedro.spot, { rackId: "k", module: 2, level: 3 });
  assert.ok(pedro.viaSofia, "marked as done through Sofía");
  assert.match(pedro.text, /Despachó 2 und de Sábana gemela/);

  // Sofía: a tool call about a product of this warehouse puts her at its section; one about another warehouse doesn't count.
  const run = "tw-run-" + tag;
  await db.insert(assistantEvents).values({ runId: run, conv: "tw" + tag, userId: u.id, channel: "simulador", type: "tool", text: "buscar_productos",
    data: { entrada: { texto: "cobija gemela" }, ok: true, resultado: { resultados: [{ producto_id: pa.id, existencias: [{ bodega_id: loc.id }] }] } } });
  live = await liveActivity(loc.id, again.layout);
  const sofia = live.actors[0];
  assert.equal(sofia.kind, "sofia"); assert.equal(sofia.active, true);
  assert.deepEqual(sofia.spot, { rackId: "k", module: 2, level: 1 });
  assert.match(sofia.text, /Buscando un producto: Cobija gemela para Pedro/);
  await db.insert(assistantEvents).values({ runId: run + "b", conv: "tw" + tag, userId: u.id, channel: "simulador", type: "tool", text: "proponer_entrada",
    data: { entrada: { producto_id: pb.id, bodega_id: loc.id + 999, cantidad: 1 }, ok: true, resultado: {} } });
  live = await liveActivity(loc.id, again.layout);
  assert.deepEqual(live.actors[0].spot, { rackId: "k", module: 2, level: 1 }, "an action in another warehouse doesn't move her here");
  assert.ok(live.feed.length >= 3);

  await resetLayout(loc.id);
  assert.equal((await getLayout(loc.id)).saved, false);

  /* ── Access ── */
  assert.equal(canAccess("vendedor", "/bodega-virtual"), false);
  assert.equal(canAccess("vendedor", "/api/twin"), false);
  assert.equal(canAccess("bodega", "/bodega-virtual"), true);
  console.log("live OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

// Fabric by the roll: every roll of a product measures the same, so stock in meters = rolls × meters per roll.
// Reading the length from a name, the totals, saving from the «Metros por rollo» page, the product form, and
// refusing to unify rolls of different lengths. Runs against the local database (each run tags its data).
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { locations, products, stockMovements } from "../src/db/schema";
import { recordMovement } from "../src/lib/inventory";
import { metersFromName, metersText, rollMeters } from "../src/lib/units";
import { productSchema, toRow } from "../src/lib/product-form";
import { meterHistory, rollProducts, rollTotals, saveRollMeters } from "../src/lib/roll-meters";
import { reverseMovement } from "../src/lib/control";
import { unifyAsNew } from "../src/lib/merge-products";
import { InventoryError } from "../src/lib/errors";

async function main() {
  /* ── Pure helpers ── */
  assert.equal(metersFromName("Tela embosada 1 cm beige (rollo 100 m)"), 100);
  assert.equal(metersFromName("Tela polar rollo de 50 mts"), 50);
  assert.equal(metersFromName("Lona x 72,5 metros"), 72.5);
  assert.equal(metersFromName("Rollo lino gris claro 1,50m"), null, "a width is not a roll length");
  assert.equal(metersFromName("Tela embosada 2 cm unicolor lila"), null);
  assert.equal(rollMeters(18, "rollo", 100), 1800);
  assert.equal(rollMeters(18, "und", 100), null, "only rolls have meters");
  assert.equal(rollMeters(18, "rollo", null), null);
  assert.equal(metersText(847, "rollo", 72), "60.984 m");
  assert.equal(metersText(3, "rollo", null), "");

  /* ── Product form: meters stay only on rolls ── */
  const base = { sku: "X", name: "X", reorderPoint: "0" };
  assert.equal(toRow(productSchema.parse({ ...base, unit: "rollo", metersPerRoll: "72,5" }), false).metersPerRoll, 72.5);
  assert.equal(toRow(productSchema.parse({ ...base, unit: "m", metersPerRoll: "100" }), false).metersPerRoll, null);
  assert.equal(toRow(productSchema.parse({ ...base, unit: "rollo", metersPerRoll: "" }), false).metersPerRoll, null);
  assert.equal(productSchema.safeParse({ ...base, unit: "rollo", metersPerRoll: "0" }).success, false);
  console.log("helpers OK");

  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "MTS" + tag }).returning();
  const mk = async (name: string, unit: string, qty: number, metersPerRoll: number | null = null) => {
    const [p] = await db.insert(products).values({ sku: `MTS-${tag}-${name.slice(0, 12).replace(/\W+/g, "")}-${Math.random().toString(36).slice(2, 6)}`, name: `${name} ${tag}`, unit, metersPerRoll }).returning();
    if (qty) await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: qty, reference: "Prueba" });
    return p;
  };
  const before = await rollTotals();

  const a = await mk("Tela prueba A (rollo 100 m)", "rollo", 18);
  const b = await mk("Tela prueba B", "rollo", 10, 50);
  const c = await mk("Rollo prueba C", "und", 4);
  const meterFabric = await mk("Tela prueba por metro", "m", 300);

  /* ── The page's list: rolls, plus «unidad» products whose name says rollo; suggestions from the name ── */
  const list = (await rollProducts()).filter((r) => r.name.endsWith(tag));
  const ra = list.find((r) => r.id === a.id)!, rb = list.find((r) => r.id === b.id)!, rc = list.find((r) => r.id === c.id)!;
  assert.equal(ra.suggested, 100);
  assert.equal(ra.metersPerRoll, null);
  assert.equal(rb.metersPerRoll, 50);
  assert.equal(rc.looksLikeRoll, true);
  assert.ok(!list.some((r) => r.id === meterFabric.id), "fabric already in meters is not listed");

  let t = await rollTotals();
  assert.equal(t.products - before.products, 2);
  assert.equal(t.rolls - before.rolls, 28);
  assert.equal(t.meters - before.meters, 500, "only B has meters yet");
  assert.equal(t.missing - before.missing, 1);

  /* ── Saving the page ── */
  const n = await saveRollMeters([{ id: a.id, metersPerRoll: 100 }, { id: b.id, metersPerRoll: 50 }, { id: c.id, metersPerRoll: 25, toRoll: true }]);
  assert.equal(n, 2, "B did not change");
  const [ca] = await db.select().from(products).where(eq(products.id, c.id));
  assert.equal(ca.unit, "rollo");
  assert.equal(ca.metersPerRoll, 25);
  t = await rollTotals();
  assert.equal(t.rolls - before.rolls, 32, "C's 4 units are now 4 rolls; quantities never change");
  assert.equal(t.meters - before.meters, 1800 + 500 + 100);
  assert.equal(t.missing - before.missing, 0);
  const moves = await db.select().from(stockMovements).where(inArray(stockMovements.productId, [a.id, b.id, c.id]));
  assert.equal(moves.length, 3, "saving meters writes no movements");

  // A blank box clears the meters; a non-roll unit never keeps meters.
  await saveRollMeters([{ id: b.id, metersPerRoll: null }, { id: meterFabric.id, metersPerRoll: 99 }]);
  const [cb] = await db.select().from(products).where(eq(products.id, b.id));
  const [cm] = await db.select().from(products).where(eq(products.id, meterFabric.id));
  assert.equal(cb.metersPerRoll, null);
  assert.equal(cm.metersPerRoll, null);
  await saveRollMeters([{ id: b.id, metersPerRoll: 50 }]);

  // The database itself refuses zero or negative meters.
  await assert.rejects(db.update(products).set({ metersPerRoll: 0 }).where(eq(products.id, a.id)));
  console.log("page OK");

  /* ── Unifying: rolls of different lengths are refused; same length carries over ── */
  await assert.rejects(unifyAsNew({ ids: [a.id, b.id], name: `Tela prueba unida ${tag}`, userId: null as never }), (e: unknown) => e instanceof InventoryError && /miden distinto/.test((e as Error).message));
  const d = await mk("Tela prueba D", "rollo", 2, 100);
  const r = await unifyAsNew({ ids: [a.id, d.id], name: `Tela prueba unida ${tag}`, userId: null as never });
  const [u] = await db.select().from(products).where(eq(products.id, r.target));
  assert.equal(u.metersPerRoll, 100);
  assert.equal(rollMeters(20, u.unit, u.metersPerRoll), 2000);
  console.log("unify OK");

  /* ── Average meters per roll (rolls that vary, e.g. jacquard) ── */
  assert.equal(metersText(845, "rollo", 72.189, true), "≈ 61.000 m");
  const J = await mk("Jacquard prueba", "rollo", 845);
  await saveRollMeters([{ id: J.id, mode: "promedio", metersPerRoll: null, totalMeters: 61000 }]);
  const cur = async () => (await db.select().from(products).where(eq(products.id, J.id)))[0];
  let j = await cur();
  assert.equal(j.metersAvg, true);
  assert.equal(j.metersPerRoll, 72.189, "61.000 m ÷ 845 rollos");
  // An entry with its total meters blends into the average, like the average cost.
  const entry = await recordMovement({ productId: J.id, locationId: loc.id, type: "purchase", quantity: 200, meters: 15000, reference: "CONT-1" });
  j = await cur();
  const blended = Math.round(((845 * 72.189 + 15000) / 1045) * 1000) / 1000;
  assert.equal(j.metersPerRoll, blended);
  const [em] = await db.select().from(stockMovements).where(eq(stockMovements.id, entry));
  assert.equal(em.meters, 15000, "the movement keeps its meters");
  // An entry without meters, and rolls going out, keep the average.
  await recordMovement({ productId: J.id, locationId: loc.id, type: "purchase", quantity: 5 });
  await recordMovement({ productId: J.id, locationId: loc.id, type: "adjustment", quantity: -50, reason: "dano" });
  assert.equal((await cur()).metersPerRoll, blended);
  // Undoing the entry takes its meters back out of what is left (1000 rolls → 800).
  await reverseMovement(entry, null as never, "prueba de anulación");
  j = await cur();
  assert.equal(j.metersPerRoll, Math.round(((1000 * blended - 15000) / 800) * 1000) / 1000);
  // Measuring the real total recalibrates; bad meters are refused.
  await saveRollMeters([{ id: J.id, mode: "promedio", metersPerRoll: j.metersPerRoll, totalMeters: 56000 }]);
  assert.equal((await cur()).metersPerRoll, 70);
  await assert.rejects(recordMovement({ productId: J.id, locationId: loc.id, type: "purchase", quantity: 2, meters: 0 }), InventoryError);
  await assert.rejects(recordMovement({ productId: J.id, locationId: loc.id, type: "purchase", quantity: 1, meters: 500000 }), /por rollo/);
  const empty = await mk("Jacquard vacío", "rollo", 0);
  await assert.rejects(saveRollMeters([{ id: empty.id, mode: "promedio", metersPerRoll: null, totalMeters: 100 }]), /no tiene rollos/);
  const hist = await meterHistory(J.id);
  assert.ok(hist.length >= 4, "measure, entry, reversal, measure");
  assert.match(hist.at(-1)!.ref!, /Medición: 61\.000 m en 845 rollos/);
  assert.ok(hist.some((h) => /Entrada CONT-1: 200 rollos, 15\.000 m/.test(h.ref ?? "")));
  assert.equal((await rollTotals()).approx, true);
  // A fixed-length fabric ignores meters on entries.
  const beforeA = (await db.select().from(products).where(eq(products.id, d.id)))[0].metersPerRoll;
  const fm = await recordMovement({ productId: d.id, locationId: loc.id, type: "purchase", quantity: 3, meters: 999 });
  assert.equal((await db.select().from(products).where(eq(products.id, d.id)))[0].metersPerRoll, beforeA);
  assert.equal((await db.select().from(stockMovements).where(eq(stockMovements.id, fm)))[0].meters, null);
  // Back to fixed keeps the number but stops blending.
  await saveRollMeters([{ id: J.id, mode: "fijo", metersPerRoll: 70 }]);
  j = await cur();
  assert.equal(j.metersAvg, false);
  console.log("average OK");

  console.log("roll meters OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

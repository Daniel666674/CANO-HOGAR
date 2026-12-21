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
import { rollProducts, rollTotals, saveRollMeters } from "../src/lib/roll-meters";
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

  console.log("roll meters OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

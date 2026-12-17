// Unifying products: fabric rolls created once per color become one general product. Stock adds up, history and
// documents move over, the weighted cost is kept, the old codes still lead to the product that stayed.
// Runs against the local database (each run tags its data).
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { customers, locations, orderLines, priceListItems, priceLists, productBins, products, purchaseOrderLines, purchaseOrders, stockMovements, suppliers, users, counts, countLines } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { recordMovement, findByCode, stockByLocation } from "../src/lib/inventory";
import { resolveCode } from "../src/lib/codes";
import { createOrder } from "../src/lib/sales";
import { baseName, ignoreSet, mergeProducts, suggestions, current, unifyAsNew, history, productsByCodes } from "../src/lib/merge-products";

async function main() {
  /* ── Names ── */
  assert.equal(baseName("Tela Polar Azul Rey"), "Tela Polar");
  assert.equal(baseName("Tela embosada 1cm"), "Tela embosada");
  assert.equal(baseName("Tela embosada 2 cm"), "Tela embosada");
  assert.equal(baseName("Tela embosada estampada"), "Tela embosada");
  assert.equal(baseName("Tela antifluido color vinotinto"), "Tela antifluido");
  assert.equal(baseName("Tela peluche - Beige"), "Tela peluche");
  assert.equal(baseName("Tela peluche #a1b2c3"), "Tela peluche");
  assert.equal(baseName("Tela toalla 150 x 200 lisa"), "Tela toalla");
  assert.equal(baseName("Tela premium polar", ignoreSet("premium, nueva")), "Tela polar");
  assert.equal(baseName("Rojo"), "Rojo", "never leaves an empty name");
  // The owner's real products.
  for (const n of ["Tela embosada", "Tela embosada 1 cm verde botella (rollo 100 m)", "Tela embosada 2 cm unicolor verde botella", "Tela embosada rollo"])
    assert.equal(baseName(n), "Tela embosada", n);
  assert.equal(baseName("Rollo lino gris claro 1,50m"), "Rollo lino", "packing as the first word stays");
  console.log("names OK");

  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "UNIF" + tag }).returning();
  const [loc2] = await db.insert(locations).values({ name: "UNIF2" + tag }).returning();
  const [admin] = await db.insert(users).values({ name: "Admin " + tag, username: "un" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [sup] = await db.insert(suppliers).values({ name: "Textiles " + tag }).returning();
  const mk = (color: string, cost: number, extra: Partial<typeof products.$inferInsert> = {}) =>
    db.insert(products).values({ sku: `TP${tag}${color.slice(0, 2).toUpperCase()}`, name: `Tela Merge${tag} ${color}`, unit: "m", category: "Telas", costCents: cost, priceCents: 20_000, reorderPoint: 10, ...extra }).returning().then((r) => r[0]);
  const azul = await mk("azul", 10_000, { barcode: "77" + tag + "1" });
  const rojo = await mk("rojo", 13_000, { barcode: "77" + tag + "2", supplierId: sup.id });
  const verde = await mk("verde", 16_000);
  const unidades = await mk("negro", 9_000, { unit: "und", sku: `TPU${tag}` });

  await recordMovement({ productId: azul.id, locationId: loc.id, type: "purchase", quantity: 100 });
  await recordMovement({ productId: rojo.id, locationId: loc.id, type: "purchase", quantity: 50 });
  await recordMovement({ productId: rojo.id, locationId: loc2.id, type: "purchase", quantity: 50 });
  // verde: no stock — doesn't weigh on the cost.

  /* ── Suggestions ── */
  const groups = await suggestions({ fabrics: true });
  const g = groups.find((x) => x.name === `Tela Merge${tag}` && x.unit === "m");
  assert.ok(g, "the three colors in meters form one group");
  assert.deepEqual(g!.members.filter((m) => m.ok).map((m) => m.id).sort(), [azul.id, rojo.id, verde.id].sort());
  assert.equal(g!.qty, 200);
  const odd = g!.members.find((m) => m.id === unidades.id);
  assert.ok(odd && !odd.ok && /und/.test(odd.why ?? ""), "a different unit is shown but cannot be joined");
  console.log("suggestions OK");

  /* ── Documents that point to the colors ── */
  const [cust] = await db.insert(customers).values({ name: "Cliente " + tag }).returning();
  const order = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: rojo.id, qty: 5 }], userId: admin.id, allowPrices: false });
  const [po] = await db.insert(purchaseOrders).values({ supplierId: sup.id, locationId: loc.id }).returning();
  await db.insert(purchaseOrderLines).values([{ poId: po.id, productId: azul.id, qtyOrdered: 30 }, { poId: po.id, productId: rojo.id, qtyOrdered: 20, qtyReceived: 5 }]);
  const [list] = await db.insert(priceLists).values({ name: "Lista " + tag }).returning();
  await db.insert(priceListItems).values([{ listId: list.id, productId: azul.id, priceCents: 18_000 }, { listId: list.id, productId: rojo.id, priceCents: 17_000 }, ]);
  await db.insert(productBins).values([{ productId: azul.id, locationId: loc.id, bin: "A-1" }, { productId: rojo.id, locationId: loc.id, bin: "B-2" }, { productId: rojo.id, locationId: loc2.id, bin: "C-3" }]);

  /* ── Refusals ── */
  await assert.rejects(mergeProducts({ targetId: azul.id, sourceIds: [unidades.id], userId: admin.id }), /otra unidad/);
  await assert.rejects(mergeProducts({ targetId: azul.id, sourceIds: [azul.id], userId: admin.id }), /al menos otro/);
  const [cnt] = await db.insert(counts).values({ locationId: loc.id, createdBy: admin.id }).returning();
  await db.insert(countLines).values({ countId: cnt.id, productId: verde.id, counted: 0 });
  await assert.rejects(mergeProducts({ targetId: azul.id, sourceIds: [verde.id], userId: admin.id }), /conteo físico en curso/);
  await db.delete(countLines).where(eq(countLines.countId, cnt.id));
  await db.delete(counts).where(eq(counts.id, cnt.id));
  console.log("refusals OK");

  /* ── The merge ── */
  const r = await mergeProducts({ targetId: azul.id, sourceIds: [rojo.id, verde.id], name: `  Tela Merge${tag}  general `, userId: admin.id });
  assert.equal(r.name, `Tela Merge${tag} general`);
  assert.equal(r.merged, 2);
  assert.equal(r.qty, 200, "stock is the sum of all colors (an undispatched order does not move stock)");
  const [t] = await db.select().from(products).where(eq(products.id, azul.id));
  assert.equal(t.name, `Tela Merge${tag} general`);
  assert.equal(t.costCents, Math.round((100 * 10_000 + 100 * 13_000) / 200), "weighted by units in stock");
  assert.equal(t.reorderPoint, 30);
  assert.equal(t.supplierId, sup.id, "supplier taken from a color that had one");
  const gone = await db.select().from(products).where(inArray(products.id, [rojo.id, verde.id]));
  assert.ok(gone.every((p) => !p.active && p.mergedInto === azul.id && p.mergedAt));
  const left = await db.select({ id: stockMovements.id }).from(stockMovements).where(inArray(stockMovements.productId, [rojo.id, verde.id]));
  assert.equal(left.length, 0, "all stock history moved");
  const byLoc = await stockByLocation(azul.id);
  assert.equal(byLoc.find((l) => l.id === loc2.id)?.qty, 50, "stock per warehouse kept");
  const [ol] = await db.select().from(orderLines).where(eq(orderLines.orderId, order));
  assert.equal(ol.productId, azul.id);
  const pol = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po.id));
  assert.equal(pol.length, 1, "purchase-order lines add up into one");
  assert.equal(Number(pol[0].qtyOrdered), 50);
  assert.equal(Number(pol[0].qtyReceived), 5);
  const pli = await db.select().from(priceListItems).where(eq(priceListItems.listId, list.id));
  assert.deepEqual(pli.map((x) => [x.productId, x.priceCents]), [[azul.id, 18_000]], "the target's own list price wins");
  const bins = await db.select().from(productBins).where(eq(productBins.productId, azul.id));
  assert.equal(bins.find((b) => b.locationId === loc.id)?.bin, "A-1");
  assert.equal(bins.find((b) => b.locationId === loc2.id)?.bin, "C-3", "a bin in another warehouse moves over");
  console.log("merge OK");

  /* ── Old codes lead to the product that stayed ── */
  assert.equal((await resolveCode("77" + tag + "2"))?.productId, azul.id);
  assert.equal((await resolveCode(rojo.sku.toLowerCase()))?.productId, azul.id);
  assert.equal(await findByCode("77" + tag + "2"), azul.id);
  assert.equal(await findByCode(verde.sku), azul.id);
  assert.equal(await current(rojo.id), azul.id);
  await assert.rejects(mergeProducts({ targetId: azul.id, sourceIds: [rojo.id], userId: admin.id }), /ya fue unificado/);

  /* ── Merging the survivor again re-points the earlier ones ── */
  const morado = await mk("morado", 10_000);
  await recordMovement({ productId: morado.id, locationId: loc.id, type: "purchase", quantity: 10 });
  await mergeProducts({ targetId: morado.id, sourceIds: [azul.id], userId: admin.id });
  assert.equal(await current(rojo.id), morado.id, "chains collapse to the last product that stayed");
  assert.equal(await findByCode("77" + tag + "1"), morado.id);
  console.log("codes OK");

  /* ── The owner's example: one new product with a new SKU, none of the old ones as main ── */
  const mkE = (suffix: string, cost: number, extra: Partial<typeof products.$inferInsert> = {}) =>
    db.insert(products).values({ sku: `EMB${tag}${suffix}`, name: `Tela embosada${tag} ${suffix}`, unit: "m", category: "Telas", costCents: cost, priceCents: 15_000, ...extra }).returning().then((r) => r[0]);
  const e1 = await mkE("1cm", 8_000, { barcode: "88" + tag + "1" });
  const e2 = await mkE("2cm", 11_000, { priceCents: 18_000 });
  const e3 = await mkE("estampada", 9_000);
  await recordMovement({ productId: e1.id, locationId: loc.id, type: "purchase", quantity: 30 });
  await recordMovement({ productId: e2.id, locationId: loc.id, type: "purchase", quantity: 90 });
  const sg = (await suggestions({ fabrics: true, q: `embosada${tag}` }));
  assert.equal(sg.length, 1);
  assert.equal(sg[0].name, `Tela embosada${tag}`);
  assert.equal(sg[0].members.length, 3);
  assert.equal(sg[0].sku, `TELA-EMBOSADA${tag}`);
  assert.equal(sg[0].priceCents, 18_000, "price of the one with most stock");
  await db.insert(products).values({ sku: `TELA-EMBOSADA${tag}`, name: `Ocupa el SKU ${tag}`, unit: "und", active: false });
  await assert.rejects(unifyAsNew({ ids: [e1.id, e2.id, e3.id], name: `Tela embosada${tag}`, sku: `tela-embosada${tag}`, userId: admin.id }), /ya la usa/);
  assert.equal((await suggestions({ fabrics: true, q: `embosada${tag}` })).find((x) => x.name === `Tela embosada${tag}`)?.sku, `TELA-EMBOSADA${tag}-2`, "a free SKU is suggested");
  const u = await unifyAsNew({ ids: [e1.id, e2.id, e3.id], name: `Tela embosada${tag}`, sku: "", priceCents: 20_000, userId: admin.id });
  assert.equal(u.sku, `TELA-EMBOSADA${tag}-2`);
  assert.equal(u.merged, 3);
  assert.equal(u.qty, 120);
  const [nu] = await db.select().from(products).where(eq(products.id, u.target));
  assert.ok(![e1.sku, e2.sku, e3.sku].includes(nu.sku), "none of the old SKUs is the main one");
  assert.equal(nu.costCents, Math.round((30 * 8_000 + 90 * 11_000) / 120));
  assert.equal(nu.priceCents, 20_000);
  assert.equal(nu.category, "Telas");
  assert.equal(nu.active, true);
  assert.equal(await findByCode("88" + tag + "1"), nu.id, "old barcode still works");
  assert.equal(await findByCode(e3.sku), nu.id, "old SKU still works");
  assert.equal((await resolveCode(e2.sku))?.productId, nu.id);
  const h = await history(50);
  assert.deepEqual(h.find((x) => x.id === nu.id)?.old.map((o) => o.sku).sort(), [e1.sku, e2.sku, e3.sku].sort());
  const rest = await suggestions({ fabrics: true, q: `embosada${tag}` });
  assert.equal(rest.length, 0, JSON.stringify(rest.map((g) => g.members.map((m) => m.name))));
  // Leftovers join the product that already has the clean SKU (it keeps it), together with another earlier unification.
  const [rolloU] = await db.insert(products).values({ sku: `TELA-EMBOSADA${tag}-2-ROLLO`, name: `Tela embosada${tag} rollo`, unit: "m", costCents: 10_000 }).returning();
  const l1 = await mkE("1 cm verde botella (rollo 100 m)".replace(/ /g, " "), 9_500);
  await recordMovement({ productId: rolloU.id, locationId: loc.id, type: "purchase", quantity: 400 });
  await recordMovement({ productId: l1.id, locationId: loc.id, type: "purchase", quantity: 7 });
  const again = (await suggestions({ fabrics: true, q: `embosada${tag}` }));
  assert.equal(again.length, 1, JSON.stringify(again.map((g) => g.name)));
  assert.equal(again[0].sku, nu.sku, "keeps the clean SKU already in use");
  const u2 = await unifyAsNew({ ids: again[0].members.filter((m) => m.ok).map((m) => m.id), name: again[0].name, sku: again[0].sku, userId: admin.id });
  assert.equal(u2.target, nu.id, "joins the existing product, no new one");
  assert.equal(u2.qty, 527);
  assert.equal(await findByCode(e1.sku), nu.id, "older codes still lead there");
  assert.equal(await findByCode(rolloU.sku), nu.id);
  assert.equal((await suggestions({ fabrics: true, q: `embosada${tag}` })).length, 0);
  // By hand: codes typed, unknown ones reported.
  const k1 = await mkE("A", 1_000), k2 = await mkE("B", 1_000);
  const byCode = await productsByCodes(`${k1.sku}, ${k2.sku.toLowerCase()}, NOEXISTE${tag}`);
  assert.deepEqual(byCode, { found: [k1.id, k2.id], unknown: [`NOEXISTE${tag}`] });
  await assert.rejects(unifyAsNew({ ids: [k1.id], name: "Solo uno", userId: admin.id }), /al menos dos/);
  console.log("unify as new OK");
  console.log("merge-products OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

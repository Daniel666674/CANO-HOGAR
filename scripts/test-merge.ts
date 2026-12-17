// Unifying products: a fabric created once per COLOR becomes one product (thickness, size and finish stay apart).
// Stock adds up, history and documents move over, the weighted cost is kept, the old codes still lead to the product
// that stayed — and a unification can be undone exactly, or separated when it was made before the record existed.
// Runs against the local database (each run tags its data).
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import { customers, locations, orderLines, priceListItems, priceLists, productBins, products, purchaseOrderLines, purchaseOrders, stockMovements, suppliers, users, counts, countLines, productMerges, productMergeMoves } from "../src/db/schema";
import { hashPassword } from "../src/lib/password";
import { recordMovement, findByCode, stockByLocation } from "../src/lib/inventory";
import { resolveCode } from "../src/lib/codes";
import { createOrder } from "../src/lib/sales";
import { baseName, ignoreSet, mergeProducts, suggestions, current, unifyAsNew, history, productsByCodes, undoMerge, separate, undoable } from "../src/lib/merge-products";

async function main() {
  /* ── Names ── */
  assert.equal(baseName("Tela Polar Azul Rey"), "Tela Polar");
  // Thickness, size and finish make a different product; colors, "unicolor" and the packing do not.
  assert.equal(baseName("Tela embosada 1cm"), "Tela embosada 1 cm");
  assert.equal(baseName("Tela embosada 2 cm"), "Tela embosada 2 cm");
  assert.equal(baseName("Tela embosada estampada"), "Tela embosada estampada");
  assert.equal(baseName("Tela embosada estampada roja"), "Tela embosada estampada");
  assert.equal(baseName("Tela antifluido color vinotinto"), "Tela antifluido");
  assert.equal(baseName("Tela peluche - Beige"), "Tela peluche");
  assert.equal(baseName("Tela peluche #a1b2c3"), "Tela peluche");
  assert.equal(baseName("Tela toalla 150 x 200 lisa"), "Tela toalla 150x200");
  assert.equal(baseName("Tela premium polar", ignoreSet("premium, nueva")), "Tela polar");
  assert.equal(baseName("Rojo"), "Rojo", "never leaves an empty name");
  // The owner's real products: 1 cm and 2 cm are different products.
  assert.equal(baseName("Tela embosada 1 cm verde botella (rollo 100 m)"), "Tela embosada 1 cm");
  assert.equal(baseName("Tela embosada 1CM Azul Rey"), "Tela embosada 1 cm");
  assert.equal(baseName("Tela embosada 2 cm unicolor verde botella"), "Tela embosada 2 cm");
  assert.equal(baseName("Tela Embosada 2cm - Beige"), "Tela Embosada 2 cm");
  assert.equal(baseName("Tela embosada 1.5 cm x 50 metros negra"), "Tela embosada 1,5 cm", "the roll length is packing");
  assert.equal(baseName("Tela embosada rollo"), "Tela embosada");
  assert.equal(baseName("Rollo lino gris claro 1,50m"), "Rollo lino 1,50 m", "packing as the first word stays; the width stays");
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

  /* ── The owner's example: colors join; 1 cm, 2 cm and estampada stay three products ── */
  const mkE = (suffix: string, cost: number, extra: Partial<typeof products.$inferInsert> = {}) =>
    db.insert(products).values({ sku: `EMB${tag}${suffix.replace(/\W+/g, "").slice(0, 12).toUpperCase()}`, name: `Tela embosada${tag} ${suffix}`, unit: "m", category: "Telas", costCents: cost, priceCents: 15_000, ...extra }).returning().then((r) => r[0]);
  const v1 = await mkE("1 cm verde botella (rollo 100 m)", 8_000, { barcode: "88" + tag + "1" });
  const a1 = await mkE("1cm azul rey", 10_000, { priceCents: 18_000 });
  const r2 = await mkE("2 cm rojo", 11_000);
  const u2v = await mkE("2 cm unicolor verde botella", 12_000);
  const es1 = await mkE("estampada roja", 9_000);
  const es2 = await mkE("estampada azul", 9_000);
  for (const [p, n] of [[v1, 30], [a1, 90], [r2, 40], [u2v, 2], [es1, 5], [es2, 5]] as const) await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: n });
  const sg = (await suggestions({ fabrics: true, q: `embosada${tag}` }));
  assert.deepEqual(sg.map((x) => [x.name, x.members.map((m) => m.id).sort()]).sort(), [
    [`Tela embosada${tag} 1 cm`, [v1.id, a1.id].sort()], [`Tela embosada${tag} 2 cm`, [r2.id, u2v.id].sort()], [`Tela embosada${tag} estampada`, [es1.id, es2.id].sort()],
  ].sort(), "three products, never one");
  const g1 = sg.find((x) => x.name.endsWith("1 cm"))!;
  assert.equal(g1.sku, `TELA-EMBOSADA${tag}-1-CM`);
  assert.equal(g1.priceCents, 18_000, "price of the one with most stock");
  assert.ok(!g1.warn);
  await db.insert(products).values({ sku: `TELA-EMBOSADA${tag}-1-CM`, name: `Ocupa el SKU ${tag}`, unit: "und", active: false });
  await assert.rejects(unifyAsNew({ ids: [v1.id, a1.id], name: g1.name, sku: `tela-embosada${tag}-1-cm`, userId: admin.id }), /ya la usa/);
  assert.equal((await suggestions({ fabrics: true, q: `embosada${tag}` })).find((x) => x.name === g1.name)?.sku, `TELA-EMBOSADA${tag}-1-CM-2`, "a free SKU is suggested");

  // Documents of both colors, to check the undo puts each back exactly.
  const order2 = await createOrder({ customerId: cust.id, locationId: loc.id, lines: [{ productId: v1.id, qty: 3 }], userId: admin.id, allowPrices: false });
  const [po2] = await db.insert(purchaseOrders).values({ supplierId: sup.id, locationId: loc.id }).returning();
  await db.insert(purchaseOrderLines).values([{ poId: po2.id, productId: a1.id, qtyOrdered: 10 }, { poId: po2.id, productId: v1.id, qtyOrdered: 4, qtyReceived: 1 }]);
  await db.insert(priceListItems).values([{ listId: list.id, productId: a1.id, priceCents: 17_500 }, { listId: list.id, productId: v1.id, priceCents: 16_000 }]);
  await db.insert(productBins).values([{ productId: a1.id, locationId: loc.id, bin: "E-1" }, { productId: v1.id, locationId: loc.id, bin: "E-2" }]);
  const before = async () => ({
    stock: [Number((await stockByLocation(v1.id)).find((l) => l.id === loc.id)?.qty), Number((await stockByLocation(a1.id)).find((l) => l.id === loc.id)?.qty)],
    order: (await db.select().from(orderLines).where(eq(orderLines.orderId, order2)))[0].productId,
    po: (await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.poId, po2.id))).map((l) => [l.productId, Number(l.qtyOrdered), Number(l.qtyReceived)]).sort(),
    prices: (await db.select().from(priceListItems).where(inArray(priceListItems.productId, [v1.id, a1.id]))).map((x) => [x.productId, x.priceCents]).sort(),
    bins: (await db.select().from(productBins).where(inArray(productBins.productId, [v1.id, a1.id]))).map((x) => [x.productId, x.bin]).sort(),
    cost: (await db.select().from(products).where(inArray(products.id, [v1.id, a1.id]))).map((x) => [x.id, x.costCents, x.active, x.mergedInto]).sort(),
  });
  const was = await before();

  const u = await unifyAsNew({ ids: [v1.id, a1.id], name: g1.name, sku: "", priceCents: 20_000, userId: admin.id });
  assert.equal(u.sku, `TELA-EMBOSADA${tag}-1-CM-2`);
  assert.equal(u.qty, 120);
  const [nu] = await db.select().from(products).where(eq(products.id, u.target));
  assert.equal(nu.costCents, Math.round((30 * 8_000 + 90 * 10_000) / 120));
  assert.equal(nu.priceCents, 20_000);
  assert.equal(await findByCode("88" + tag + "1"), nu.id, "old barcode still works");
  assert.equal((await resolveCode(a1.sku))?.productId, nu.id);
  assert.deepEqual((await history(50)).find((x) => x.id === nu.id)?.old.map((o) => o.sku).sort(), [v1.sku, a1.sku].sort());
  assert.equal((await undoable([nu.id])).get(nu.id), u.mergeId);
  // A sale made on the unified product after the unification stays on it after the undo.
  await recordMovement({ productId: nu.id, locationId: loc.id, type: "sale", quantity: 1 });
  console.log("unify as new OK");

  /* ── Undo: everything back, exactly ── */
  await assert.rejects(undoMerge(999999, admin.id), /no encontrada/);
  const un = await undoMerge(u.mergeId, admin.id);
  assert.equal(un.restored, 2);
  assert.deepEqual(await before(), was, "stock, order, purchase order, prices, bins and cost back as they were");
  assert.equal(await findByCode("88" + tag + "1"), v1.id, "the barcode leads to its own product again");
  assert.equal((await resolveCode(a1.sku))?.productId, a1.id);
  const [nu2] = await db.select().from(products).where(eq(products.id, nu.id));
  assert.equal(nu2.active, true, "the unified product keeps the sale made on it, so it stays");
  assert.equal(Number((await stockByLocation(nu.id)).find((l) => l.id === loc.id)?.qty), -1);
  await assert.rejects(undoMerge(u.mergeId, admin.id), /ya se deshizo/);
  // A unification of a unified product must be undone newest first.
  const x1 = await mkE("2 cm negro", 1_000), x2 = await mkE("2 cm blanco", 1_000);
  const m1 = await mergeProducts({ targetId: x1.id, sourceIds: [x2.id], userId: admin.id });
  const m2 = await mergeProducts({ targetId: r2.id, sourceIds: [x1.id], userId: admin.id });
  assert.equal(await current(x2.id), r2.id);
  await assert.rejects(undoMerge(m1.mergeId, admin.id), /más reciente/);
  await undoMerge(m2.mergeId, admin.id);
  assert.equal(await current(x2.id), x1.id, "the earlier chain is restored");
  await undoMerge(m1.mergeId, admin.id);
  assert.equal(await current(x2.id), x2.id);
  console.log("undo OK");

  /* ── Separate a unification made before the record existed ── */
  const old = await mergeProducts({ targetId: r2.id, sourceIds: [u2v.id], userId: admin.id });
  await db.delete(productMergeMoves).where(eq(productMergeMoves.mergeId, old.mergeId));
  await db.delete(productMerges).where(eq(productMerges.id, old.mergeId)); // as if it had been made before
  assert.equal((await undoable([r2.id])).get(r2.id), undefined, "nothing recorded: it can only be separated");
  await assert.rejects(separate({ targetId: r2.id, parts: [{ productId: u2v.id, qty: 500 }], locationId: loc.id, userId: admin.id }), /no alcanza/);
  await assert.rejects(separate({ targetId: r2.id, parts: [{ productId: es1.id, qty: 1 }], locationId: loc.id, userId: admin.id }), /no está unificado/);
  const sp = await separate({ targetId: r2.id, parts: [{ productId: u2v.id, qty: 2 }], locationId: loc.id, userId: admin.id });
  assert.equal(sp.moved, 2);
  assert.equal(Number((await stockByLocation(u2v.id)).find((l) => l.id === loc.id)?.qty), 2);
  assert.equal(Number((await stockByLocation(r2.id)).find((l) => l.id === loc.id)?.qty), 40);
  const [back2] = await db.select().from(products).where(eq(products.id, r2.id));
  assert.equal(back2.costCents, 11_000, "the cost it had before the unification");
  const [u2b] = await db.select().from(products).where(eq(products.id, u2v.id));
  assert.ok(u2b.active && !u2b.mergedInto);
  assert.equal(await findByCode(u2v.sku), u2v.id);
  console.log("separate OK");

  /* ── A group that does not say its thickness is flagged, not pre-checked ── */
  const plain = await mkE("rollo", 1_000);
  await db.insert(products).values({ sku: `EMB${tag}PLAIN`, name: `Tela embosada${tag}`, unit: "m", costCents: 1_000 });
  const flagged = (await suggestions({ fabrics: true, q: `embosada${tag}` })).find((x) => x.name === `Tela embosada${tag}`);
  assert.ok(flagged?.members.some((m) => m.id === plain.id) && /grosor/.test(flagged.warn ?? ""), "ambiguous group comes with a warning");

  // By hand: codes typed, unknown ones reported.
  const k1 = await mkE("A", 1_000), k2 = await mkE("B", 1_000);
  const byCode = await productsByCodes(`${k1.sku}, ${k2.sku.toLowerCase()}, NOEXISTE${tag}`);
  assert.deepEqual(byCode, { found: [k1.id, k2.id], unknown: [`NOEXISTE${tag}`] });
  await assert.rejects(unifyAsNew({ ids: [k1.id], name: "Solo uno", userId: admin.id }), /al menos dos/);
  console.log("by hand OK");
  console.log("merge-products OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

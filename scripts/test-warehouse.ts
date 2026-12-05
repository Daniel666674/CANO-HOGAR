// Warehouse operation and team: partial dispatch with backorder, scan verification flag, bins and picking,
// weight/volume, returns under inspection, daily close, cost history, photos, roles and warehouse scope.
import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { customers, locations, orderLines, orders, productCostHistory, productPacks, products, stockMovements, users } from "../src/db/schema";
import { listStock, recordMovement } from "../src/lib/inventory";
import { createOrder, dispatchOrder, getOrder, reservedByProduct } from "../src/lib/sales";
import {
  byBin, closeDay, daySummary, decideReturn, getClose, inspectionByProduct, listReturns, loadOf, packSplit, pickingList, registerReturn, setBin,
} from "../src/lib/warehouse";
import { addPhoto, deletePhoto, mainPhotos, makeMainPhoto, MAX_PHOTOS, photoIds } from "../src/lib/photos";
import { assertLocation } from "../src/lib/scope";
import { canAccess } from "../src/lib/auth";
import { hashPassword } from "../src/lib/password";

async function main() {
  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "WH" + tag }).returning();
  const [loc2] = await db.insert(locations).values({ name: "WH2" + tag }).returning();
  const [u] = await db.insert(users).values({ name: "Admin WH", username: "wh" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [c] = await db.insert(customers).values({ name: "Cliente WH " + tag, creditDays: 30 }).returning();
  const [p] = await db.insert(products).values({ sku: "WH-P" + tag, name: "Cobija WH", unit: "und", costCents: 2_000_000, priceCents: 3_000_000, weightKg: 1.5, volumeM3: 0.02 }).returning();
  const [t] = await db.insert(products).values({ sku: "WH-T" + tag, name: "Tela WH", unit: "m", costCents: 500_000, priceCents: 800_000 }).returning();
  const stock = async (id: number, l = loc.id) => (await listStock(l)).find((x) => x.id === id)!.qty;

  /* ── Cost history (database trigger) ── */
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 10, unitCostCents: 2_000_000, reference: "F-1", userId: u.id });
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 10, unitCostCents: 2_400_000, reference: "F-2", userId: u.id });
  const hist = await db.select().from(productCostHistory).where(eq(productCostHistory.productId, p.id));
  assert.equal(hist.length, 1, "the first purchase keeps the cost; the second changes it");
  assert.equal(hist[0].oldCents, 2_000_000);
  assert.equal(hist[0].newCents, 2_200_000);
  assert.equal(hist[0].ref, "Entrada F-2");
  assert.equal(hist[0].userId, u.id);
  await db.update(products).set({ costCents: 2_250_000 }).where(eq(products.id, p.id)); // an untagged change is still logged
  const h2 = await db.select().from(productCostHistory).where(eq(productCostHistory.productId, p.id));
  assert.equal(h2.length, 2);
  assert.equal(h2[1].ref, null);
  await db.update(products).set({ name: "Cobija WH" }).where(eq(products.id, p.id));
  assert.equal((await db.select().from(productCostHistory).where(eq(productCostHistory.productId, p.id))).length, 2, "other changes are not logged");
  console.log("cost history OK");

  /* ── Partial dispatch with backorder ── */
  await recordMovement({ productId: t.id, locationId: loc.id, type: "purchase", quantity: 30.5 });
  const oid = await createOrder({ customerId: c.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: p.id, qty: 15 }, { productId: t.id, qty: 40 }] });
  const o = (await getOrder(oid))!;
  const lp = o.lines.find((l) => l.productId === p.id)!, lt = o.lines.find((l) => l.productId === t.id)!;
  assert.deepEqual(loadOf(o.lines), { kg: 22.5, m3: 0.3, missing: 1 }, "15 × 1,5 kg; the fabric has no weight");
  await assert.rejects(dispatchOrder({ orderId: oid, userId: u.id, quantities: new Map([[lp.id, 16]]) }), /no se puede despachar más/);
  await assert.rejects(dispatchOrder({ orderId: oid, userId: u.id, quantities: new Map([[lp.id, 2.5]]) }), /entero/);
  await assert.rejects(dispatchOrder({ orderId: oid, userId: u.id, quantities: new Map([[lp.id, 0], [lt.id, 0]]) }), /al menos un producto/);
  await assert.rejects(dispatchOrder({ orderId: oid, userId: u.id, onlyLocationId: loc2.id }), /otra bodega/);
  await assert.rejects(dispatchOrder({ orderId: oid, userId: u.id }), /Stock insuficiente/, "all 40 m don't fit: 30,5 in stock");
  const r = await dispatchOrder({ orderId: oid, userId: u.id, quantities: new Map([[lp.id, 15], [lt.id, 30.5]]), verified: true });
  assert.ok(r.n > 0 && r.backorderId);
  const done = (await getOrder(oid))!;
  assert.equal(done.status, "dispatched");
  assert.equal(done.totalCents, 15 * 3_000_000 + Math.round(30.5 * 800_000), "the remisión carries only what left");
  assert.ok(done.verifiedAt, "verified with the scanner");
  assert.equal(done.lines.find((l) => l.productId === t.id)!.qty, 30.5);
  const b = (await getOrder(r.backorderId!))!;
  assert.equal(b.status, "confirmed");
  assert.equal(b.parentOrderId, oid);
  assert.equal(b.lines.length, 1);
  assert.equal(b.lines[0].qty, 9.5);
  assert.equal(b.totalCents, Math.round(9.5 * 800_000));
  assert.equal(b.createdBy, u.id, "the backorder keeps who sold it");
  assert.match(b.notes ?? "", /Saldo de PED-/);
  assert.equal((await reservedByProduct(loc.id)).get(t.id), 9.5, "the rest stays reserved");
  assert.equal(done.backorders[0].id, b.id);
  assert.equal(b.parent?.id, oid);
  // Dropping a line entirely: it all goes to the backorder.
  await recordMovement({ productId: t.id, locationId: loc.id, type: "purchase", quantity: 20 });
  const o2 = await createOrder({ customerId: c.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: p.id, qty: 2 }, { productId: t.id, qty: 3 }] });
  const l2 = (await getOrder(o2))!.lines;
  const r2 = await dispatchOrder({ orderId: o2, userId: u.id, quantities: new Map([[l2.find((l) => l.productId === p.id)!.id, 0]]) });
  assert.equal((await db.select().from(orderLines).where(eq(orderLines.orderId, o2))).length, 1);
  assert.equal((await getOrder(r2.backorderId!))!.lines[0].productId, p.id);
  assert.equal((await getOrder(o2))!.verifiedAt, null);
  // Full dispatch: no backorder.
  const r3 = await dispatchOrder({ orderId: r2.backorderId!, userId: u.id });
  assert.equal(r3.backorderId, null);
  console.log("partial dispatch OK");

  /* ── Bins and picking ── */
  assert.equal(await setBin(p.id, loc.id, " a-10 "), "A-10");
  await setBin(t.id, loc.id, "A-2");
  assert.equal(await setBin(t.id, loc2.id, ""), null);
  assert.deepEqual(["A-10", null, "A-2", "B-1"].sort(byBin), ["A-2", "A-10", "B-1", null]);
  await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 4, barcode: "WHB" + tag });
  assert.equal(packSplit(9, "und", [{ name: "Bulto", qty: 4 }]), "2 bultos de 4 + 1 und");
  assert.equal(packSplit(3, "und", [{ name: "Bulto", qty: 4 }]), null);
  await recordMovement({ productId: p.id, locationId: loc.id, type: "purchase", quantity: 20 });
  const a1 = await createOrder({ customerId: c.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: p.id, qty: 5 }, { productId: t.id, qty: 2 }] });
  const a2 = await createOrder({ customerId: c.id, locationId: loc.id, userId: u.id, allowPrices: true, lines: [{ productId: p.id, qty: 4 }] });
  const pick = await pickingList([a1, a2, oid]);
  assert.equal(pick.orders.length, 3);
  assert.deepEqual(pick.rows.map((x) => x.bin), ["A-2", "A-10"], "walk order: by bin");
  const rp = pick.rows.find((x) => x.productId === p.id)!;
  assert.equal(rp.qty, 9, "5 + 4 of the two orders together");
  assert.equal(rp.packs, "2 bultos de 4 + 1 und");
  assert.equal(rp.perOrder.length, 2);
  console.log("bins and picking OK");

  /* ── Returns under inspection ── */
  const before = await stock(p.id);
  await assert.rejects(registerReturn({ productId: p.id, locationId: loc.id, qty: 16, orderId: oid, userId: u.id }), /salieron 15/);
  await assert.rejects(registerReturn({ productId: p.id, locationId: loc.id, qty: 1.5, userId: u.id }), /entero/);
  const ret = await registerReturn({ productId: p.id, locationId: loc.id, qty: 5, orderId: oid, note: "Mojadas", userId: u.id });
  assert.equal(await stock(p.id), before, "nothing enters stock while under inspection");
  assert.equal((await inspectionByProduct()).get(p.id), 5);
  const [row] = await listReturns({ status: "pending" }).then((x) => x.filter((y) => y.id === ret));
  assert.equal(row.customerId, c.id, "customer taken from the remisión");
  await assert.rejects(registerReturn({ productId: p.id, locationId: loc.id, qty: 11, orderId: oid, userId: u.id }), /ya se devolvieron 5/);
  await assert.rejects(decideReturn(ret, 3, 1, u.id), /sumar 5/);
  await decideReturn(ret, 3, 2, u.id, "2 manchadas");
  await assert.rejects(decideReturn(ret, 5, 0, u.id), /ya fue revisada/);
  assert.equal(await stock(p.id), before + 3, "only the good ones are back");
  const mv = await db.select().from(stockMovements).where(eq(stockMovements.reference, `DEV-${String(ret).padStart(5, "0")}`));
  assert.equal(mv.length, 3, "good in, damaged in and out");
  const loss = mv.find((m) => m.type === "adjustment")!;
  assert.equal(loss.qtyChange, -2);
  assert.equal(loss.reason, "dano", "damaged goods show as shrinkage");
  assert.equal(mv.find((m) => m.type === "return")!.unitCostCents, (await db.select().from(stockMovements).where(and(eq(stockMovements.productId, p.id), eq(stockMovements.type, "sale"))))[0].unitCostCents, "back at the cost it left with");
  assert.equal((await inspectionByProduct()).get(p.id), undefined);
  console.log("returns OK");

  /* ── Daily close ── */
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  const s = await daySummary(today, loc.id);
  assert.ok(s.moves.find((m) => m.type === "sale"));
  assert.ok(s.dispatches.some((d) => d.id === oid));
  assert.equal(s.pending.orders, 3, "the backorder and the two orders to pick");
  await closeDay(today, loc.id, u.id, "Todo en orden");
  await assert.rejects(closeDay(today, loc.id, u.id), /ya está cerrado/);
  await assert.rejects(closeDay("2999-01-01", loc.id, u.id), /no ha llegado/);
  const cl = (await getClose(today, loc.id))!;
  assert.equal(cl.note, "Todo en orden");
  assert.equal(cl.summary.dispatches.length, s.dispatches.length, "the snapshot is kept");
  console.log("daily close OK");

  /* ── Photos ── */
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100)]);
  await assert.rejects(addPhoto(p.id, Buffer.from("<svg onload=alert(1)>"), u.id), /JPG, PNG o WebP/, "an SVG (could carry a script) is refused");
  await assert.rejects(addPhoto(p.id, Buffer.alloc(1_600_000, 0xff), u.id), /pesada/);
  const ph1 = await addPhoto(p.id, jpg, u.id);
  const ph2 = await addPhoto(p.id, png, u.id);
  assert.deepEqual(await photoIds(p.id), [ph1, ph2]);
  assert.equal((await mainPhotos([p.id])).get(p.id), ph1);
  await makeMainPhoto(p.id, ph2);
  assert.equal((await mainPhotos([p.id])).get(p.id), ph2);
  assert.equal((await mainPhotos([])).size, 0);
  for (let i = 2; i < MAX_PHOTOS; i++) await addPhoto(p.id, jpg, u.id);
  await assert.rejects(addPhoto(p.id, jpg, u.id), /Máximo/);
  await deletePhoto(t.id, ph1); // wrong product: nothing happens
  assert.equal((await photoIds(p.id)).length, MAX_PHOTOS);
  await deletePhoto(p.id, ph1);
  assert.equal((await photoIds(p.id)).length, MAX_PHOTOS - 1);
  console.log("photos OK");

  /* ── Roles and warehouse scope ── */
  assert.equal(canAccess("vendedor", "/orders/new"), true);
  assert.equal(canAccess("vendedor", "/customers/3"), true);
  assert.equal(canAccess("vendedor", "/products/3"), true);
  assert.equal(canAccess("vendedor", "/products/new"), false);
  assert.equal(canAccess("vendedor", "/purchases"), false);
  assert.equal(canAccess("vendedor", "/count"), false);
  assert.equal(canAccess("vendedor", "/picking"), false);
  assert.equal(canAccess("vendedor", "/receivables"), false);
  assert.equal(canAccess("bodega", "/picking"), true);
  assert.equal(canAccess("bodega", "/close"), true);
  assert.equal(canAccess("bodega", "/receivables"), false);
  assert.equal(canAccess("admin", "/receivables"), true);
  assert.doesNotThrow(() => assertLocation({ locationId: null }, loc.id));
  assert.doesNotThrow(() => assertLocation({ locationId: loc.id }, loc.id));
  assert.throws(() => assertLocation({ locationId: loc.id }, loc2.id), /otra bodega/);
  console.log("roles and scope OK");

  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

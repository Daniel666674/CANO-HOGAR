// Price lists and the customers' online store: list math, orders at the customer's price, store links
// (revocable), catalog availability, requests priced on the server, approval and rejection.
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, sql } from "../src/db";
import { customers, locations, orderLines, orders, portalRequests, products, stockMovements, users } from "../src/db/schema";
import { unitPrice, to100 } from "../src/lib/price-rule";
import { customerPricer, deleteList, saveList, setFixedPrices } from "../src/lib/price-lists";
import { createOrder } from "../src/lib/sales";
import { makeStoreToken, canAccess } from "../src/lib/auth";
import { approveRequest, disableStoreLink, openStore, rejectRequest, renewStoreLink, storeAccount, storeCatalog, submitRequest } from "../src/lib/portal";
import { getAllSettings } from "../src/lib/settings";
import { hashPassword } from "../src/lib/password";
import { InventoryError } from "../src/lib/errors";

process.env.APP_URL ??= "https://tienda.test";
const rejects = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: unknown) => e instanceof InventoryError && re.test(e.message)); };

async function main() {
  /* ── List math ── */
  assert.equal(to100(4_039_200), 4_040_000);
  assert.equal(unitPrice(null, { id: 1, priceCents: 4_590_000 }), 4_590_000);
  assert.equal(unitPrice({ adjustPct: -12, items: {} }, { id: 1, priceCents: 4_590_000 }), 4_040_000, "45.900 − 12% → 40.400");
  assert.equal(unitPrice({ adjustPct: -12, items: { 1: 3_900_000 } }, { id: 1, priceCents: 4_590_000 }), 3_900_000, "a fixed price wins");
  assert.equal(unitPrice({ adjustPct: 5, items: {} }, { id: 2, priceCents: 1_000_000 }), 1_050_000);
  console.log("price math OK");

  const tag = Date.now().toString().slice(-8);
  const [loc] = await db.insert(locations).values({ name: "ST" + tag }).returning();
  const [admin] = await db.insert(users).values({ name: "Admin ST", username: "sta" + tag, role: "admin", passwordHash: hashPassword("x12345678") }).returning();
  const [seller] = await db.insert(users).values({ name: "Vendedora ST", username: "stv" + tag, role: "vendedor", passwordHash: hashPassword("x12345678") }).returning();
  const [a] = await db.insert(products).values({ sku: "ST-A" + tag, name: "Cobija tienda", unit: "und", costCents: 2_000_000, priceCents: 4_590_000 }).returning();
  const [b] = await db.insert(products).values({ sku: "ST-B" + tag, name: "Tela tienda", unit: "m", costCents: 500_000, priceCents: 1_000_000 }).returning();
  const [z] = await db.insert(products).values({ sku: "ST-Z" + tag, name: "Agotado tienda", unit: "und", costCents: 500_000, priceCents: 1_000_000 }).returning();
  await db.insert(stockMovements).values([
    { productId: a.id, locationId: loc.id, type: "purchase", qtyChange: 100, userId: admin.id },
    { productId: b.id, locationId: loc.id, type: "purchase", qtyChange: 5, userId: admin.id },
  ]);

  /* ── Lists and orders ── */
  const listId = await saveList({ name: "Distribuidor " + tag, adjustPct: -12 });
  await rejects(saveList({ name: "Distribuidor " + tag, adjustPct: 0 }), /Ya existe/);
  await rejects(saveList({ name: "Raro " + tag, adjustPct: -95 }), /entre -90%/);
  await setFixedPrices(listId, [{ productId: b.id, priceCents: 800_000 }]);
  const [c] = await db.insert(customers).values({ name: "Cliente tienda " + tag, creditDays: 30, priceListId: listId, sellerId: seller.id, contact: "Ana María" }).returning();
  const pr = await customerPricer(c.id);
  assert.equal(pr.price(a), 4_040_000); assert.equal(pr.price(b), 800_000);
  const oid = await createOrder({ customerId: c.id, locationId: loc.id, lines: [{ productId: a.id, qty: 2 }, { productId: b.id, qty: 1.5 }], userId: seller.id, allowPrices: false });
  const ol = await db.select().from(orderLines).where(eq(orderLines.orderId, oid));
  assert.deepEqual(ol.map((l) => l.unitPriceCents).sort(), [4_040_000, 800_000].sort(), "orders use the customer's list");
  const [o] = await db.select().from(orders).where(eq(orders.id, oid));
  assert.equal(o.totalCents, 2 * 4_040_000 + 1_200_000);
  const oid2 = await createOrder({ customerId: c.id, locationId: loc.id, lines: [{ productId: a.id, qty: 1, unitPriceCents: 3_000_000 }], userId: admin.id, allowPrices: true });
  assert.equal((await db.select().from(orderLines).where(eq(orderLines.orderId, oid2)))[0].unitPriceCents, 3_000_000, "an administrator can still set a price");
  await setFixedPrices(listId, [{ productId: b.id, priceCents: null }]);
  assert.equal((await customerPricer(c.id)).price(b), 880_000, "removing the fixed price goes back to the %");
  console.log("price lists OK");

  /* ── Store links ── */
  assert.equal((await openStore(await makeStoreToken(c.id, 1))).ok, false, "no link made yet");
  const url = await renewStoreLink(c.id);
  const token = url.split("/tienda/")[1];
  const gate = await openStore(token, true);
  assert.ok(gate.ok);
  assert.equal((await openStore(token.slice(0, -2) + "xx")).ok, false, "a tampered link doesn't open");
  const url2 = await renewStoreLink(c.id);
  assert.equal((await openStore(token)).ok, false, "the old link stops working after a new one");
  const token2 = url2.split("/tienda/")[1];
  assert.ok((await openStore(token2)).ok);
  const [seen] = await db.select({ at: customers.portalLastSeenAt }).from(customers).where(eq(customers.id, c.id));
  assert.ok(seen.at, "last visit recorded");

  /* ── Catalog ── */
  const s = { ...(await getAllSettings()), store_low_qty: 10, store_show_qty: false, store_show_out: true, store_min_order: 0 };
  const cat = await storeCatalog(c.id, s);
  const ca = cat.find((p) => p.id === a.id)!, cb = cat.find((p) => p.id === b.id)!, cz = cat.find((p) => p.id === z.id)!;
  assert.equal(ca.priceCents, 4_040_000); assert.equal(ca.listCents, 4_590_000);
  assert.equal(ca.status, "disponible"); assert.equal(ca.available, null, "quantities hidden by default");
  assert.equal(cb.status, "pocas", "5 m minus the 1.5 m reserved by an order = 3.5 m: few left");
  assert.equal(cz.status, "agotado");
  assert.equal((await storeCatalog(c.id, { ...s, store_show_out: false })).some((p) => p.id === z.id), false, "sold out can be hidden");
  assert.equal((await storeCatalog(c.id, { ...s, store_show_qty: true })).find((p) => p.id === b.id)!.available, 3.5);
  console.log("catalog OK");

  /* ── Requests ── */
  await rejects(submitRequest(c.id, s, []), /vacío/);
  await rejects(submitRequest(c.id, s, [{ productId: a.id, qty: 1.5 }]), /enteras/);
  await rejects(submitRequest(c.id, { ...s, store_min_order: 1_000_000 }, [{ productId: a.id, qty: 1 }]), /mínimo/);
  const r1 = await submitRequest(c.id, s, [{ productId: a.id, qty: 3 }, { productId: a.id, qty: 1 }, { productId: b.id, qty: 2 }, { productId: 999999999, qty: 1 }], "OC-77", "Entregar en la tarde");
  assert.equal(r1.totalCents, 4 * 4_040_000 + 2 * 880_000, "priced on the server, repeated lines merged, unknown products dropped");
  const acc = await storeAccount(c.id);
  assert.equal(acc.requests[0].status, "nueva");
  assert.ok(acc.orders.length >= 2 && acc.orders.every((x) => !x.pdf || x.pdf.startsWith("/d/")));
  assert.ok(acc.statement.startsWith("/d/"));

  // The salesperson approves: the order is created at the customer's current prices.
  await setFixedPrices(listId, [{ productId: a.id, priceCents: 3_900_000 }]);
  const o3 = await approveRequest(r1.id, { id: seller.id, role: "vendedor", locationId: null }, loc.id);
  const l3 = await db.select().from(orderLines).where(eq(orderLines.orderId, o3));
  assert.equal(l3.find((l) => l.productId === a.id)!.unitPriceCents, 3_900_000);
  const [o3row] = await db.select().from(orders).where(eq(orders.id, o3));
  assert.equal(o3row.customerRef, "OC-77"); assert.match(o3row.notes ?? "", /tienda en línea · Entregar en la tarde/);
  await rejects(approveRequest(r1.id, { id: admin.id, role: "admin", locationId: null }, loc.id), /ya fue revisada/);

  // An administrator keeps the prices the customer saw.
  const r2 = await submitRequest(c.id, s, [{ productId: a.id, qty: 1 }]);
  await setFixedPrices(listId, [{ productId: a.id, priceCents: 3_500_000 }]);
  const o4 = await approveRequest(r2.id, { id: admin.id, role: "admin", locationId: null }, loc.id);
  assert.equal((await db.select().from(orderLines).where(eq(orderLines.orderId, o4)))[0].unitPriceCents, 3_900_000);
  await rejects(approveRequest((await submitRequest(c.id, s, [{ productId: a.id, qty: 1 }])).id, { id: seller.id, role: "vendedor", locationId: loc.id + 1 }, loc.id), /otra bodega/);

  const r5 = await submitRequest(c.id, s, [{ productId: b.id, qty: 1 }]);
  await rejects(rejectRequest(r5.id, admin.id, "  "), /motivo/);
  await rejectRequest(r5.id, admin.id, "Sin tela por ahora");
  const [r5row] = await db.select().from(portalRequests).where(eq(portalRequests.id, r5.id));
  assert.equal(r5row.status, "rechazada"); assert.equal(r5row.reason, "Sin tela por ahora");
  console.log("requests OK");

  /* ── Turning it off ── */
  await disableStoreLink(c.id);
  assert.equal((await openStore(token2)).ok, false);
  await renewStoreLink(c.id);
  const t3 = (await renewStoreLink(c.id)).split("/tienda/")[1];
  assert.equal((await openStore(t3)).ok, true);
  await db.update(customers).set({ active: false }).where(eq(customers.id, c.id));
  assert.equal((await openStore(t3)).ok, false, "inactive customers can't open the store");
  assert.equal((await openStore(t3)).ok === false && "ok", "ok");
  await deleteList(listId);
  const [after] = await db.select({ l: customers.priceListId }).from(customers).where(eq(customers.id, c.id));
  assert.equal(after.l, null, "deleting a list sends its customers back to list prices");

  /* ── Access ── */
  assert.equal(canAccess("vendedor", "/orders/tienda"), true);
  assert.equal(canAccess("vendedor", "/price-lists"), false);
  assert.equal(canAccess("bodega", "/price-lists"), false);
  console.log("store OK");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });

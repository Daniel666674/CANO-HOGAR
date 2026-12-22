// Tienda en línea: each customer opens a private link (no password) and sees the catalog at their own prices,
// what is available, their orders and their account. What they send is a request the team approves.
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, portalRequests, products, users } from "@/db/schema";
import { makeStoreToken, readStoreToken, makeDocToken } from "@/lib/auth";
import { InventoryError } from "@/lib/errors";
import { listStock } from "@/lib/inventory";
import { availability } from "@/lib/availability";
import { mainPhotos } from "@/lib/photos";
import { customerPricer } from "@/lib/price-lists";
import { createOrder, customerSummaries, listOrders, openReceivables, orderLabel, remisionLabel } from "@/lib/sales";
import { getAllSettings, type Settings } from "@/lib/settings";
import { allowsDecimals, round3, unitShort } from "@/lib/units";
import { money } from "@/lib/format";
import { baseUrl } from "@/lib/whatsapp";


/** The customer's store link, creating the first one when there is none. */
export async function storeLink(customerId: number) {
  const [c] = await db.select({ v: customers.portalVersion }).from(customers).where(eq(customers.id, customerId));
  if (!c) throw new InventoryError("Cliente no encontrado.");
  let v = c.v;
  if (v == null) { v = 1; await db.update(customers).set({ portalVersion: 1 }).where(eq(customers.id, customerId)); }
  return `${await baseUrl()}/tienda/${await makeStoreToken(customerId, v)}`;
}

/** Makes a new link: every link sent before stops working. */
export async function renewStoreLink(customerId: number) {
  await db.update(customers).set({ portalVersion: sql`coalesce(${customers.portalVersion}, 0) + 1` }).where(eq(customers.id, customerId));
  return storeLink(customerId);
}

/** Turns the store off for one customer (until a new link is made). */
export async function disableStoreLink(customerId: number) {
  await db.update(customers).set({ portalVersion: null }).where(eq(customers.id, customerId));
}

export type StoreGate = { ok: true; customer: typeof customers.$inferSelect; settings: Settings } | { ok: false; why: string };

/** Checks a store link: authentic, current version, active customer, store turned on. */
export async function openStore(token: string, touch = false): Promise<StoreGate> {
  const t = await readStoreToken(token);
  if (!t) return { ok: false, why: "Este enlace no es válido. Pide uno nuevo a Cano Hogar." };
  const [c] = await db.select().from(customers).where(eq(customers.id, t.cid));
  if (!c || !c.active || c.portalVersion == null || c.portalVersion !== t.v) return { ok: false, why: "Este enlace ya no funciona. Pide uno nuevo a tu asesor de Cano Hogar." };
  const settings = await getAllSettings();
  if (!settings.store_enabled) return { ok: false, why: "La tienda en línea está cerrada por ahora. Escríbele a tu asesor para hacer tu pedido." };
  if (touch) await db.update(customers).set({ portalLastSeenAt: new Date() }).where(eq(customers.id, c.id));
  return { ok: true, customer: c, settings };
}

export type StockLabel = "disponible" | "pocas" | "camino" | "agotado";
export interface StoreProduct {
  id: number; sku: string; name: string; category: string; unit: string; decimals: boolean;
  priceCents: number; listCents: number; status: StockLabel; available: number | null; photo: number | null;
  /** Fabric by the roll: meters in each roll (every roll of the product measures the same). */
  metersPerRoll: number | null;
  /** The rolls vary: metersPerRoll is an average. */
  metersAvg: boolean;
}

/** The catalog as this customer sees it: their prices, availability across warehouses, main photo. */
export async function storeCatalog(customerId: number, s: Settings): Promise<StoreProduct[]> {
  const [stock, av, photos] = await Promise.all([listStock(), availability(), mainPhotos()]);
  const active = stock.filter((p) => p.active && p.priceCents > 0);
  const { price } = await customerPricer(customerId, active.map((p) => p.id));
  const out: StoreProduct[] = [];
  for (const p of active) {
    const a = av(p);
    const avail = Math.max(0, a.available);
    const status: StockLabel = avail > 0 ? (avail <= s.store_low_qty ? "pocas" : "disponible") : a.transit > 0 ? "camino" : "agotado";
    if (status === "agotado" && !s.store_show_out) continue;
    if (status === "camino" && !s.store_show_out) continue;
    out.push({
      id: p.id, sku: p.sku, name: p.name, category: p.category || "Otros", unit: unitShort(p.unit), decimals: allowsDecimals(p.unit),
      priceCents: price(p), listCents: p.priceCents, status, available: s.store_show_qty ? round3(avail) : null, photo: photos.get(p.id) ?? null,
      metersPerRoll: p.unit === "rollo" && p.metersPerRoll ? p.metersPerRoll : null,
      metersAvg: p.unit === "rollo" && p.metersAvg,
    });
  }
  const rank: Record<StockLabel, number> = { disponible: 0, pocas: 0, camino: 1, agotado: 2 };
  return out.sort((a, b) => rank[a.status] - rank[b.status] || a.category.localeCompare(b.category, "es") || a.name.localeCompare(b.name, "es"));
}

/** Their account: balance, overdue, recent orders with document links, requests still being reviewed. */
export async function storeAccount(customerId: number) {
  const [sums, open, os, reqs] = await Promise.all([
    customerSummaries(), openReceivables(customerId), listOrders({ customerId, limit: 15 }),
    db.select().from(portalRequests).where(eq(portalRequests.customerId, customerId)).orderBy(desc(portalRequests.id)).limit(10),
  ]);
  const s = sums.get(customerId);
  const docs = await Promise.all(os.map(async (o) => ({
    id: o.id, label: o.remisionNumber ? remisionLabel(o.remisionNumber) : orderLabel(o.id), status: o.status, createdAt: o.createdAt.toISOString(),
    dispatchedAt: o.dispatchedAt?.toISOString() ?? null, totalCents: o.totalCents,
    pdf: o.status === "cancelled" ? null : `/d/${await makeDocToken({ t: o.remisionNumber ? "rem" : "ped", id: o.id, p: 1 })}`,
  })));
  return {
    openCents: s?.open ?? 0, overdueCents: s?.overdue ?? 0, creditCents: s?.credit ?? 0,
    open: open.map((r) => ({ label: remisionLabel(r.remision_number), due: r.due_date, balance: Number(r.balance), days: Number(r.days_overdue) })),
    statement: `/d/${await makeDocToken({ t: "est", id: customerId, p: 1 })}`,
    orders: docs,
    requests: reqs.map((r) => ({ id: r.id, status: r.status, totalCents: r.totalCents, createdAt: r.createdAt.toISOString(), orderId: r.orderId, reason: r.reason })),
  };
}

export interface RequestLine { productId: number; qty: number }

/** A customer sends their cart. Prices are recalculated here (never trusted from the browser). */
export async function submitRequest(customerId: number, s: Settings, raw: RequestLine[], customerRef?: string | null, note?: string | null) {
  const want = new Map<number, number>();
  for (const l of raw.slice(0, 80)) {
    const id = Number(l.productId), q = Number(l.qty);
    if (Number.isInteger(id) && id > 0 && Number.isFinite(q) && q > 0) want.set(id, round3((want.get(id) ?? 0) + q));
  }
  if (want.size === 0) throw new InventoryError("Tu pedido está vacío.");
  const ps = await db.select().from(products).where(inArray(products.id, [...want.keys()]));
  const { price } = await customerPricer(customerId, [...want.keys()]);
  const lines = [];
  let total = 0;
  for (const p of ps) {
    if (!p.active || p.priceCents <= 0) continue;
    const q = want.get(p.id)!;
    if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se pide en ${unitShort(p.unit)} enteras.`);
    const unit = price(p);
    total += Math.round(q * unit);
    lines.push({ productId: p.id, name: p.name, sku: p.sku, unit: unitShort(p.unit), qty: q, unitPriceCents: unit });
  }
  if (lines.length === 0) throw new InventoryError("Los productos de tu pedido ya no están disponibles.");
  if (s.store_min_order > 0 && total < s.store_min_order * 100) throw new InventoryError(`El pedido mínimo es ${money(s.store_min_order * 100)}.`);
  const [r] = await db.insert(portalRequests).values({
    customerId, lines, totalCents: total, customerRef: customerRef?.trim().slice(0, 60) || null, note: note?.trim().slice(0, 500) || null,
  }).returning();
  return r;
}

export type PortalLine = { productId: number; name: string; sku: string; unit: string; qty: number; unitPriceCents: number };

export async function listRequests(status: "nueva" | "todas" = "nueva", sellerId?: number) {
  const where = and(status === "nueva" ? eq(portalRequests.status, "nueva") : undefined, sellerId ? eq(customers.sellerId, sellerId) : undefined);
  return db.select({
    id: portalRequests.id, status: portalRequests.status, lines: portalRequests.lines, totalCents: portalRequests.totalCents,
    customerRef: portalRequests.customerRef, note: portalRequests.note, orderId: portalRequests.orderId, reason: portalRequests.reason,
    createdAt: portalRequests.createdAt, decidedAt: portalRequests.decidedAt, decidedBy: users.name,
    customerId: customers.id, customer: customers.name, city: customers.city, sellerId: customers.sellerId,
  }).from(portalRequests).innerJoin(customers, eq(customers.id, portalRequests.customerId)).leftJoin(users, eq(users.id, portalRequests.decidedBy))
    .where(where).orderBy(desc(portalRequests.id)).limit(status === "nueva" ? 100 : 60);
}

export const pendingRequests = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(portalRequests).where(eq(portalRequests.status, "nueva")))[0]?.n ?? 0;

/**
 * Turns a request into a real order (reserves the goods). An administrator keeps the prices the customer saw;
 * anyone else creates it at the customer's current prices.
 */
export async function approveRequest(id: number, by: { id: number; role: string; locationId: number | null }, locationId: number, overrideCredit = false) {
  const [r] = await db.select().from(portalRequests).where(eq(portalRequests.id, id));
  if (!r) throw new InventoryError("Solicitud no encontrada.");
  if (r.status !== "nueva") throw new InventoryError("Esta solicitud ya fue revisada.");
  if (by.locationId && by.locationId !== locationId) throw new InventoryError("Tu usuario trabaja solo en otra bodega.");
  const admin = by.role === "admin";
  const lines = (r.lines as PortalLine[]).map((l) => ({ productId: l.productId, qty: l.qty, unitPriceCents: admin ? l.unitPriceCents : null }));
  const orderId = await createOrder({
    customerId: r.customerId, locationId, lines, customerRef: r.customerRef, notes: ["Pedido de la tienda en línea", r.note].filter(Boolean).join(" · "),
    userId: by.id, allowPrices: admin, overrideCredit: admin && overrideCredit,
  });
  // Only one person wins if two approve at the same time: the loser's order is cancelled right away.
  const won = await db.update(portalRequests).set({ status: "aprobada", orderId, decidedBy: by.id, decidedAt: new Date() })
    .where(and(eq(portalRequests.id, id), eq(portalRequests.status, "nueva"))).returning({ id: portalRequests.id });
  if (won.length === 0) {
    await db.update(orders).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: by.id, cancelReason: "Duplicado: la solicitud ya se había aprobado" }).where(eq(orders.id, orderId));
    throw new InventoryError("Otra persona acaba de revisar esta solicitud.");
  }
  return orderId;
}

export async function rejectRequest(id: number, byId: number, reason: string) {
  const why = reason.trim().slice(0, 300);
  if (!why) throw new InventoryError("Escribe el motivo: el cliente lo verá en su tienda.");
  const r = await db.update(portalRequests).set({ status: "rechazada", reason: why, decidedBy: byId, decidedAt: new Date() })
    .where(and(eq(portalRequests.id, id), eq(portalRequests.status, "nueva"))).returning({ id: portalRequests.id });
  if (r.length === 0) throw new InventoryError("Esta solicitud ya fue revisada.");
}

/** Who hears about a new request: the customer's salesperson, else the administrators (by WhatsApp, through Sofía). */
export async function requestWatchers(customerId: number) {
  const [c] = await db.select({ sellerId: customers.sellerId }).from(customers).where(eq(customers.id, customerId));
  const ids = c?.sellerId ? [c.sellerId] : [];
  const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.active, true), eq(users.role, "admin")));
  return [...new Set([...ids, ...admins.map((a) => a.id)])];
}

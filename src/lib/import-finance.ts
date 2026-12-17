// Import costs and supplier payables (cuentas por pagar): cost items per container, abonos at the real TRM,
// the supplier's deposit/balance plan, closing the final cost into the inventory, and the payables ledger.
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { importCosts, importPayments, moneyAccounts, products, shipmentLines, shipments, stockMovements, suppliers, users } from "@/db/schema";
import { InventoryError, costTag } from "@/lib/inventory";
import { todayISO } from "@/lib/format";
import { applyAdvances, paySupplier } from "@/lib/supplier-payments";
import {
  COST_CONCEPTS, agingBucket, conceptLabel, costShipment, isConcept, itemStatus, splitDeposit,
  type CostItem, type CostPayment, type Currency, type ItemStatus,
} from "@/lib/import-costing";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const opt = (v?: string | null) => (v && v.trim() ? v.trim() : null);
export const validFx = (fx: number | null | undefined) => fx != null && Number.isFinite(fx) && fx >= 100 && fx <= 100000;

async function shipmentOf(id: number) {
  const [s] = await db.select().from(shipments).where(eq(shipments.id, id));
  if (!s) throw new InventoryError("Contenedor no encontrado.");
  if (s.status === "cancelled") throw new InventoryError("Este contenedor está anulado.");
  return s;
}

/* ───────────── Cost items ───────────── */

export interface NewCost {
  shipmentId: number; concept: string; supplierId?: number | null; description?: string | null; currency: Currency;
  amountCents: number; fxRate?: number | null; dueOn?: string | null; inCost?: boolean; userId: number;
}

function checkCost(c: NewCost) {
  if (!isConcept(c.concept)) throw new InventoryError("Elige el concepto del gasto.");
  if (c.currency !== "USD" && c.currency !== "COP") throw new InventoryError("Moneda inválida.");
  if (!Number.isFinite(c.amountCents) || c.amountCents <= 0) throw new InventoryError("El valor debe ser mayor que cero.");
  if (c.dueOn && !ISO.test(c.dueOn)) throw new InventoryError("Fecha de vencimiento inválida.");
  if (c.currency === "USD" && c.fxRate != null && !validFx(c.fxRate)) throw new InventoryError("La TRM estimada no parece válida (ej. 4.050).");
}

export async function addCost(c: NewCost) {
  checkCost(c);
  await shipmentOf(c.shipmentId);
  const [row] = await db.insert(importCosts).values({
    shipmentId: c.shipmentId, concept: c.concept, supplierId: c.supplierId || null, description: opt(c.description), currency: c.currency,
    amountCents: Math.round(c.amountCents), fxRate: c.currency === "USD" ? c.fxRate ?? null : null, dueOn: opt(c.dueOn),
    inCost: c.inCost ?? COST_CONCEPTS[c.concept as keyof typeof COST_CONCEPTS].inCost, createdBy: c.userId,
  }).returning({ id: importCosts.id });
  await applyAdvances(c.supplierId || (await shipmentOf(c.shipmentId)).supplierId, c.currency); // an advance already paid to this supplier pays it
  return row.id;
}

/**
 * The supplier invoice as a deposit (anticipo) and a balance (saldo), each with its own due date.
 * With pct 0 or 100 it is a single item.
 */
export async function addInvoicePlan(p: {
  shipmentId: number; supplierId: number | null; currency: Currency; totalCents: number; depositPct: number;
  depositDue?: string | null; balanceDue?: string | null; fxRate?: number | null; userId: number;
}) {
  if (!Number.isInteger(p.depositPct) || p.depositPct < 0 || p.depositPct > 100) throw new InventoryError("El anticipo debe ser un porcentaje entre 0 y 100.");
  if (!Number.isFinite(p.totalCents) || p.totalCents <= 0) throw new InventoryError("Escribe el valor total de la factura del proveedor.");
  const base = { shipmentId: p.shipmentId, concept: "mercancia", supplierId: p.supplierId, currency: p.currency, fxRate: p.fxRate, userId: p.userId };
  if (p.depositPct === 0 || p.depositPct === 100) {
    return [await addCost({ ...base, description: "Factura del proveedor", amountCents: p.totalCents, dueOn: p.depositPct === 100 ? p.depositDue : p.balanceDue })];
  }
  const [dep, bal] = splitDeposit(p.totalCents, p.depositPct);
  checkCost({ ...base, amountCents: dep, dueOn: p.depositDue });
  checkCost({ ...base, amountCents: bal, dueOn: p.balanceDue });
  return [
    await addCost({ ...base, description: `Anticipo ${p.depositPct}%`, amountCents: dep, dueOn: p.depositDue }),
    await addCost({ ...base, description: `Saldo ${100 - p.depositPct}%`, amountCents: bal, dueOn: p.balanceDue }),
  ];
}

export async function updateCost(id: number, f: { dueOn?: string | null; fxRate?: number | null; description?: string | null; supplierId?: number | null; amountCents?: number }) {
  const [c] = await db.select().from(importCosts).where(eq(importCosts.id, id));
  if (!c || c.voidedAt) throw new InventoryError("Gasto no encontrado.");
  if (f.dueOn && !ISO.test(f.dueOn)) throw new InventoryError("Fecha inválida.");
  if (f.fxRate != null && !validFx(f.fxRate)) throw new InventoryError("La TRM estimada no parece válida.");
  if (f.amountCents != null) {
    if (!(f.amountCents > 0)) throw new InventoryError("El valor debe ser mayor que cero.");
    const paid = await paidOf(id);
    if (f.amountCents < paid) throw new InventoryError("El valor no puede quedar por debajo de lo ya abonado.");
  }
  await db.update(importCosts).set({
    ...(f.dueOn !== undefined ? { dueOn: opt(f.dueOn) } : {}), ...(f.fxRate !== undefined ? { fxRate: c.currency === "USD" ? f.fxRate : null } : {}),
    ...(f.description !== undefined ? { description: opt(f.description) } : {}), ...(f.supplierId !== undefined ? { supplierId: f.supplierId || null } : {}),
    ...(f.amountCents != null ? { amountCents: Math.round(f.amountCents) } : {}),
  }).where(eq(importCosts.id, id));
  if (f.amountCents != null || f.supplierId !== undefined) {
    const sup = f.supplierId !== undefined ? f.supplierId : c.supplierId;
    await applyAdvances(sup || (await shipmentOf(c.shipmentId)).supplierId, c.currency as Currency);
  }
}

async function paidOf(costId: number) {
  const [r] = await db.select({ n: sql<number>`coalesce(sum(${importPayments.amountCents}), 0)::float8` }).from(importPayments)
    .where(and(eq(importPayments.costId, costId), isNull(importPayments.voidedAt)));
  return r.n;
}

/** A cost item can be annulled only while it has no abonos (annul the abonos first). */
export async function voidCost(id: number, userId: number) {
  const [c] = await db.select().from(importCosts).where(eq(importCosts.id, id));
  if (!c || c.voidedAt) throw new InventoryError("Gasto no encontrado.");
  if ((await paidOf(id)) > 0) throw new InventoryError("Este gasto tiene abonos: anúlalos primero.");
  await db.update(importCosts).set({ voidedAt: new Date(), voidedBy: userId }).where(eq(importCosts.id, id));
}

/* ───────────── Abonos ───────────── */

export async function addPayment(p: {
  costId: number; paidOn: string; amountCents: number; fxRate?: number | null; accountId?: number | null; reference?: string | null; note?: string | null; userId: number;
}) {
  if (!ISO.test(p.paidOn)) throw new InventoryError("Fecha de pago inválida.");
  if (p.paidOn > todayISO()) throw new InventoryError("La fecha de pago no puede ser futura.");
  if (!Number.isFinite(p.amountCents) || p.amountCents <= 0) throw new InventoryError("El abono debe ser mayor que cero.");
  // Paying more than the item owes: it becomes a transfer to that supplier. It pays this item first, then the
  // supplier's other items, and whatever is left stays as the supplier's credit (saldo a favor), never a loose balance.
  const [pre] = await db.select({ cost: importCosts, shipSupplier: shipments.supplierId,
    paid: sql<number>`coalesce((select sum(x.amount_cents) from import_payments x where x.cost_id = ${importCosts.id} and x.voided_at is null), 0)::float8` })
    .from(importCosts).innerJoin(shipments, eq(shipments.id, importCosts.shipmentId)).where(eq(importCosts.id, p.costId));
  const owner = pre ? pre.cost.supplierId ?? (pre.cost.concept === "mercancia" ? pre.shipSupplier : null) : null;
  if (pre && !pre.cost.voidedAt && owner && Math.round(p.amountCents) > pre.cost.amountCents - pre.paid) {
    const r = await paySupplier({ supplierId: owner, currency: pre.cost.currency as Currency, amountCents: p.amountCents, fxRate: p.fxRate, paidOn: p.paidOn,
      accountId: p.accountId, reference: p.reference, note: p.note, costId: pre.cost.id, shipmentId: pre.cost.shipmentId, userId: p.userId });
    return r.id;
  }
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(importCosts).where(eq(importCosts.id, p.costId)).for("update");
    if (!c || c.voidedAt) throw new InventoryError("Gasto no encontrado.");
    if (c.currency === "USD" && !validFx(p.fxRate)) throw new InventoryError("Escribe la TRM a la que se pagó (ej. 4.050,50).");
    if (p.accountId) {
      const [a] = await tx.select().from(moneyAccounts).where(eq(moneyAccounts.id, p.accountId));
      if (!a) throw new InventoryError("Cuenta no encontrada.");
    }
    const [r] = await tx.select({ n: sql<number>`coalesce(sum(${importPayments.amountCents}), 0)::float8` }).from(importPayments)
      .where(and(eq(importPayments.costId, c.id), isNull(importPayments.voidedAt)));
    const balance = c.amountCents - r.n;
    const amount = Math.round(p.amountCents);
    if (amount > balance) {
      throw new InventoryError(`El abono supera el saldo y este gasto no tiene proveedor para guardar lo que sobra: quedan ${c.currency === "USD" ? "US$ " : "$ "}${new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(balance / 100)}.`);
    }
    const fx = c.currency === "USD" ? p.fxRate! : null;
    const [row] = await tx.insert(importPayments).values({
      costId: c.id, paidOn: p.paidOn, amountCents: amount, fxRate: fx, copCents: fx ? Math.round(amount * fx) : amount,
      accountId: p.accountId || null, reference: opt(p.reference), note: opt(p.note), createdBy: p.userId,
    }).returning({ id: importPayments.id });
    return row.id;
  });
}

export async function voidPayment(id: number, userId: number) {
  const [p] = await db.select().from(importPayments).where(eq(importPayments.id, id));
  if (!p || p.voidedAt) throw new InventoryError("Abono no encontrado.");
  if (p.supplierPaymentId) throw new InventoryError("Este abono salió de una transferencia al proveedor: anula la transferencia completa en Cuentas por pagar.");
  await db.update(importPayments).set({ voidedAt: new Date(), voidedBy: userId }).where(eq(importPayments.id, id));
}

/* ───────────── Loading ───────────── */

export async function costsOf(shipmentIds: number[]) {
  if (!shipmentIds.length) return { items: [], payments: [] };
  const items = await db.select({
    id: importCosts.id, shipmentId: importCosts.shipmentId, concept: importCosts.concept, description: importCosts.description,
    currency: importCosts.currency, amountCents: importCosts.amountCents, fxRate: importCosts.fxRate, dueOn: importCosts.dueOn,
    inCost: importCosts.inCost, supplierId: importCosts.supplierId, supplier: suppliers.name, createdAt: importCosts.createdAt,
  }).from(importCosts).leftJoin(suppliers, eq(suppliers.id, importCosts.supplierId))
    .where(and(inArray(importCosts.shipmentId, shipmentIds), isNull(importCosts.voidedAt)))
    .orderBy(asc(importCosts.dueOn), asc(importCosts.id));
  const payments = items.length ? await db.select({
    id: importPayments.id, costId: importPayments.costId, paidOn: importPayments.paidOn, amountCents: importPayments.amountCents,
    fxRate: importPayments.fxRate, copCents: importPayments.copCents, reference: importPayments.reference, note: importPayments.note,
    account: moneyAccounts.name, by: users.name, createdAt: importPayments.createdAt,
  }).from(importPayments).leftJoin(moneyAccounts, eq(moneyAccounts.id, importPayments.accountId)).leftJoin(users, eq(users.id, importPayments.createdBy))
    .where(and(inArray(importPayments.costId, items.map((i) => i.id)), isNull(importPayments.voidedAt)))
    .orderBy(desc(importPayments.paidOn), desc(importPayments.id)) : [];
  return { items: items.map((i) => ({ ...i, currency: i.currency as Currency })), payments };
}
export type LoadedCost = Awaited<ReturnType<typeof costsOf>>["items"][number];
export type LoadedPayment = Awaited<ReturnType<typeof costsOf>>["payments"][number];

/** Lines of a container with what the costing needs: quantity (received once received), USD price, sale price. */
export async function costLinesOf(shipmentId: number, received: boolean) {
  const rows = await db.select({
    id: shipmentLines.id, productId: shipmentLines.productId, qtyExpected: shipmentLines.qtyExpected, qtyReceived: shipmentLines.qtyReceived,
    unitPriceUsd: shipmentLines.unitPriceUsd, unitCostCents: shipmentLines.unitCostCents, priceCents: products.priceCents, landedCents: shipmentLines.landedCents,
  }).from(shipmentLines).innerJoin(products, eq(products.id, shipmentLines.productId)).where(eq(shipmentLines.shipmentId, shipmentId));
  return rows.map((r) => ({ ...r, qty: received ? r.qtyReceived ?? 0 : r.qtyExpected }));
}

/** Full costing of one container (optionally simulating another TRM for what is still owed in USD). */
export async function shipmentCosting(shipmentId: number, fxOverride?: number | null) {
  const s = await shipmentOf(shipmentId).catch(() => null) ?? (await db.select().from(shipments).where(eq(shipments.id, shipmentId)))[0];
  if (!s) throw new InventoryError("Contenedor no encontrado.");
  const [{ items, payments }, lines] = await Promise.all([costsOf([shipmentId]), costLinesOf(shipmentId, s.status === "received")]);
  const costing = costShipment({ items, payments, lines, fxRate: s.fxRate, today: todayISO(), fxOverride: validFx(fxOverride) ? fxOverride : null });
  return { shipment: s, items, payments, lines, costing };
}

/* ───────────── Final cost into inventory ───────────── */

/**
 * Applies the container's current cost (real for what was paid, estimated for the rest) to the inventory: for each
 * product, the difference against the cost it entered with is spread over the units still in stock.
 * Returns the products adjusted. Can be run again later (e.g. when the last abono is paid at another TRM).
 */
export async function closeCosting(shipmentId: number, userId: number) {
  const { shipment: s, costing, lines } = await shipmentCosting(shipmentId);
  if (s.status !== "received") throw new InventoryError("Primero recibe el contenedor en bodega.");
  if (costing.missingFx) throw new InventoryError("Hay valores en dólares sin TRM: escribe la TRM estimada del contenedor.");
  return db.transaction(async (tx) => {
    const changes: { productId: number; before: number; after: number; delta: number }[] = [];
    for (const l of lines) {
      const final = costing.lines.get(l.id)?.landed ?? 0;
      if (!l.qty || final <= 0) continue;
      const prev = l.landedCents ?? l.unitCostCents;
      const delta = final - prev;
      await tx.update(shipmentLines).set({ landedCents: final }).where(eq(shipmentLines.id, l.id));
      if (delta === 0) continue;
      const [p] = await tx.select({ cost: products.costCents }).from(products).where(eq(products.id, l.productId)).for("update");
      const [st] = await tx.select({ q: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::float8` }).from(stockMovements).where(eq(stockMovements.productId, l.productId));
      if (st.q <= 0) continue; // all sold: the difference already went to the cost of sales
      // The units of this container still in stock carry the difference; the rest of the stock keeps its cost.
      const after = Math.max(0, Math.round(p.cost + (delta * Math.min(l.qty, st.q)) / st.q));
      if (after !== p.cost) {
        await costTag(tx, `Costo final del contenedor ${s.container}`, userId);
        await tx.update(products).set({ costCents: after }).where(eq(products.id, l.productId));
        changes.push({ productId: l.productId, before: p.cost, after, delta });
      }
    }
    await tx.update(shipments).set({ costClosedAt: new Date() }).where(eq(shipments.id, shipmentId));
    return changes;
  });
}

/* ───────────── Payables (cuentas por pagar) ───────────── */

export interface Payable extends LoadedCost {
  container: string; shipmentStatus: string; status: ItemStatus; label: string; bucket: ReturnType<typeof agingBucket>;
}

/** Every cost item with a balance (or all of them), with its status, across containers. */
export async function payables(f: { supplierId?: number; includePaid?: boolean } = {}) {
  const ships = await db.select({ id: shipments.id, container: shipments.container, status: shipments.status, fxRate: shipments.fxRate })
    .from(shipments).where(sql`${shipments.status} <> 'cancelled'`);
  const byId = new Map(ships.map((s) => [s.id, s]));
  const { items, payments } = await costsOf(ships.map((s) => s.id));
  const today = todayISO();
  const out: Payable[] = [];
  for (const i of items) {
    if (f.supplierId && i.supplierId !== f.supplierId) continue;
    const sh = byId.get(i.shipmentId)!;
    const status = itemStatus(i as CostItem, payments.filter((p) => p.costId === i.id) as CostPayment[], sh.fxRate, today);
    if (!f.includePaid && status.balance === 0) continue;
    out.push({ ...i, container: sh.container, shipmentStatus: sh.status, status, label: i.description || conceptLabel(i.concept), bucket: agingBucket(status.daysLate) });
  }
  return { rows: out.sort((a, b) => (a.dueOn ?? "9999") < (b.dueOn ?? "9999") ? -1 : (a.dueOn ?? "9999") > (b.dueOn ?? "9999") ? 1 : a.id - b.id), payments };
}

/** Recent abonos across all containers. */
export async function recentPayments(limit = 30, supplierId?: number) {
  return db.select({
    id: importPayments.id, paidOn: importPayments.paidOn, amountCents: importPayments.amountCents, fxRate: importPayments.fxRate, copCents: importPayments.copCents,
    reference: importPayments.reference, currency: importCosts.currency, concept: importCosts.concept, description: importCosts.description,
    container: shipments.container, shipmentId: shipments.id, supplier: suppliers.name, account: moneyAccounts.name,
    supplierPaymentId: importPayments.supplierPaymentId,
    proofId: sql<number | null>`(select sp.proof_id from supplier_payments sp where sp.id = "import_payments"."supplier_payment_id")`,
  }).from(importPayments)
    .innerJoin(importCosts, eq(importCosts.id, importPayments.costId))
    .innerJoin(shipments, eq(shipments.id, importCosts.shipmentId))
    .leftJoin(suppliers, eq(suppliers.id, importCosts.supplierId))
    .leftJoin(moneyAccounts, eq(moneyAccounts.id, importPayments.accountId))
    .where(and(isNull(importPayments.voidedAt), isNull(importCosts.voidedAt), supplierId ? eq(importCosts.supplierId, supplierId) : undefined))
    .orderBy(desc(importPayments.paidOn), desc(importPayments.id)).limit(limit);
}

/** Payables overdue or due within 5 days, for the alerts and the daily email. */
export async function payableAlerts() {
  return (await payables()).rows.filter((r) => r.status.daysLate != null && r.status.daysLate >= -5);
}

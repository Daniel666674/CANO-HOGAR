// Sales flow for a distributor that sells on credit:
//   order (confirmed, reserves stock) -> dispatch (stock leaves, remisión, receivable) -> payments.
// Payments are allocated to the oldest open dispatches first; any remainder is the customer's credit.
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankLines, customers, locations, moneyAccounts, orderLines, orders, paymentAllocations, payments, products, stockMovements, users,
} from "@/db/schema";
import { InventoryError, recordMovementTx, type Tx } from "@/lib/inventory";
import { allowsDecimals, round3, unitShort } from "@/lib/units";
import { customerPricer } from "@/lib/price-lists";
import { todayISO } from "@/lib/format";

export const orderLabel = (id: number) => `PED-${String(id).padStart(5, "0")}`;
export const remisionLabel = (n: number | null | undefined) => (n ? `REM-${String(n).padStart(5, "0")}` : "—");
export const ORDER_STATUS_LABEL = { confirmed: "Por despachar", dispatched: "Despachado", cancelled: "Anulado" } as const;
export const PAYMENT_METHOD_LABEL = { transferencia: "Transferencia", efectivo: "Efectivo", consignacion: "Consignación", cheque: "Cheque", otro: "Otro" } as const;

const pesos = (cents: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(cents / 100);
const TODAY = sql`(now() at time zone 'America/Bogota')::date`;

/* ───────────────────────── Orders ───────────────────────── */

export interface OrderLineInput { productId: number; qty: number; unitPriceCents?: number | null }

export async function createOrder(input: {
  customerId: number; locationId: number; lines: OrderLineInput[];
  customerRef?: string | null; notes?: string | null; userId: number;
  /** Only administrators may set prices; otherwise each line uses the product's list price. */
  allowPrices: boolean;
  /** An administrator authorises going over the customer's credit limit. */
  overrideCredit?: boolean;
  /** Quote this order comes from: its prices were already approved when it was quoted. */
  quoteId?: number;
}) {
  const lines = input.lines.filter((l) => l.productId && l.qty);
  if (lines.length === 0) throw new InventoryError("Agrega al menos un producto con su cantidad.");
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(customers).where(eq(customers.id, input.customerId));
    if (!c || !c.active) throw new InventoryError("Elige un cliente activo.");
    const [loc] = await tx.select().from(locations).where(eq(locations.id, input.locationId));
    if (!loc || !loc.active) throw new InventoryError("Elige una bodega activa.");
    const prods = new Map((await tx.select().from(products).where(inArray(products.id, lines.map((l) => l.productId)))).map((p) => [p.id, p]));
    const pricer = await customerPricer(c.id, lines.map((l) => l.productId), tx);

    const rows = lines.map((l) => {
      const p = prods.get(l.productId);
      if (!p) throw new InventoryError("Uno de los productos no existe.");
      if (!p.active) throw new InventoryError(`«${p.name}» está inactivo.`);
      const q = round3(l.qty);
      if (!Number.isFinite(q) || q <= 0) throw new InventoryError(`Cantidad inválida para «${p.name}».`);
      if (!allowsDecimals(p.unit) && !Number.isInteger(q)) throw new InventoryError(`«${p.name}» se vende por ${unitShort(p.unit)}: usa un número entero.`);
      const price = input.allowPrices && l.unitPriceCents != null ? Math.round(l.unitPriceCents) : pricer.price(p);
      if (!Number.isFinite(price) || price < 0) throw new InventoryError(`Precio inválido para «${p.name}».`);
      return { productId: p.id, qty: q, unitPriceCents: price };
    });
    const total = rows.reduce((s, r) => s + Math.round(r.qty * r.unitPriceCents), 0);
    if (c.creditLimitCents != null && c.creditDays > 0 && !(input.allowPrices && input.overrideCredit)) {
      // Exposure = everything ordered or dispatched (not cancelled) − every valid payment, plus this order.
      await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, c.id)).for("update");
      const [e] = await tx.execute<{ exposure: number }>(sql`select (
          coalesce((select sum(o.total_cents) from ${orders} o where o.customer_id = ${c.id} and o.status in ('confirmed', 'dispatched')), 0)
        - coalesce((select sum(p.amount_cents) from ${payments} p where p.customer_id = ${c.id} and p.voided_at is null), 0)
      )::float8 as exposure`);
      const after = e.exposure + total;
      if (after > c.creditLimitCents) {
        throw new InventoryError(input.allowPrices
          ? `Este pedido deja a ${c.name} en ${pesos(after)} y su cupo es ${pesos(c.creditLimitCents)}. Marca «Autorizar sobrecupo» si lo apruebas.`
          : `Este pedido supera el cupo de crédito de ${c.name}. Un administrador debe crearlo o autorizarlo.`);
      }
    }
    // Commission goes to the customer's salesperson, or to the salesperson who took the order.
    const [maker] = await tx.select({ role: users.role }).from(users).where(eq(users.id, input.userId));
    const sellerId = c.sellerId ?? (maker?.role === "vendedor" ? input.userId : null);
    const [o] = await tx.insert(orders).values({
      customerId: c.id, locationId: loc.id, totalCents: total, customerRef: input.customerRef || null,
      notes: input.notes || null, createdBy: input.userId, sellerId, quoteId: input.quoteId ?? null,
    }).returning({ id: orders.id });
    await tx.insert(orderLines).values(rows.map((r) => ({ ...r, orderId: o.id })));
    return o.id;
  });
}

/**
 * Dispatches a confirmed order: stock leaves the warehouse, a remisión number is assigned and the receivable starts.
 * With `quantities` (line id → qty) only part may leave: this order keeps what was dispatched and what is left
 * becomes a new confirmed order (a backorder, "saldo") for the same customer, still reserving its goods.
 */
export async function dispatchOrder(input: {
  orderId: number; userId: number; docType?: "remision" | "factura"; invoiceNumber?: string | null;
  vehicle?: string | null; driver?: string | null; freightCents?: number | null;
  quantities?: Map<number, number>;
  /** Every product was checked with the scanner. */
  verified?: boolean;
  /** Users limited to one warehouse may only dispatch from it. */
  onlyLocationId?: number | null;
}) {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
    if (!o) throw new InventoryError("Pedido no encontrado.");
    if (o.status !== "confirmed") throw new InventoryError(`Este pedido ya está ${ORDER_STATUS_LABEL[o.status].toLowerCase()}.`);
    if (input.onlyLocationId && o.locationId !== input.onlyLocationId) throw new InventoryError("Este pedido sale de otra bodega: tu usuario no puede despacharlo.");
    const [c] = await tx.select().from(customers).where(eq(customers.id, o.customerId));
    const all = await tx.select({ line: orderLines, unit: products.unit, name: products.name }).from(orderLines)
      .innerJoin(products, eq(products.id, orderLines.productId)).where(eq(orderLines.orderId, o.id)).orderBy(asc(orderLines.productId));

    // What leaves now and what stays pending.
    const plan = all.map(({ line, unit, name }) => {
      const want = input.quantities?.has(line.id) ? round3(input.quantities.get(line.id)!) : line.qty;
      if (!Number.isFinite(want) || want < 0) throw new InventoryError(`Cantidad inválida para «${name}».`);
      if (want > line.qty) throw new InventoryError(`De «${name}» se pidieron ${line.qty}: no se puede despachar más.`);
      if (!allowsDecimals(unit) && !Number.isInteger(want)) throw new InventoryError(`«${name}» se despacha por ${unitShort(unit)}: usa un número entero.`);
      return { line, ship: want, rest: round3(line.qty - want) };
    });
    if (!plan.some((p) => p.ship > 0)) throw new InventoryError("Escribe cuánto sale de al menos un producto.");
    const partial = plan.some((p) => p.rest > 0);

    let backorderId: number | null = null;
    if (partial) {
      const rest = plan.filter((p) => p.rest > 0);
      const [b] = await tx.insert(orders).values({
        customerId: o.customerId, locationId: o.locationId, customerRef: o.customerRef, createdBy: o.createdBy, sellerId: o.sellerId, quoteId: o.quoteId,
        notes: [`Saldo de ${orderLabel(o.id)}`, o.notes].filter(Boolean).join(" · "), parentOrderId: o.id,
        totalCents: rest.reduce((s, p) => s + Math.round(p.rest * p.line.unitPriceCents), 0),
      }).returning({ id: orders.id });
      backorderId = b.id;
      await tx.insert(orderLines).values(rest.map((p) => ({ orderId: b.id, productId: p.line.productId, qty: p.rest, unitPriceCents: p.line.unitPriceCents })));
      for (const p of plan) {
        if (p.ship === 0) await tx.delete(orderLines).where(eq(orderLines.id, p.line.id));
        else if (p.rest > 0) await tx.update(orderLines).set({ qty: p.ship }).where(eq(orderLines.id, p.line.id));
      }
    }

    // Sorted by product so concurrent dispatches lock rows in the same order.
    for (const p of plan) {
      if (p.ship <= 0) continue;
      await recordMovementTx(tx, {
        productId: p.line.productId, locationId: o.locationId, type: "sale", quantity: p.ship,
        unitPriceCents: p.line.unitPriceCents, reference: orderLabel(o.id), note: c.name, userId: input.userId, source: "order",
      });
    }
    // Numbered last, so a dispatch that fails (not enough stock) doesn't burn a remisión number.
    const [{ n }] = await tx.execute<{ n: number }>(sql`select nextval('remision_number_seq')::int as n`);
    const rem = remisionLabel(n);
    await tx.update(stockMovements).set({ reference: rem, note: `${orderLabel(o.id)} · ${c.name}` })
      .where(and(eq(stockMovements.reference, orderLabel(o.id)), eq(stockMovements.type, "sale")));
    await tx.update(orders).set({
      status: "dispatched", remisionNumber: n, dispatchedAt: new Date(), dispatchedBy: input.userId,
      docType: input.docType ?? "remision", invoiceNumber: input.invoiceNumber || null,
      vehicle: input.vehicle || null, driver: input.driver || null, freightCents: input.freightCents ?? null,
      dueDate: sql`${TODAY} + ${c.creditDays}::int`,
      ...(partial ? { totalCents: plan.reduce((s, p) => s + Math.round(p.ship * p.line.unitPriceCents), 0) } : {}),
      ...(input.verified ? { verifiedAt: new Date(), verifiedBy: input.userId } : {}),
    }).where(eq(orders.id, o.id));
    await applyCredit(tx, o.customerId);
    return { n, backorderId };
  });
}

/** Cancels an order that has not left the warehouse. */
export async function cancelOrder(orderId: number, userId: number, reason?: string | null) {
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!o) throw new InventoryError("Pedido no encontrado.");
    if (o.status !== "confirmed") throw new InventoryError("Solo se puede anular así un pedido que no ha salido. Para uno despachado usa «Anular despacho».");
    await tx.update(orders).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: userId, cancelReason: reason || null }).where(eq(orders.id, orderId));
  });
}

/**
 * Reverses a dispatch (wrong remisión, goods came back): the goods return to stock with "return" movements,
 * payments applied to it go back to the customer's credit, and the order is cancelled.
 */
export async function voidDispatch(orderId: number, userId: number, reason: string) {
  if (!reason.trim()) throw new InventoryError("Escribe el motivo de la anulación.");
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!o) throw new InventoryError("Pedido no encontrado.");
    if (o.status !== "dispatched") throw new InventoryError("Este pedido no está despachado.");
    await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, o.customerId)).for("update");
    const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, o.id)).orderBy(asc(orderLines.productId));
    const out = await tx.select({ productId: stockMovements.productId, cost: stockMovements.unitCostCents }).from(stockMovements)
      .where(and(eq(stockMovements.reference, remisionLabel(o.remisionNumber)), eq(stockMovements.type, "sale")));
    const costOf = new Map(out.map((m) => [m.productId, m.cost]));
    for (const l of lines) {
      await recordMovementTx(tx, {
        productId: l.productId, locationId: o.locationId, type: "return", quantity: l.qty, unitCostCents: costOf.get(l.productId) ?? null,
        reference: `ANULA ${remisionLabel(o.remisionNumber)}`, note: reason, userId, source: "order",
      });
    }
    await tx.delete(paymentAllocations).where(eq(paymentAllocations.orderId, o.id));
    await tx.update(orders).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: userId, cancelReason: reason }).where(eq(orders.id, o.id));
    await applyCredit(tx, o.customerId);
  });
}

export async function setInvoiceNumber(orderId: number, invoiceNumber: string | null) {
  await db.update(orders).set({ invoiceNumber: invoiceNumber || null, docType: invoiceNumber ? "factura" : "remision" }).where(eq(orders.id, orderId));
}

/* ───────────────────────── Payments ───────────────────────── */

/**
 * Allocates every unallocated payment amount of a customer to their open dispatches, oldest due date first.
 * Call inside a transaction; it locks the customer row so two payments can't allocate the same balance.
 */
export async function applyCredit(tx: Tx, customerId: number) {
  await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId)).for("update");
  const free = await tx.execute<{ id: number; left: number }>(sql`
    select p.id, (p.amount_cents - coalesce(sum(a.amount_cents), 0))::float8 as left
    from ${payments} p left join ${paymentAllocations} a on a.payment_id = p.id
    where p.customer_id = ${customerId} and p.voided_at is null
    group by p.id having p.amount_cents - coalesce(sum(a.amount_cents), 0) > 0
    order by p.received_on, p.id`);
  if (free.length === 0) return;
  const open = await tx.execute<{ id: number; left: number }>(sql`
    select o.id, (o.total_cents - coalesce(sum(a.amount_cents), 0))::float8 as left
    from ${orders} o left join ${paymentAllocations} a on a.order_id = o.id
    where o.customer_id = ${customerId} and o.status = 'dispatched'
    group by o.id having o.total_cents - coalesce(sum(a.amount_cents), 0) > 0
    order by o.due_date, o.id`);
  let i = 0, j = 0;
  const pay = free.map((r) => ({ ...r })), due = open.map((r) => ({ ...r }));
  while (i < pay.length && j < due.length) {
    const amt = Math.min(pay[i].left, due[j].left);
    await tx.insert(paymentAllocations).values({ paymentId: pay[i].id, orderId: due[j].id, amountCents: amt });
    pay[i].left -= amt; due[j].left -= amt;
    if (pay[i].left === 0) i++;
    if (due[j].left === 0) j++;
  }
}

export interface PaymentInput {
  customerId: number; amountCents: number; receivedOn: string; method: keyof typeof PAYMENT_METHOD_LABEL;
  accountId?: number | null; reference?: string | null; note?: string | null; orderId?: number | null; userId: number;
  proofId?: number | null; // the receipt, saved first with saveProofTx
}

export function registerPayment(input: PaymentInput) {
  return db.transaction((tx) => registerPaymentTx(tx, input));
}

/** Same as registerPayment, inside a transaction the caller already opened. */
export async function registerPaymentTx(tx: Tx, input: PaymentInput) {
  if (!Number.isFinite(input.amountCents) || input.amountCents <= 0) throw new InventoryError("El valor del pago debe ser mayor que cero.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.receivedOn)) throw new InventoryError("Fecha del pago inválida.");
  if (input.receivedOn > todayISO()) throw new InventoryError("La fecha del pago no puede ser futura.");
  {
    const [c] = await tx.select().from(customers).where(eq(customers.id, input.customerId)).for("update");
    if (!c) throw new InventoryError("Cliente no encontrado.");
    const [p] = await tx.insert(payments).values({
      customerId: c.id, amountCents: Math.round(input.amountCents), receivedOn: input.receivedOn, method: input.method,
      accountId: input.accountId || null, reference: input.reference || null, note: input.note || null, createdBy: input.userId, proofId: input.proofId ?? null,
    }).returning({ id: payments.id });
    if (input.orderId) {
      // Pay the chosen remisión first; the rest goes to the oldest open ones.
      const [o] = await tx.execute<{ id: number; customer_id: number; status: string; left: number }>(sql`
        select o.id, o.customer_id, o.status, (o.total_cents - coalesce(sum(a.amount_cents), 0))::float8 as left
        from ${orders} o left join ${paymentAllocations} a on a.order_id = o.id where o.id = ${input.orderId} group by o.id`);
      if (!o || o.customer_id !== c.id || o.status !== "dispatched") throw new InventoryError("La remisión elegida no es de este cliente o no está despachada.");
      const amt = Math.min(o.left, Math.round(input.amountCents));
      if (amt > 0) await tx.insert(paymentAllocations).values({ paymentId: p.id, orderId: o.id, amountCents: amt });
    }
    await applyCredit(tx, c.id);
    return p.id;
  }
}

export async function voidPayment(paymentId: number, userId: number) {
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(payments).where(eq(payments.id, paymentId)).for("update");
    if (!p) throw new InventoryError("Pago no encontrado.");
    if (p.voidedAt) throw new InventoryError("Este pago ya estaba anulado.");
    await tx.update(payments).set({ voidedAt: new Date(), voidedBy: userId }).where(eq(payments.id, paymentId));
    await tx.delete(paymentAllocations).where(eq(paymentAllocations.paymentId, paymentId));
    // If the bank statement line was matched to this payment, it goes back to pending.
    await tx.update(bankLines).set({ status: "pending", paymentId: null }).where(eq(bankLines.paymentId, paymentId));
    await applyCredit(tx, p.customerId);
  });
}

/* ───────────────────────── Queries ───────────────────────── */

/** Quantity promised in orders not yet dispatched, per product (optionally for one warehouse). */
export async function reservedByProduct(locationId?: number) {
  const rows = await db.select({ productId: orderLines.productId, qty: sql<number>`sum(${orderLines.qty})::float8` })
    .from(orderLines).innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(and(eq(orders.status, "confirmed"), locationId ? eq(orders.locationId, locationId) : undefined))
    .groupBy(orderLines.productId);
  return new Map(rows.map((r) => [r.productId, r.qty]));
}

const paidSql = sql<number>`coalesce((select sum(a.amount_cents) from ${paymentAllocations} a where a.order_id = ${orders.id}), 0)::float8`;

export async function listOrders(f: { status?: "confirmed" | "dispatched" | "cancelled"; customerId?: number; q?: string; limit?: number; createdBy?: number; locationId?: number | null } = {}) {
  const q = f.q?.trim();
  return db.select({
    id: orders.id, status: orders.status, createdAt: orders.createdAt, dispatchedAt: orders.dispatchedAt, dueDate: orders.dueDate,
    remisionNumber: orders.remisionNumber, invoiceNumber: orders.invoiceNumber, customerRef: orders.customerRef,
    totalCents: orders.totalCents, paidCents: paidSql, customerId: customers.id, customer: customers.name, city: customers.city,
    location: locations.name, lines: sql<number>`(select count(*) from ${orderLines} l where l.order_id = ${orders.id})::int`,
    parentOrderId: orders.parentOrderId, verifiedAt: orders.verifiedAt,
    createdByName: sql<string | null>`(select name from ${users} where id = ${orders.createdBy})`,
  }).from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .innerJoin(locations, eq(locations.id, orders.locationId))
    .where(and(
      f.status ? eq(orders.status, f.status) : undefined,
      f.customerId ? eq(orders.customerId, f.customerId) : undefined,
      f.createdBy ? eq(orders.createdBy, f.createdBy) : undefined,
      f.locationId ? eq(orders.locationId, f.locationId) : undefined,
      q ? sql`(${customers.name} ilike ${"%" + q + "%"} or ${orders.customerRef} ilike ${"%" + q + "%"} or ${orders.invoiceNumber} ilike ${"%" + q + "%"}
        or ('PED-' || lpad(${orders.id}::text, 5, '0')) ilike ${"%" + q + "%"} or ('REM-' || lpad(${orders.remisionNumber}::text, 5, '0')) ilike ${"%" + q + "%"})` : undefined,
    ))
    .orderBy(desc(orders.id)).limit(f.limit ?? 200);
}
export type OrderRow = Awaited<ReturnType<typeof listOrders>>[number];

export async function getOrder(id: number) {
  const [o] = await db.select().from(orders).where(eq(orders.id, id));
  if (!o) return null;
  const [customer] = await db.select().from(customers).where(eq(customers.id, o.customerId));
  const [location] = await db.select().from(locations).where(eq(locations.id, o.locationId));
  const lines = await db.select({
    id: orderLines.id, productId: orderLines.productId, qty: orderLines.qty, unitPriceCents: orderLines.unitPriceCents,
    sku: products.sku, name: products.name, unit: products.unit, metersPerRoll: products.metersPerRoll, metersAvg: products.metersAvg, barcode: products.barcode,
    weightKg: products.weightKg, volumeM3: products.volumeM3,
    bin: sql<string | null>`(select b.bin from product_bins b where b.product_id = ${orderLines.productId} and b.location_id = ${o.locationId})`,
  }).from(orderLines).innerJoin(products, eq(products.id, orderLines.productId)).where(eq(orderLines.orderId, id)).orderBy(asc(orderLines.id));
  const related = await db.select({ id: orders.id, status: orders.status, parentOrderId: orders.parentOrderId }).from(orders)
    .where(sql`${orders.parentOrderId} = ${o.id} or ${orders.id} = ${o.parentOrderId ?? 0}`).orderBy(asc(orders.id));
  const allocs = await db.select({
    id: paymentAllocations.id, amountCents: paymentAllocations.amountCents, paymentId: payments.id,
    receivedOn: payments.receivedOn, method: payments.method, reference: payments.reference, account: moneyAccounts.name,
  }).from(paymentAllocations).innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .leftJoin(moneyAccounts, eq(moneyAccounts.id, payments.accountId))
    .where(eq(paymentAllocations.orderId, id)).orderBy(asc(payments.receivedOn));
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
  const paid = allocs.reduce((s, a) => s + a.amountCents, 0);
  return {
    ...o, customer, location, lines, allocs, paidCents: paid, balanceCents: o.status === "dispatched" ? o.totalCents - paid : 0,
    createdByName: o.createdBy ? names.get(o.createdBy) : null, dispatchedByName: o.dispatchedBy ? names.get(o.dispatchedBy) : null,
    cancelledByName: o.cancelledBy ? names.get(o.cancelledBy) : null, verifiedByName: o.verifiedBy ? names.get(o.verifiedBy) : null,
    parent: related.find((r) => r.id === o.parentOrderId) ?? null, backorders: related.filter((r) => r.parentOrderId === o.id),
  };
}
export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getOrder>>>;

/** Dispatched documents with something left to pay, oldest due date first. */
export async function openReceivables(customerId?: number) {
  return db.execute<{
    id: number; remision_number: number; invoice_number: string | null; customer_id: number; customer: string;
    dispatched_at: Date; due_date: string; total: number; paid: number; balance: number; days_overdue: number;
  }>(sql`
    select o.id, o.remision_number, o.invoice_number, o.customer_id, c.name as customer, o.dispatched_at,
           to_char(o.due_date, 'YYYY-MM-DD') as due_date, o.total_cents::float8 as total,
           coalesce(sum(a.amount_cents), 0)::float8 as paid,
           (o.total_cents - coalesce(sum(a.amount_cents), 0))::float8 as balance,
           greatest(0, ${TODAY} - o.due_date)::int as days_overdue
    from ${orders} o join ${customers} c on c.id = o.customer_id
    left join ${paymentAllocations} a on a.order_id = o.id
    where o.status = 'dispatched' ${customerId ? sql`and o.customer_id = ${customerId}` : sql``}
    group by o.id, c.name
    having o.total_cents - coalesce(sum(a.amount_cents), 0) > 0
    order by o.due_date, o.id`);
}
export type Receivable = Awaited<ReturnType<typeof openReceivables>>[number];

export const AGING = [
  { key: "current", label: "Al día", test: (d: number) => d === 0 },
  { key: "d30", label: "1–30 días", test: (d: number) => d >= 1 && d <= 30 },
  { key: "d60", label: "31–60 días", test: (d: number) => d >= 31 && d <= 60 },
  { key: "d90", label: "61–90 días", test: (d: number) => d >= 61 && d <= 90 },
  { key: "over", label: "Más de 90", test: (d: number) => d > 90 },
] as const;

export function aging(rows: Receivable[]) {
  return AGING.map((b) => {
    const r = rows.filter((x) => b.test(x.days_overdue));
    return { ...b, count: r.length, amount: r.reduce((s, x) => s + x.balance, 0) };
  });
}

/** Per customer: what they owe, how much is overdue, unapplied credit and last order. */
export async function customerSummaries() {
  const rows = await db.execute<{
    id: number; open: number; overdue: number; oldest_due: string | null; max_days: number; credit: number; last_order: Date | null; pending_orders: number;
  }>(sql`
    with bal as (
      select o.customer_id, o.due_date, (o.total_cents - coalesce((select sum(a.amount_cents) from ${paymentAllocations} a where a.order_id = o.id), 0)) as b
      from ${orders} o where o.status = 'dispatched'
    ), cred as (
      select p.customer_id, sum(p.amount_cents - coalesce((select sum(a.amount_cents) from ${paymentAllocations} a where a.payment_id = p.id), 0)) as c
      from ${payments} p where p.voided_at is null group by p.customer_id
    )
    select c.id,
      coalesce((select sum(b) from bal where bal.customer_id = c.id and b > 0), 0)::float8 as open,
      coalesce((select sum(b) from bal where bal.customer_id = c.id and b > 0 and due_date < ${TODAY}), 0)::float8 as overdue,
      (select to_char(min(due_date), 'YYYY-MM-DD') from bal where bal.customer_id = c.id and b > 0) as oldest_due,
      coalesce((select max(${TODAY} - due_date) from bal where bal.customer_id = c.id and b > 0 and due_date < ${TODAY}), 0)::int as max_days,
      coalesce((select c2.c from cred c2 where c2.customer_id = c.id), 0)::float8 as credit,
      (select max(created_at) from ${orders} o where o.customer_id = c.id and o.status <> 'cancelled') as last_order,
      (select count(*) from ${orders} o where o.customer_id = c.id and o.status = 'confirmed')::int as pending_orders
    from ${customers} c`);
  return new Map(rows.map((r) => [r.id, r]));
}
export type CustomerSummary = NonNullable<Awaited<ReturnType<typeof customerSummaries>> extends Map<number, infer V> ? V : never>;

export const listCustomers = (includeInactive = false) =>
  db.select().from(customers).where(includeInactive ? undefined : eq(customers.active, true)).orderBy(asc(customers.name));

export const listAccounts = (includeInactive = false) =>
  db.select().from(moneyAccounts).where(includeInactive ? undefined : eq(moneyAccounts.active, true)).orderBy(asc(moneyAccounts.name));

export async function listPayments(f: { customerId?: number; limit?: number; from?: string; to?: string } = {}) {
  return db.select({
    id: payments.id, receivedOn: payments.receivedOn, amountCents: payments.amountCents, method: payments.method,
    reference: payments.reference, note: payments.note, voidedAt: payments.voidedAt, createdAt: payments.createdAt, proofId: payments.proofId,
    customerId: customers.id, customer: customers.name, account: moneyAccounts.name, recordedBy: users.name,
    applied: sql<number>`coalesce((select sum(a.amount_cents) from ${paymentAllocations} a where a.payment_id = ${payments.id}), 0)::float8`,
    applyTo: sql<string | null>`(select string_agg('REM-' || lpad(o.remision_number::text, 5, '0'), ', ' order by o.remision_number)
      from ${paymentAllocations} a join ${orders} o on o.id = a.order_id where a.payment_id = ${payments.id})`,
  }).from(payments)
    .innerJoin(customers, eq(customers.id, payments.customerId))
    .leftJoin(moneyAccounts, eq(moneyAccounts.id, payments.accountId))
    .leftJoin(users, eq(users.id, payments.createdBy))
    .where(and(
      f.customerId ? eq(payments.customerId, f.customerId) : undefined,
      f.from ? sql`${payments.receivedOn} >= ${f.from}::date` : undefined,
      f.to ? sql`${payments.receivedOn} <= ${f.to}::date` : undefined,
    ))
    .orderBy(desc(payments.receivedOn), desc(payments.id)).limit(f.limit ?? 100);
}

/** Money received per account in a period (voided payments excluded). */
export async function receivedByAccount(from: string, to: string) {
  return db.execute<{ account: string; n: number; total: number }>(sql`
    select coalesce(m.name, 'Sin cuenta') as account, count(*)::int as n, sum(p.amount_cents)::float8 as total
    from ${payments} p left join ${moneyAccounts} m on m.id = p.account_id
    where p.voided_at is null and p.received_on between ${from}::date and ${to}::date
    group by 1 order by 3 desc`);
}

/** Counts for the dashboard. */
export async function salesOverview() {
  const [r] = await db.execute<{ pending: number; open: number; overdue: number; overdue_docs: number }>(sql`
    with bal as (
      select o.due_date, (o.total_cents - coalesce((select sum(a.amount_cents) from ${paymentAllocations} a where a.order_id = o.id), 0)) as b
      from ${orders} o where o.status = 'dispatched'
    )
    select (select count(*) from ${orders} where status = 'confirmed')::int as pending,
      coalesce((select sum(b) from bal where b > 0), 0)::float8 as open,
      coalesce((select sum(b) from bal where b > 0 and due_date < ${TODAY}), 0)::float8 as overdue,
      (select count(*) from bal where b > 0 and due_date < ${TODAY})::int as overdue_docs`);
  return r;
}


/** Stock minus quantity reserved by confirmed orders, per product and warehouse. */
export async function availability(excludeOrderId?: number) {
  const rows = await db.execute<{ product_id: number; location_id: number; qty: number }>(sql`
    select product_id, location_id, sum(q)::float8 as qty from (
      select product_id, location_id, qty_change as q from stock_movements
      union all
      select l.product_id, o.location_id, -l.qty from ${orderLines} l join ${orders} o on o.id = l.order_id
      where o.status = 'confirmed' ${excludeOrderId ? sql`and o.id <> ${excludeOrderId}` : sql``}
    ) x group by 1, 2`);
  const m = new Map<number, Record<number, number>>();
  for (const r of rows) {
    const rec = m.get(r.product_id) ?? {};
    rec[r.location_id] = round3(r.qty);
    m.set(r.product_id, rec);
  }
  return m;
}

/** Dispatched sales per person who created the order (salespeople and everyone else), in a period. */
export async function salesBySeller(from: string, to: string) {
  return db.execute<{ user_id: number | null; name: string; role: string | null; orders: number; customers: number; total: number }>(sql`
    select o.created_by as user_id, coalesce(u.name, 'Sin registrar') as name, u.role::text as role, count(*)::int as orders,
      count(distinct o.customer_id)::int as customers, sum(o.total_cents)::float8 as total
    from ${orders} o left join ${users} u on u.id = o.created_by
    where o.status = 'dispatched' and (o.dispatched_at at time zone 'UTC' at time zone 'America/Bogota')::date between ${from}::date and ${to}::date
    group by 1, 2, 3 order by total desc`);
}

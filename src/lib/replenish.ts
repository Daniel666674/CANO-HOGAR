// How much to order and when, from real sales:
//   daily sales     = units sold in the last 90 days ÷ days (fewer days for a product that is newer than that)
//   reorder level   = daily × supplier lead time + daily × safety days  (never below the product's manual minimum)
//   target          = reorder level + daily × days an order must cover
//   position        = available (stock − reserved) + on its way (containers and open purchase orders)
//   suggested order = target − position, when position is at or below the reorder level, rounded up to whole packs
import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { productPacks, products, purchaseOrderLines, purchaseOrders, shipmentLines, shipments, stockMovements, suppliers } from "@/db/schema";
import { listStock, type StockRow } from "@/lib/inventory";
import { availability } from "@/lib/availability";
import { getSettings } from "@/lib/control";
import { round3 } from "@/lib/units";

const DAY = 864e5;
const isNational = (s: { country: string | null; currency: string }) => s.currency === "COP" || /colombia/i.test(s.country ?? "");

/** Lead time to use when the supplier has none set and no history: national 15 days, abroad 75, unknown 30. */
export const defaultLeadDays = (s: { country: string | null; currency: string } | null) => (s ? (isNational(s) ? 15 : 75) : 30);

/* ───────────── Supplier performance ───────────── */

export interface SupplierMetrics {
  orders: number;          // orders/containers received in the last 12 months
  leadDays: number | null; // average days from ordering to first receipt
  fillRate: number | null; // % of the ordered quantity that arrived (closed orders and received containers)
  late: number;            // purchase orders received after their promised date
}

export async function supplierMetrics(): Promise<Map<number, SupplierMetrics>> {
  const rows = await db.execute<{ supplier_id: number; kind: string; days: number | null; ordered: number; received: number; late: boolean }>(sql`
    select po.supplier_id, 'po' as kind,
      extract(epoch from (po.first_received_at - po.created_at)) / 86400.0 as days,
      (select coalesce(sum(qty_ordered), 0) from ${purchaseOrderLines} where po_id = po.id)::float8 as ordered,
      (select coalesce(sum(qty_received), 0) from ${purchaseOrderLines} where po_id = po.id)::float8 as received,
      (po.expected_on is not null and (po.first_received_at at time zone 'UTC' at time zone 'America/Bogota')::date > po.expected_on) as late
    from ${purchaseOrders} po
    where po.first_received_at is not null and po.first_received_at >= now() - interval '365 days'
    union all
    select s.supplier_id, 'ship',
      ((s.received_at at time zone 'UTC' at time zone 'America/Bogota')::date - coalesce(s.ordered_on, (s.created_at at time zone 'UTC' at time zone 'America/Bogota')::date))::float8,
      (select coalesce(sum(qty_expected), 0) from ${shipmentLines} where shipment_id = s.id)::float8,
      (select coalesce(sum(qty_received), 0) from ${shipmentLines} where shipment_id = s.id)::float8,
      false
    from ${shipments} s
    where s.status = 'received' and s.supplier_id is not null and s.received_at >= now() - interval '365 days'`);
  const acc = new Map<number, { n: number; days: number[]; ordered: number; received: number; late: number }>();
  for (const r of rows) {
    const a = acc.get(r.supplier_id) ?? { n: 0, days: [], ordered: 0, received: 0, late: 0 };
    a.n++;
    if (r.days != null && r.days >= 0) a.days.push(Number(r.days));
    a.ordered += r.ordered; a.received += r.received;
    if (r.late) a.late++;
    acc.set(r.supplier_id, a);
  }
  const out = new Map<number, SupplierMetrics>();
  for (const [id, a] of acc) {
    out.set(id, {
      orders: a.n,
      leadDays: a.days.length ? Math.round(a.days.reduce((s, d) => s + d, 0) / a.days.length) : null,
      fillRate: a.ordered > 0 ? Math.min(100, Math.round((a.received / a.ordered) * 1000) / 10) : null,
      late: a.late,
    });
  }
  return out;
}

/* ───────────── Suggestions ───────────── */

export type ReplenishState = "urgent" | "order" | "ok" | "idle";

export interface ReplenishRow extends StockRow {
  reserved: number; available: number; transit: number;
  daily: number;            // average units sold per day
  daysLeft: number | null;  // days the available stock lasts at that pace
  stockoutOn: string | null;
  leadDays: number; leadSource: "proveedor" | "historial" | "estimado";
  reorderLevel: number; target: number; position: number;
  suggest: number;          // rounded up to whole packs
  packQty: number | null; packName: string | null;
  state: ReplenishState;    // urgent: runs out before a new order could arrive · order: at or under the reorder level
  national: boolean;
}

export async function replenishment(): Promise<ReplenishRow[]> {
  const [stock, av, settings, metrics, sups, sales, packs] = await Promise.all([
    listStock(), availability(), getSettings(), supplierMetrics(),
    db.select().from(suppliers),
    db.select({ productId: stockMovements.productId, units: sql<number>`sum(-${stockMovements.qtyChange})::float8` })
      .from(stockMovements).where(and(eq(stockMovements.type, "sale"), gte(stockMovements.createdAt, sql`now() - interval '90 days'`)))
      .groupBy(stockMovements.productId),
    db.select().from(productPacks).where(eq(productPacks.active, true)),
  ]);
  const created = new Map((await db.select({ id: products.id, at: products.createdAt }).from(products)).map((p) => [p.id, p.at]));
  const sold = new Map(sales.map((s) => [s.productId, s.units]));
  const supById = new Map(sups.map((s) => [s.id, s]));
  const now = Date.now();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
  const addDays = (n: number) => new Date(Date.parse(today + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

  return stock.filter((p) => p.active).map((p) => {
    const a = av(p);
    const age = Math.floor((now - (created.get(p.id)?.getTime() ?? now)) / DAY);
    const window = Math.min(90, Math.max(14, age));
    const daily = (sold.get(p.id) ?? 0) / window;
    const sup = p.supplierId ? supById.get(p.supplierId) ?? null : null;
    const m = p.supplierId ? metrics.get(p.supplierId) : undefined;
    const leadSource = sup?.leadTimeDays != null ? "proveedor" as const : m?.leadDays != null ? "historial" as const : "estimado" as const;
    const leadDays = sup?.leadTimeDays ?? m?.leadDays ?? defaultLeadDays(sup);
    const reorderLevel = Math.ceil(round3(Math.max(p.reorderPoint, daily * (leadDays + settings.safety_days))));
    const target = Math.ceil(round3(Math.max(reorderLevel + daily * settings.cover_days, p.reorderPoint * 2)));
    const position = round3(a.available + a.transit);
    const pack = packs.filter((k) => k.productId === p.id).sort((x, y) => y.qty - x.qty)[0] ?? null;
    let suggest = 0;
    if (reorderLevel > 0 && position <= reorderLevel) {
      let need = Math.max(target - position, 1);
      if (pack && pack.qty > 0) need = Math.ceil(need / pack.qty) * pack.qty;
      else need = Math.ceil(round3(need)); // orders go in whole units, also for meters and kilos
      suggest = round3(need);
    }
    const daysLeft = daily > 0 ? Math.max(0, Math.floor(a.available / daily)) : null;
    const state: ReplenishState = reorderLevel === 0 && daily === 0 ? "idle"
      : daysLeft != null && daysLeft <= leadDays && suggest > 0 ? "urgent"
      : suggest > 0 ? "order" : "ok";
    return {
      ...p, reserved: a.reserved, available: a.available, transit: a.transit,
      daily: Math.round(daily * 100) / 100, daysLeft, stockoutOn: daysLeft != null ? addDays(daysLeft) : null,
      leadDays, leadSource, reorderLevel, target, position, suggest,
      packQty: pack?.qty ?? null, packName: pack?.name ?? null, state, national: sup ? isNational(sup) : true,
    };
  });
}

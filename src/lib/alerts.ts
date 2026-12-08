// Everything that needs attention today, in one list. Used by the Alertas page, the dashboard and the daily email.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { docAlerts } from "@/lib/imports";
import { payableAlerts } from "@/lib/import-finance";
import { inCurrency } from "@/lib/import-costing";
import { openReceivables, orderLabel, remisionLabel } from "@/lib/sales";
import { reconcileSummary } from "@/lib/reconcile";
import { countsWaiting, cycleSchedule } from "@/lib/counts";
import { pendingAdjustments, warehouseHealth } from "@/lib/control";
import { replenishment } from "@/lib/replenish";
import { poDue, poLabel } from "@/lib/purchase-orders";
import { todayISO, shortDay } from "@/lib/format";
import { money, fmtQty } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { getAllSettings } from "@/lib/settings";
import { pendingRequests } from "@/lib/portal";
import { acceptedWaiting } from "@/lib/quotes";
import { listReturns, returnLabel, unclosedDays } from "@/lib/warehouse";

export interface Alert {
  level: "bad" | "warn" | "info";
  area: "Importaciones" | "Proveedores" | "Cartera" | "Despachos" | "Inventario" | "Bancos";
  title: string;
  detail: string;
  href: string;
  /** Only for users who see money. */
  finance?: boolean;
  /** Groups alerts of the same kind into one task on the dashboard. */
  key: AlertKey;
}

export type AlertKey = "returns" | "close" | "docs" | "payables" | "cartera" | "late-orders" | "reorder" | "below-cost" | "dead"
  | "arriving" | "po" | "count-approve" | "adj-approve" | "cycle" | "bank" | "store" | "quotes";

const RANK = { bad: 0, warn: 1, info: 2 };

export async function alerts(finance: boolean): Promise<Alert[]> {
  const badDays = (await getAllSettings()).overdue_bad_days;
  const today = todayISO();
  const [docs, recv, stock, rec, late, waiting, pay, adj, cycle, health, below, arriving, pos] = await Promise.all([
    docAlerts(), finance ? openReceivables() : Promise.resolve([]), replenishment(),
    finance ? reconcileSummary() : Promise.resolve(null),
    db.execute<{ id: number; customer: string; days: number }>(sql`
      select o.id, c.name as customer, ((now() at time zone 'America/Bogota')::date - (o.created_at at time zone 'UTC' at time zone 'America/Bogota')::date)::int as days
      from ${orders} o join customers c on c.id = o.customer_id
      where o.status = 'confirmed' and o.created_at < now() - interval '2 days' order by o.id`),
    finance ? countsWaiting() : Promise.resolve(0),
    finance ? payableAlerts() : Promise.resolve([]),
    finance ? pendingAdjustments() : Promise.resolve(0),
    cycleSchedule(),
    finance ? warehouseHealth() : Promise.resolve(null),
    // Sales below cost in the last 7 days.
    finance ? db.execute<{ id: number; product_id: number; name: string; reference: string | null; price: number; cost: number; qty: number }>(sql`
      select m.id, m.product_id, p.name, m.reference, m.unit_price_cents as price, m.unit_cost_cents as cost, -m.qty_change::float8 as qty
      from stock_movements m join products p on p.id = m.product_id
      where m.type = 'sale' and m.created_at >= now() - interval '7 days' and m.unit_price_cents < m.unit_cost_cents
        and not exists (select 1 from stock_movements r where r.reverses_id = m.id)
      order by m.id desc limit 20`) : Promise.resolve([]),
    // Containers on the water arriving this week (or past their ETA).
    db.execute<{ id: number; container: string; eta: string }>(sql`
      select id, container, to_char(eta, 'YYYY-MM-DD') as eta from shipments
      where status = 'transit' and eta is not null and eta <= ${today}::date + 7 order by eta`),
    poDue(today),
  ]);
  const [returns, unclosed, store, accepted] = await Promise.all([listReturns({ status: "pending", limit: 50 }), unclosedDays(), pendingRequests(), acceptedWaiting()]);
  const out: Alert[] = [];
  if (accepted) {
    out.push({ key: "quotes", level: "warn", area: "Despachos", title: `${accepted === 1 ? "Una cotización aceptada" : `${accepted} cotizaciones aceptadas`} por el cliente sin pedido`, detail: "El cliente ya dijo que sí: conviértelas en pedido para apartar la mercancía", href: "/quotes?ver=aceptada", finance: true });
  }
  if (store) {
    out.push({ key: "store", level: "warn", area: "Despachos", title: `${store === 1 ? "Un pedido" : `${store} pedidos`} de la tienda en línea por revisar`, detail: "Los clientes esperan la confirmación: apruébalos para apartar la mercancía", href: "/orders/tienda" });
  }
  for (const r of returns) {
    const days = Math.floor((Date.now() - new Date(r.createdAt).getTime()) / 864e5);
    out.push({
      key: "returns", level: days >= 3 ? "warn" : "info", area: "Inventario", title: `${returnLabel(r.id)} en revisión${days ? ` hace ${days} días` : ""}`,
      detail: `${fmtQty(r.qty)} ${unitShort(r.unit)} de ${r.product}${r.customer ? ` · ${r.customer}` : ""}: no está en el inventario hasta revisarla`, href: "/returns",
    });
  }
  if (unclosed.length) {
    out.push({ key: "close", level: "info", area: "Inventario", title: `${unclosed.length === 1 ? "Un día" : `${unclosed.length} días`} sin cierre`, detail: unclosed.map(shortDay).join(", "), href: `/close?day=${unclosed[unclosed.length - 1]}` });
  }
  for (const s of docs) {
    out.push({
      key: "docs", level: s.clock.state === "late" ? "bad" : "warn", area: "Importaciones",
      title: `Contenedor ${s.container}: ${s.clock.label.toLowerCase()}`,
      detail: `Faltan ${s.missing} de ${s.docs} documentos${s.supplier ? ` · ${s.supplier}` : ""}`, href: `/imports/${s.id}`,
    });
  }
  for (const p of pay) {
    const d = p.status.daysLate ?? 0;
    out.push({
      key: "payables", level: d > 0 ? "bad" : "warn", area: "Proveedores", finance: true,
      title: `${d > 0 ? "Pago vencido" : d === 0 ? "Pago vence hoy" : `Pago en ${-d} ${d === -1 ? "día" : "días"}`}: ${p.supplier ?? p.label} ${inCurrency(p.status.balance, p.currency)}`,
      detail: `${p.label} · ${p.container}${d > 0 ? ` · vencido hace ${d} ${d === 1 ? "día" : "días"}` : ""}`, href: `/imports/${p.shipmentId}?tab=costos`,
    });
  }
  for (const r of recv.filter((x) => x.days_overdue > 0)) {
    out.push({
      key: "cartera", level: r.days_overdue > badDays ? "bad" : "warn", area: "Cartera", finance: true,
      title: `${r.customer} debe ${money(r.balance)}`, detail: `${remisionLabel(r.remision_number)} · vencida hace ${r.days_overdue} días`, href: `/customers/${r.customer_id}`,
    });
  }
  for (const o of late) {
    out.push({ key: "late-orders", level: "warn", area: "Despachos", title: `${orderLabel(o.id)} lleva ${o.days} días sin despachar`, detail: o.customer, href: `/orders/${o.id}` });
  }
  for (const p of stock.filter((x) => x.suggest > 0)) {
    const out0 = p.available <= 0;
    out.push({
      key: "reorder", level: p.state === "urgent" ? "warn" : "info", area: "Inventario",
      title: out0 ? `${p.name} agotado` : p.state === "urgent" ? `${p.name} se agota en ${p.daysLeft} ${p.daysLeft === 1 ? "día" : "días"}` : `${p.name}: toca pedir`,
      detail: `Disponible ${fmtQty(p.available)} ${unitShort(p.unit)}${p.transit ? ` · en camino ${fmtQty(p.transit)}` : ""}${p.daily ? ` · vende ${fmtQty(p.daily)}/día` : ""} · el proveedor tarda ${p.leadDays} días · pedir ${fmtQty(p.suggest)}`,
      href: "/reorder",
    });
  }
  for (const m of below) {
    out.push({
      key: "below-cost", level: "warn", area: "Despachos", finance: true, title: `Venta bajo costo: ${m.name}`,
      detail: `${m.reference ?? ""} · ${fmtQty(m.qty)} a ${money(m.price)} (costo ${money(m.cost)})`, href: `/movements/${m.id}`,
    });
  }
  if (health && health.deadCount > 0) {
    out.push({
      key: "dead", level: "info", area: "Inventario", finance: true, title: `${health.deadCount} ${health.deadCount === 1 ? "producto" : "productos"} sin venta en ${health.deadDays} días`,
      detail: `${money(health.deadValue)} a costo quieto en bodega: considera promoción o liquidación`, href: "/abc",
    });
  }
  for (const c of arriving) {
    const lateEta = c.eta < today;
    out.push({
      key: "arriving", level: lateEta ? "warn" : "info", area: "Importaciones",
      title: lateEta ? `Contenedor ${c.container} debía llegar el ${shortDay(c.eta)}` : `Contenedor ${c.container} llega ${c.eta === today ? "hoy" : `el ${shortDay(c.eta)}`}`,
      detail: lateEta ? "Sigue «en tránsito»: confirma con la naviera o marca la llegada" : "Prepara espacio en bodega y los documentos", href: `/imports/${c.id}`,
    });
  }
  for (const o of pos) {
    const lateP = o.expectedOn! < today;
    out.push({
      key: "po", level: lateP ? "warn" : "info", area: "Proveedores",
      title: lateP ? `${poLabel(o.id)} de ${o.supplier} está atrasada` : `${poLabel(o.id)} de ${o.supplier} llega ${o.expectedOn === today ? "hoy" : `el ${shortDay(o.expectedOn!)}`}`,
      detail: lateP ? `Debía llegar el ${shortDay(o.expectedOn!)}` : o.status === "partial" ? "Ya llegó una parte" : "Prepara la recepción", href: `/purchase-orders/${o.id}`,
    });
  }
  if (waiting > 0) {
    out.push({
      key: "count-approve", level: "warn", area: "Inventario", finance: true, title: waiting === 1 ? "Un conteo físico espera tu aprobación" : `${waiting} conteos físicos esperan tu aprobación`,
      detail: "Revisa las diferencias y aprueba los ajustes", href: "/count",
    });
  }
  if (adj > 0) {
    out.push({
      key: "adj-approve", level: "warn", area: "Inventario", finance: true, title: adj === 1 ? "Un ajuste de bodega espera tu aprobación" : `${adj} ajustes de bodega esperan tu aprobación`,
      detail: "Superan el valor que bodega puede ajustar sola", href: "/adjustments",
    });
  }
  const lateCats = cycle.filter((r) => r.state === "late");
  if (lateCats.length) {
    out.push({
      key: "cycle", level: "info", area: "Inventario", title: lateCats.length === 1 ? `Toca contar ${lateCats[0].category}` : `Toca contar ${lateCats.length} categorías`,
      detail: lateCats.slice(0, 4).map((r) => r.category).join(", ") + (lateCats.length > 4 ? "…" : ""), href: "/count",
    });
  }
  if (rec && rec.pending > 0) {
    out.push({
      key: "bank", level: "info", area: "Bancos", finance: true, title: `${rec.pending} movimientos del banco sin conciliar`,
      detail: `${money(rec.pending_amount)} por identificar${rec.oldest ? ` · desde ${rec.oldest}` : ""}`, href: "/reconcile",
    });
  }
  return out.filter((a) => finance || !a.finance).sort((a, b) => RANK[a.level] - RANK[b.level]);
}

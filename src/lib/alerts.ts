// Everything that needs attention today, in one list. Used by the Alertas page, the dashboard and the daily email.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { orders } from "@/db/schema";
import { docAlerts } from "@/lib/imports";
import { payableAlerts } from "@/lib/import-finance";
import { inCurrency } from "@/lib/import-costing";
import { listStock, stockStatus } from "@/lib/inventory";
import { openReceivables, orderLabel, remisionLabel } from "@/lib/sales";
import { reconcileSummary } from "@/lib/reconcile";
import { countsWaiting, cycleSchedule } from "@/lib/counts";
import { pendingAdjustments } from "@/lib/control";
import { money, fmtQty } from "@/lib/format";
import { unitShort } from "@/lib/units";

export interface Alert {
  level: "bad" | "warn" | "info";
  area: "Importaciones" | "Proveedores" | "Cartera" | "Despachos" | "Inventario" | "Bancos";
  title: string;
  detail: string;
  href: string;
  /** Only for users who see money. */
  finance?: boolean;
}

const RANK = { bad: 0, warn: 1, info: 2 };

export async function alerts(finance: boolean): Promise<Alert[]> {
  const [docs, recv, stock, rec, late, waiting, pay, adj, cycle] = await Promise.all([
    docAlerts(), finance ? openReceivables() : Promise.resolve([]), listStock(),
    finance ? reconcileSummary() : Promise.resolve(null),
    db.execute<{ id: number; customer: string; days: number }>(sql`
      select o.id, c.name as customer, ((now() at time zone 'America/Bogota')::date - (o.created_at at time zone 'UTC' at time zone 'America/Bogota')::date)::int as days
      from ${orders} o join customers c on c.id = o.customer_id
      where o.status = 'confirmed' and o.created_at < now() - interval '2 days' order by o.id`),
    finance ? countsWaiting() : Promise.resolve(0),
    finance ? payableAlerts() : Promise.resolve([]),
    finance ? pendingAdjustments() : Promise.resolve(0),
    cycleSchedule(),
  ]);
  const out: Alert[] = [];
  for (const s of docs) {
    out.push({
      level: s.clock.state === "late" ? "bad" : "warn", area: "Importaciones",
      title: `Contenedor ${s.container}: ${s.clock.label.toLowerCase()}`,
      detail: `Faltan ${s.missing} de ${s.docs} documentos${s.supplier ? ` · ${s.supplier}` : ""}`, href: `/imports/${s.id}`,
    });
  }
  for (const p of pay) {
    const d = p.status.daysLate ?? 0;
    out.push({
      level: d > 0 ? "bad" : "warn", area: "Proveedores", finance: true,
      title: `${d > 0 ? "Pago vencido" : d === 0 ? "Pago vence hoy" : `Pago en ${-d} ${d === -1 ? "día" : "días"}`}: ${p.supplier ?? p.label} ${inCurrency(p.status.balance, p.currency)}`,
      detail: `${p.label} · ${p.container}${d > 0 ? ` · vencido hace ${d} ${d === 1 ? "día" : "días"}` : ""}`, href: `/imports/${p.shipmentId}?tab=costos`,
    });
  }
  for (const r of recv.filter((x) => x.days_overdue > 0)) {
    out.push({
      level: r.days_overdue > 30 ? "bad" : "warn", area: "Cartera", finance: true,
      title: `${r.customer} debe ${money(r.balance)}`, detail: `${remisionLabel(r.remision_number)} · vencida hace ${r.days_overdue} días`, href: `/customers/${r.customer_id}`,
    });
  }
  for (const o of late) {
    out.push({ level: "warn", area: "Despachos", title: `${orderLabel(o.id)} lleva ${o.days} días sin despachar`, detail: o.customer, href: `/orders/${o.id}` });
  }
  for (const p of stock.filter((x) => x.active && stockStatus(x) !== "ok")) {
    out.push({
      level: p.qty <= 0 ? "warn" : "info", area: "Inventario", title: p.qty <= 0 ? `${p.name} agotado` : `${p.name} bajo el mínimo`,
      detail: `Quedan ${fmtQty(p.qty)} ${unitShort(p.unit)} · mínimo ${fmtQty(p.reorderPoint)}`, href: `/products/${p.id}`,
    });
  }
  if (waiting > 0) {
    out.push({
      level: "warn", area: "Inventario", finance: true, title: waiting === 1 ? "Un conteo físico espera tu aprobación" : `${waiting} conteos físicos esperan tu aprobación`,
      detail: "Revisa las diferencias y aprueba los ajustes", href: "/count",
    });
  }
  if (adj > 0) {
    out.push({
      level: "warn", area: "Inventario", finance: true, title: adj === 1 ? "Un ajuste de bodega espera tu aprobación" : `${adj} ajustes de bodega esperan tu aprobación`,
      detail: "Superan el valor que bodega puede ajustar sola", href: "/adjustments",
    });
  }
  const lateCats = cycle.filter((r) => r.state === "late");
  if (lateCats.length) {
    out.push({
      level: "info", area: "Inventario", title: lateCats.length === 1 ? `Toca contar ${lateCats[0].category}` : `Toca contar ${lateCats.length} categorías`,
      detail: lateCats.slice(0, 4).map((r) => r.category).join(", ") + (lateCats.length > 4 ? "…" : ""), href: "/count",
    });
  }
  if (rec && rec.pending > 0) {
    out.push({
      level: "info", area: "Bancos", finance: true, title: `${rec.pending} movimientos del banco sin conciliar`,
      detail: `${money(rec.pending_amount)} por identificar${rec.oldest ? ` · desde ${rec.oldest}` : ""}`, href: "/reconcile",
    });
  }
  return out.filter((a) => finance || !a.finance).sort((a, b) => RANK[a.level] - RANK[b.level]);
}

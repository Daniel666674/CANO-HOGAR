// Sales reports: margin per product, sales per customer per month, monthly trend.
// Source: "sale" movements, each with the price and the cost at the moment it left. A dispatch that was later
// voided does not count, and a sale linked to a remisión is credited to that order's customer.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, products, stockMovements } from "@/db/schema";

const sales = sql`
  select m.product_id, (-m.qty_change)::float8 as q,
         coalesce(m.unit_price_cents, 0)::float8 as price, coalesce(m.unit_cost_cents, 0)::float8 as cost,
         (m.created_at at time zone 'UTC' at time zone 'America/Bogota') as ts, o.customer_id
  from ${stockMovements} m
  left join ${orders} o on m.reference like 'REM-%'
    and m.reference = 'REM-' || case when o.remision_number < 100000 then lpad(o.remision_number::text, 5, '0') else o.remision_number::text end
  where m.type = 'sale' and (o.id is null or o.status = 'dispatched')`;

const range = (from: string, to: string) => sql`s.ts >= ${from}::date and s.ts < (${to}::date + 1)`;

export interface ProductMargin { id: number; sku: string; name: string; category: string | null; unit: string; units: number; revenue: number; cost: number; margin: number; pct: number | null }

export async function productMargins(from: string, to: string): Promise<ProductMargin[]> {
  const rows = await db.execute<Omit<ProductMargin, "margin" | "pct">>(sql`
    with s as (${sales})
    select p.id, p.sku, p.name, p.category, p.unit,
           sum(s.q)::float8 as units, sum(s.q * s.price)::float8 as revenue, sum(s.q * s.cost)::float8 as cost
    from s join ${products} p on p.id = s.product_id
    where ${range(from, to)}
    group by p.id order by revenue desc`);
  return rows.map((r) => ({ ...r, margin: r.revenue - r.cost, pct: r.revenue > 0 ? (r.revenue - r.cost) / r.revenue : null }));
}

/** Last `months` calendar months, oldest first, as "YYYY-MM". */
export function lastMonths(months: number, end = new Date()) {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit" }).format(end).split("-").map(Number);
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (months - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}
export const monthLabel = (ym: string) => new Intl.DateTimeFormat("es-CO", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(ym + "-01T00:00:00Z"));

export interface CustomerMonths { id: number | null; name: string; city: string | null; months: Record<string, number>; total: number; margin: number; orders: number }

export async function customerMonthly(months: string[]): Promise<CustomerMonths[]> {
  const from = months[0] + "-01";
  const rows = await db.execute<{ customer_id: number | null; name: string | null; city: string | null; ym: string; revenue: number; cost: number }>(sql`
    with s as (${sales})
    select s.customer_id, c.name, c.city, to_char(s.ts, 'YYYY-MM') as ym,
           sum(s.q * s.price)::float8 as revenue, sum(s.q * s.cost)::float8 as cost
    from s left join ${customers} c on c.id = s.customer_id
    where s.ts >= ${from}::date
    group by s.customer_id, c.name, c.city, ym`);
  const counts = await db.execute<{ customer_id: number; n: number }>(sql`
    select customer_id, count(*)::int as n from ${orders}
    where status = 'dispatched' and (dispatched_at at time zone 'UTC' at time zone 'America/Bogota') >= ${from}::date
    group by customer_id`);
  const nOrders = new Map(counts.map((r) => [r.customer_id, r.n]));
  const by = new Map<string, CustomerMonths>();
  for (const r of rows) {
    if (!months.includes(r.ym)) continue;
    const k = String(r.customer_id ?? "none");
    const e = by.get(k) ?? { id: r.customer_id, name: r.name ?? "Ventas sin pedido (mostrador)", city: r.city, months: {}, total: 0, margin: 0, orders: r.customer_id ? nOrders.get(r.customer_id) ?? 0 : 0 };
    e.months[r.ym] = (e.months[r.ym] ?? 0) + r.revenue;
    e.total += r.revenue; e.margin += r.revenue - r.cost;
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => b.total - a.total);
}

export async function monthlyTrend(months: string[]) {
  const rows = await db.execute<{ ym: string; revenue: number; cost: number }>(sql`
    with s as (${sales})
    select to_char(s.ts, 'YYYY-MM') as ym, sum(s.q * s.price)::float8 as revenue, sum(s.q * s.cost)::float8 as cost
    from s where s.ts >= ${months[0] + "-01"}::date group by ym`);
  const m = new Map(rows.map((r) => [r.ym, r]));
  return months.map((ym) => ({ ym, revenue: m.get(ym)?.revenue ?? 0, margin: (m.get(ym)?.revenue ?? 0) - (m.get(ym)?.cost ?? 0) }));
}

// Numbers for the owner: the week (Monday's summary from Sofía) and the month (the monthly PDF report).
// Sales are dispatched orders by dispatch day (Bogotá time); margin comes from the sale movements, which keep
// the price and the cost at the moment each item left.
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { aging, openReceivables } from "@/lib/sales";
import { productMargins, lastMonths, monthlyTrend } from "@/lib/reports";
import { salesSummary } from "@/lib/inventory";
import { bestSellersAtRisk, quietCustomers } from "@/lib/home";
import { warehouseHealth } from "@/lib/control";
import { todayISO } from "@/lib/format";

const D = sql.raw(`(o.dispatched_at at time zone 'UTC' at time zone 'America/Bogota')::date`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(s + "T00:00:00Z");
export const addDays = (s: string, n: number) => iso(new Date(utc(s).getTime() + n * 864e5));

export interface Period {
  from: string; to: string;
  sales: number; orders: number; customers: number; collected: number;
  revenue: number; cogs: number; marginPct: number | null;
}

/** Sales, orders, customers, money collected and margin between two days (both included). Optionally one seller. */
export async function periodStats(from: string, to: string, sellerId?: number): Promise<Period> {
  const mine = sellerId ? sql`and coalesce(o.seller_id, o.created_by) = ${sellerId}` : sql``;
  const [[s], [p], m] = await Promise.all([
    db.execute<{ sales: number; orders: number; customers: number }>(sql`
      select coalesce(sum(o.total_cents), 0)::float8 as sales, count(*)::int as orders, count(distinct o.customer_id)::int as customers
      from orders o where o.status = 'dispatched' and ${D} between ${from}::date and ${to}::date ${mine}`),
    sellerId
      ? db.execute<{ total: number }>(sql`
          select coalesce(sum(a.amount_cents), 0)::float8 as total from payment_allocations a
          join payments p on p.id = a.payment_id join orders o on o.id = a.order_id
          where p.voided_at is null and p.received_on between ${from}::date and ${to}::date ${mine}`)
      : db.execute<{ total: number }>(sql`
          select coalesce(sum(amount_cents), 0)::float8 as total from payments where voided_at is null and received_on between ${from}::date and ${to}::date`),
    sellerId ? Promise.resolve(null) : salesSummary(from, to),
  ]);
  return {
    from, to, sales: s.sales, orders: s.orders, customers: s.customers, collected: p.total,
    revenue: m?.revenue ?? 0, cogs: m?.cogs ?? 0, marginPct: m && m.revenue > 0 ? ((m.revenue - m.cogs) / m.revenue) * 100 : null,
  };
}

/** % change, or null when there is nothing to compare with. */
export const pct = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);

/** Best customers and products in a period. */
export async function topIn(from: string, to: string, limit = 5, sellerId?: number) {
  const mine = sellerId ? sql`and coalesce(o.seller_id, o.created_by) = ${sellerId}` : sql``;
  const [customers, products] = await Promise.all([
    db.execute<{ name: string; total: number; orders: number }>(sql`
      select c.name, sum(o.total_cents)::float8 as total, count(*)::int as orders
      from orders o join customers c on c.id = o.customer_id
      where o.status = 'dispatched' and ${D} between ${from}::date and ${to}::date ${mine}
      group by c.id order by total desc limit ${limit}`),
    db.execute<{ name: string; unit: string; qty: number; total: number }>(sql`
      select p.name, p.unit, sum(l.qty)::float8 as qty, sum(l.qty * l.unit_price_cents)::float8 as total
      from order_lines l join orders o on o.id = l.order_id join products p on p.id = l.product_id
      where o.status = 'dispatched' and ${D} between ${from}::date and ${to}::date ${mine}
      group by p.id order by total desc limit ${limit}`),
  ]);
  return { customers: [...customers], products: [...products] };
}

/** Last week (Monday to Saturday… to Sunday) and the week before, as of `today`. */
export function lastWeeks(today = todayISO()) {
  const dow = (utc(today).getUTCDay() + 6) % 7; // Monday = 0
  const thisMonday = addDays(today, -dow);
  return { from: addDays(thisMonday, -7), to: addDays(thisMonday, -1), prevFrom: addDays(thisMonday, -14), prevTo: addDays(thisMonday, -8) };
}

/* ───────────── The month ───────────── */

const lastDay = (ym: string) => iso(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)));
const shiftMonth = (ym: string, n: number) => iso(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1))).slice(0, 7);
/** The month before today's ("2026-11" on any day of December). */
export const previousMonth = (today = todayISO()) => shiftMonth(today.slice(0, 7), -1);
export const monthName = (ym: string) => new Intl.DateTimeFormat("es-CO", { month: "long", year: "numeric", timeZone: "UTC" }).format(utc(ym + "-01"));

export async function monthReport(ym: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) throw new Error("Mes inválido (AAAA-MM)");
  const from = ym + "-01", to = lastDay(ym);
  const prevYm = shiftMonth(ym, -1), lyYm = shiftMonth(ym, -12);
  const months = lastMonths(12, utc(to));
  const [cur, prev, ly, top, margins, trend, sellers, open, health, risk, quiet] = await Promise.all([
    periodStats(from, to),
    periodStats(prevYm + "-01", lastDay(prevYm)),
    periodStats(lyYm + "-01", lastDay(lyYm)),
    topIn(from, to, 10),
    productMargins(from, to),
    monthlyTrend(months),
    db.execute<{ name: string; total: number; orders: number; customers: number }>(sql`
      select coalesce(u.name, 'Sin vendedor') as name, sum(o.total_cents)::float8 as total, count(*)::int as orders, count(distinct o.customer_id)::int as customers
      from orders o left join users u on u.id = coalesce(o.seller_id, o.created_by)
      where o.status = 'dispatched' and ${D} between ${from}::date and ${to}::date
      group by 1 order by total desc`),
    openReceivables(),
    warehouseHealth(),
    bestSellersAtRisk(6),
    quietCustomers(undefined, 6),
  ]);
  const buckets = aging(open);
  return {
    ym, name: monthName(ym), from, to, cur, prev, ly, prevName: monthName(prevYm), lyName: monthName(lyYm),
    top, margins: margins.slice(0, 10), worstMargins: margins.filter((m) => m.revenue > 0 && m.pct != null).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)).slice(0, 5),
    trend, sellers: [...sellers],
    receivables: { total: open.reduce((s, r) => s + r.balance, 0), overdue: open.filter((r) => r.days_overdue > 0).reduce((s, r) => s + r.balance, 0), buckets },
    health, risk, quiet,
    /** True when the month is not over yet (a report asked for mid-month). */
    partial: to >= todayISO(),
  };
}
export type MonthReport = Awaited<ReturnType<typeof monthReport>>;

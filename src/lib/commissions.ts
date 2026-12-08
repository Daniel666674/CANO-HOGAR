// Salesperson commissions, month by month. Each order is credited to its salesperson (orders.seller_id:
// the customer's salesperson, or whoever took the order). The base is either what was collected in the
// month (payments applied to their orders) or what was dispatched, as set in Configuración.
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getAllSettings } from "@/lib/settings";

const TZ_DAY = (col: string) => sql.raw(`(${col} at time zone 'UTC' at time zone 'America/Bogota')::date`);

export const monthRange = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  const from = `${y}-${String(mo).padStart(2, "0")}-01`;
  const to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from, to };
};
export const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
export const monthName = (m: string) => new Intl.DateTimeFormat("es-CO", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(m + "-01T00:00:00Z"));
export const validMonth = (m?: string) => (m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : null);

export interface CommissionRow { sellerId: number; name: string; pct: number; own: boolean; sold: number; orders: number; collected: number; base: number; commission: number; customers: number }

/** One row per salesperson (active salespeople always appear, even with zero). */
export async function commissionReport(month: string, onlySellerId?: number) {
  const s = await getAllSettings();
  const { from, to } = monthRange(month);
  const rows = await db.execute<{ seller_id: number; name: string; pct: string | null; sold: number; orders: number; collected: number; customers: number }>(sql`
    with sold as (
      select seller_id, sum(total_cents)::float8 as sold, count(*)::int as orders, count(distinct customer_id)::int as customers from orders
      where status = 'dispatched' and seller_id is not null and ${TZ_DAY("dispatched_at")} between ${from}::date and ${to}::date group by 1
    ), paid as (
      select o.seller_id, sum(a.amount_cents)::float8 as collected from payment_allocations a
      join payments p on p.id = a.payment_id join orders o on o.id = a.order_id
      where p.voided_at is null and o.seller_id is not null and p.received_on between ${from}::date and ${to}::date group by 1
    )
    select u.id as seller_id, u.name, u.commission_pct::text as pct, coalesce(sold.sold, 0)::float8 as sold, coalesce(sold.orders, 0)::int as orders,
      coalesce(paid.collected, 0)::float8 as collected, coalesce(sold.customers, 0)::int as customers
    from users u left join sold on sold.seller_id = u.id left join paid on paid.seller_id = u.id
    where (u.role = 'vendedor' and u.active) or sold.seller_id is not null or paid.seller_id is not null
    order by coalesce(paid.collected, 0) + coalesce(sold.sold, 0) desc, u.name`);
  const out: CommissionRow[] = rows
    .filter((r) => !onlySellerId || r.seller_id === onlySellerId)
    .map((r) => {
      const pct = r.pct != null ? Number(r.pct) : s.commission_pct;
      const base = s.commission_on_paid ? r.collected : r.sold;
      return { sellerId: r.seller_id, name: r.name, pct, own: r.pct != null, sold: r.sold, orders: r.orders, collected: r.collected, base, commission: Math.round(base * pct / 100), customers: r.customers };
    });
  return { rows: out, onPaid: s.commission_on_paid, defaultPct: s.commission_pct, from, to };
}

/** What makes up one salesperson's base: each payment applied (or each dispatch), with the customer. */
export async function commissionDetail(month: string, sellerId: number, onPaid: boolean) {
  const { from, to } = monthRange(month);
  if (onPaid) {
    return db.execute<{ day: string; customer: string; customer_id: number; order_id: number; remision_number: number | null; amount: number; ref: string | null }>(sql`
      select p.received_on::text as day, c.name as customer, c.id as customer_id, o.id as order_id, o.remision_number, a.amount_cents::float8 as amount, p.reference as ref
      from payment_allocations a join payments p on p.id = a.payment_id join orders o on o.id = a.order_id join customers c on c.id = o.customer_id
      where p.voided_at is null and o.seller_id = ${sellerId} and p.received_on between ${from}::date and ${to}::date order by p.received_on, a.id`);
  }
  return db.execute<{ day: string; customer: string; customer_id: number; order_id: number; remision_number: number | null; amount: number; ref: string | null }>(sql`
    select ${TZ_DAY("o.dispatched_at")}::text as day, c.name as customer, c.id as customer_id, o.id as order_id, o.remision_number, o.total_cents::float8 as amount, o.customer_ref as ref
    from orders o join customers c on c.id = o.customer_id
    where o.status = 'dispatched' and o.seller_id = ${sellerId} and ${TZ_DAY("o.dispatched_at")} between ${from}::date and ${to}::date order by o.dispatched_at`);
}

/** null = use the company default. */
export async function setCommissionPct(userId: number, pct: number | null) {
  if (pct != null && !(pct >= 0 && pct <= 50)) throw new Error("La comisión debe estar entre 0 y 50 %.");
  await db.update(users).set({ commissionPct: pct }).where(eq(users.id, userId));
}

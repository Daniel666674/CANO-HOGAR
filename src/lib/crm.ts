// Salesperson follow-up: who to call today, which customers stopped buying, and the history of every contact.
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { customerActivities, customers, users } from "@/db/schema";
import { InventoryError } from "@/lib/errors";
import { todayISO } from "@/lib/format";
import { getAllSettings } from "@/lib/settings";

export const ACTIVITY_KINDS = { llamada: "📞 Llamada", visita: "🤝 Visita", whatsapp: "💬 WhatsApp", correo: "✉️ Correo", nota: "📝 Nota" } as const;
export type ActivityKind = keyof typeof ACTIVITY_KINDS;

export async function logActivity(input: { customerId: number; userId: number; kind: string; note: string; nextStep?: string | null; dueOn?: string | null; closeOpen?: boolean }) {
  const note = input.note.trim();
  if (!note) throw new InventoryError("Escribe qué pasó (una línea basta).");
  const kind = input.kind in ACTIVITY_KINDS ? input.kind : "nota";
  const due = input.dueOn && /^\d{4}-\d{2}-\d{2}$/.test(input.dueOn) ? input.dueOn : null;
  const next = input.nextStep?.trim() || null;
  if (next && !due) throw new InventoryError("Elige la fecha del próximo paso.");
  return db.transaction(async (tx) => {
    const [c] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, input.customerId));
    if (!c) throw new InventoryError("Cliente no encontrado.");
    // Talking to the customer usually settles what was pending with them.
    if (input.closeOpen) await tx.update(customerActivities).set({ doneAt: new Date() })
      .where(and(eq(customerActivities.customerId, c.id), isNull(customerActivities.doneAt), sql`${customerActivities.dueOn} is not null`));
    const [a] = await tx.insert(customerActivities).values({
      customerId: c.id, userId: input.userId, kind, note: note.slice(0, 1000), nextStep: next?.slice(0, 200) ?? (due ? "Hacer seguimiento" : null), dueOn: due,
    }).returning({ id: customerActivities.id });
    return a.id;
  });
}

export async function completeFollowUp(id: number) {
  await db.update(customerActivities).set({ doneAt: new Date() }).where(and(eq(customerActivities.id, id), isNull(customerActivities.doneAt)));
}

export async function activitiesFor(customerId: number, limit = 30) {
  return db.select({ id: customerActivities.id, kind: customerActivities.kind, note: customerActivities.note, nextStep: customerActivities.nextStep, dueOn: customerActivities.dueOn,
    doneAt: customerActivities.doneAt, createdAt: customerActivities.createdAt, user: users.name })
    .from(customerActivities).leftJoin(users, eq(users.id, customerActivities.userId))
    .where(eq(customerActivities.customerId, customerId)).orderBy(desc(customerActivities.createdAt)).limit(limit);
}

/** Pending next steps due up to `until` (today by default): overdue ones first. For one salesperson or all. */
export async function followUps(userId?: number, until = todayISO()) {
  return db.select({ id: customerActivities.id, customerId: customers.id, customer: customers.name, city: customers.city, phone: customers.phone, contact: customers.contact,
    nextStep: customerActivities.nextStep, dueOn: customerActivities.dueOn, note: customerActivities.note, user: users.name })
    .from(customerActivities).innerJoin(customers, eq(customers.id, customerActivities.customerId)).leftJoin(users, eq(users.id, customerActivities.userId))
    .where(and(isNull(customerActivities.doneAt), sql`${customerActivities.dueOn} <= ${until}::date`, userId ? eq(customerActivities.userId, userId) : undefined))
    .orderBy(asc(customerActivities.dueOn)).limit(200);
}
export const followUpsDue = async (userId?: number) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(customerActivities)
    .where(and(isNull(customerActivities.doneAt), sql`${customerActivities.dueOn} <= ${todayISO()}::date`, userId ? eq(customerActivities.userId, userId) : undefined)))[0]?.n ?? 0;

export interface PortfolioRow {
  id: number; name: string; city: string | null; phone: string | null; contact: string | null; sellerId: number | null; seller: string | null;
  lastOrder: string | null; daysSince: number | null; orders: number; avgGap: number | null; sales90: number; sales365: number; overdue: number;
  openQuotes: number; nextDue: string | null; lastContact: string | null; dormant: boolean; threshold: number;
}

/**
 * Every active customer with how they buy: last purchase, usual days between purchases, sales,
 * overdue balance, open quotes and the next follow-up. "Dormido" = it has been much longer than usual.
 */
export async function portfolio(sellerId?: number): Promise<PortfolioRow[]> {
  const s = await getAllSettings();
  const rows = await db.execute<{
    id: number; name: string; city: string | null; phone: string | null; contact: string | null; seller_id: number | null; seller: string | null;
    last_order: string | null; days_since: number | null; orders: number; avg_gap: number | null; sales90: number; sales365: number; overdue: number;
    open_quotes: number; next_due: string | null; last_contact: string | null;
  }>(sql`
    with d as (
      select customer_id, (dispatched_at at time zone 'UTC' at time zone 'America/Bogota')::date as day, total_cents from orders
      where status = 'dispatched' and dispatched_at >= now() - interval '365 days'
    ), agg as (
      select customer_id, max(day) as last_day, count(distinct day)::int as orders,
        case when count(distinct day) > 1 then (max(day) - min(day))::float8 / (count(distinct day) - 1) end as avg_gap,
        coalesce(sum(total_cents) filter (where day >= (now() at time zone 'America/Bogota')::date - 90), 0)::float8 as sales90,
        sum(total_cents)::float8 as sales365
      from d group by 1
    ), due as (
      select o.customer_id, sum(o.total_cents - coalesce((select sum(a.amount_cents) from payment_allocations a join payments p on p.id = a.payment_id where a.order_id = o.id and p.voided_at is null), 0))::float8 as overdue
      from orders o where o.status = 'dispatched' and o.due_date < (now() at time zone 'America/Bogota')::date group by 1
    )
    select c.id, c.name, c.city, c.phone, c.contact, c.seller_id, u.name as seller,
      agg.last_day::text as last_order, ((now() at time zone 'America/Bogota')::date - agg.last_day)::int as days_since,
      coalesce(agg.orders, 0)::int as orders, agg.avg_gap, coalesce(agg.sales90, 0)::float8 as sales90, coalesce(agg.sales365, 0)::float8 as sales365,
      greatest(coalesce(due.overdue, 0), 0)::float8 as overdue,
      (select count(*)::int from quotes q where q.customer_id = c.id and (q.status = 'aceptada' or (q.status = 'abierta' and q.valid_until >= (now() at time zone 'America/Bogota')::date))) as open_quotes,
      (select min(due_on)::text from customer_activities ca where ca.customer_id = c.id and ca.done_at is null and ca.due_on is not null) as next_due,
      (select max(created_at)::text from customer_activities ca where ca.customer_id = c.id) as last_contact
    from customers c left join users u on u.id = c.seller_id left join agg on agg.customer_id = c.id left join due on due.customer_id = c.id
    where c.active ${sellerId ? sql`and c.seller_id = ${sellerId}` : sql``}
    order by coalesce(agg.sales365, 0) desc, c.name`);
  return rows.map((r) => {
    const threshold = r.avg_gap ? Math.max(14, Math.min(s.crm_dormant_days, Math.round(2 * r.avg_gap))) : s.crm_dormant_days;
    return {
      id: r.id, name: r.name, city: r.city, phone: r.phone, contact: r.contact, sellerId: r.seller_id, seller: r.seller,
      lastOrder: r.last_order, daysSince: r.days_since, orders: r.orders, avgGap: r.avg_gap == null ? null : Math.round(r.avg_gap),
      sales90: r.sales90, sales365: r.sales365, overdue: r.overdue, openQuotes: r.open_quotes, nextDue: r.next_due,
      lastContact: r.last_contact, threshold, dormant: r.days_since != null && r.days_since >= threshold,
    };
  });
}

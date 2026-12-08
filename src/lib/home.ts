// Numbers for the home page: today's to-do list, the month against last month and the goal, cash for the next 30 days,
// customers to call and customers gone quiet, best sellers about to run out.
import { eq, like, sql } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, users } from "@/db/schema";
import { alerts, type Alert, type AlertKey } from "@/lib/alerts";
import { InventoryError, salesSummary, topSold } from "@/lib/inventory";
import { payables } from "@/lib/import-finance";
import { replenishment } from "@/lib/replenish";
import { getClose } from "@/lib/warehouse";
import { todayISO } from "@/lib/format";

const TODAY = sql`(now() at time zone 'America/Bogota')::date`;
const local = (col: string) => sql.raw(`(${col} at time zone 'UTC' at time zone 'America/Bogota')::date`);
const r2 = (n: number) => Math.round(n * 100) / 100;

/* ───────────── Dates ───────────── */

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(s + "T00:00:00Z");
export const addDays = (s: string, n: number) => iso(new Date(utc(s).getTime() + n * 864e5));
const daysInMonth = (s: string) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7), 0)).getUTCDate();

/** This month up to today, and the same stretch of last month (1–5 Dec against 1–5 Nov; 31 Mar against 28/29 Feb). */
export function monthWindows(today = todayISO()) {
  const day = +today.slice(8, 10);
  const start = today.slice(0, 8) + "01";
  const prevMonth = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1));
  const prevStart = iso(prevMonth);
  const prevEnd = prevStart.slice(0, 8) + String(Math.min(day, daysInMonth(prevStart))).padStart(2, "0");
  return { today, day, start, prevStart, prevEnd, days: daysInMonth(today), left: daysInMonth(today) - day + 1 };
}

/* ───────────── Goals ───────────── */

const GOAL_COMPANY = "goal:company";
const goalKey = (userId: number) => `goal:user:${userId}`;

/** Monthly sales goals in cents: one for the company, optionally one per salesperson. They repeat every month until changed. */
export async function getGoals() {
  const rows = await db.select().from(appSettings).where(like(appSettings.key, "goal:%"));
  let company: number | null = null;
  const byUser = new Map<number, number>();
  for (const r of rows) {
    const v = Number(r.value);
    if (!Number.isFinite(v) || v <= 0) continue;
    if (r.key === GOAL_COMPANY) company = v;
    else if (r.key.startsWith("goal:user:")) byUser.set(Number(r.key.slice(10)), v);
  }
  return { company, byUser };
}

/** Sets (or clears, with null/0) a goal. `cents` is the monthly amount. */
export async function setGoal(target: "company" | number, cents: number | null, userId: number) {
  const key = target === "company" ? GOAL_COMPANY : goalKey(target);
  if (cents == null || cents === 0) { await db.delete(appSettings).where(eq(appSettings.key, key)); return; }
  if (!Number.isFinite(cents) || cents < 0 || cents > 1e15) throw new InventoryError("Escribe una meta válida en pesos.");
  await db.insert(appSettings).values({ key, value: String(Math.round(cents)), updatedBy: userId })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: String(Math.round(cents)), updatedBy: userId, updatedAt: new Date() } });
}

export async function sellers() {
  return db.select({ id: users.id, name: users.name }).from(users).where(sql`${users.role} = 'vendedor' and ${users.active}`).orderBy(users.name);
}

/* ───────────── The month ───────────── */

export interface Pace {
  cur: number; prev: number; curOrders: number; prevOrders: number; customers: number;
  collected: number; prevCollected: number;
  marginPct: number | null; prevMarginPct: number | null;
  goal: number | null; goalPct: number | null; perDay: number | null; projection: number;
  weeks: { week: string; total: number }[];
  w: ReturnType<typeof monthWindows>;
}

/** Dispatched sales this month against the same days of last month, the goal, and the last 12 weeks. With a seller, only their orders. */
export async function monthPace(goal: number | null, sellerId?: number): Promise<Pace> {
  const w = monthWindows();
  const mine = sellerId ? sql`and o.created_by = ${sellerId}` : sql``;
  const d = local("o.dispatched_at");
  const [[s], weeks, [pay], cur, prev] = await Promise.all([
    db.execute<{ cur: number; prev: number; cur_orders: number; prev_orders: number; customers: number }>(sql`
      select coalesce(sum(o.total_cents) filter (where ${d} between ${w.start}::date and ${w.today}::date), 0)::float8 as cur,
        coalesce(sum(o.total_cents) filter (where ${d} between ${w.prevStart}::date and ${w.prevEnd}::date), 0)::float8 as prev,
        count(*) filter (where ${d} between ${w.start}::date and ${w.today}::date)::int as cur_orders,
        count(*) filter (where ${d} between ${w.prevStart}::date and ${w.prevEnd}::date)::int as prev_orders,
        count(distinct o.customer_id) filter (where ${d} between ${w.start}::date and ${w.today}::date)::int as customers
      from orders o where o.status = 'dispatched' and o.dispatched_at >= ${w.prevStart}::date - 1 ${mine}`),
    db.execute<{ week: string; total: number }>(sql`
      select to_char(g.w, 'YYYY-MM-DD') as week, coalesce(sum(o.total_cents), 0)::float8 as total
      from generate_series(date_trunc('week', ${TODAY}) - interval '11 weeks', date_trunc('week', ${TODAY}), interval '1 week') g(w)
      left join orders o on o.status = 'dispatched' and date_trunc('week', ${d}) = g.w ${mine}
      group by g.w order by g.w`),
    sellerId ? Promise.resolve([{ cur: 0, prev: 0 }]) : db.execute<{ cur: number; prev: number }>(sql`
      select coalesce(sum(amount_cents) filter (where received_on between ${w.start}::date and ${w.today}::date), 0)::float8 as cur,
        coalesce(sum(amount_cents) filter (where received_on between ${w.prevStart}::date and ${w.prevEnd}::date), 0)::float8 as prev
      from payments where voided_at is null and received_on >= ${w.prevStart}::date`),
    sellerId ? Promise.resolve(null) : salesSummary(w.start, w.today),
    sellerId ? Promise.resolve(null) : salesSummary(w.prevStart, w.prevEnd),
  ]);
  const margin = (x: { revenue: number; cogs: number } | null) => (x && x.revenue > 0 ? r2(((x.revenue - x.cogs) / x.revenue) * 100) : null);
  return {
    cur: s.cur, prev: s.prev, curOrders: s.cur_orders, prevOrders: s.prev_orders, customers: s.customers,
    collected: pay.cur, prevCollected: pay.prev, marginPct: s.cur > 0 ? margin(cur) : null, prevMarginPct: s.prev > 0 ? margin(prev) : null,
    goal, goalPct: goal ? r2((s.cur / goal) * 100) : null,
    perDay: goal ? Math.max(0, goal - s.cur) / w.left : null,
    projection: Math.round((s.cur / w.day) * w.days),
    weeks: [...weeks], w,
  };
}

/** % change, or null when there is nothing to compare with. */
export const change = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : cur === 0 ? 0 : null);

/* ───────────── Cash for the next 30 days ───────────── */

export interface CashWeek { label: string; from: string; to: string; inflow: number; outflow: number }

/** What should come in (receivables by due date) and go out (import payables by due date, purchase orders on delivery). */
export async function cashFlow() {
  const today = todayISO();
  const weeks: CashWeek[] = [[0, 6], [7, 13], [14, 20], [21, 29]].map(([a, b], i) => ({
    label: i === 0 ? "Esta semana" : `Semana ${i + 1}`, from: addDays(today, a), to: addDays(today, b), inflow: 0, outflow: 0,
  }));
  const end = weeks[3].to;
  const slot = (day: string) => weeks.find((w) => day >= w.from && day <= w.to);
  const [recv, pay, pos] = await Promise.all([
    db.execute<{ due: string; balance: number }>(sql`
      select to_char(o.due_date, 'YYYY-MM-DD') as due,
        (o.total_cents - coalesce((select sum(a.amount_cents) from payment_allocations a where a.order_id = o.id), 0))::float8 as balance
      from orders o where o.status = 'dispatched'`),
    payables(),
    db.execute<{ id: number; expected: string; value: number }>(sql`
      select po.id, to_char(po.expected_on, 'YYYY-MM-DD') as expected,
        sum((l.qty_ordered - l.qty_received) * coalesce(l.unit_cost_cents, p.cost_cents))::float8 as value
      from purchase_orders po join purchase_order_lines l on l.po_id = po.id join products p on p.id = l.product_id
      where po.status in ('open', 'partial') and l.qty_ordered > l.qty_received
      group by po.id`),
  ]);
  let overdueIn = 0, overdueOut = 0, laterIn = 0, undatedOut = 0, missingFx = 0, poValue = 0;
  for (const r of recv) {
    if (r.balance <= 0) continue;
    if (r.due < today) overdueIn += r.balance;
    else if (r.due > end) laterIn += r.balance;
    else slot(r.due)!.inflow += r.balance;
  }
  for (const p of pay.rows) {
    if (p.status.copPending == null) { missingFx++; continue; }
    if (!p.dueOn) undatedOut += p.status.copPending;
    else if (p.dueOn < today) overdueOut += p.status.copPending;
    else if (p.dueOn <= end) slot(p.dueOn)!.outflow += p.status.copPending;
  }
  for (const o of pos) {
    // A purchase order is paid when it arrives: a late one lands in this week.
    const day = !o.expected || o.expected < today ? today : o.expected;
    if (day <= end) { slot(day)!.outflow += o.value; poValue += o.value; }
  }
  const inflow = weeks.reduce((s, w) => s + w.inflow, 0), outflow = weeks.reduce((s, w) => s + w.outflow, 0);
  return { weeks, inflow, outflow, overdueIn, overdueOut, laterIn, undatedOut, missingFx, poValue };
}

/* ───────────── Customers ───────────── */

export type CallRow = { id: number; name: string; contact: string | null; phone: string | null; docs: number; total: number; days: number };

/** Customers with overdue remisiones, biggest debt first. With a seller, only remisiones of their orders. */
export async function customersToCall(sellerId?: number, limit = 8) {
  return [...await db.execute<CallRow>(sql`
    select c.id, c.name, c.contact, c.phone, count(*)::int as docs, sum(x.bal)::float8 as total, max(x.days)::int as days
    from (
      select o.customer_id, (o.total_cents - coalesce((select sum(a.amount_cents) from payment_allocations a where a.order_id = o.id), 0)) as bal,
        (${TODAY} - o.due_date)::int as days
      from orders o where o.status = 'dispatched' and o.due_date < ${TODAY} ${sellerId ? sql`and o.created_by = ${sellerId}` : sql``}
    ) x join customers c on c.id = x.customer_id
    where x.bal > 0 group by c.id order by total desc limit ${limit}`)];
}

export type QuietRow = { id: number; name: string; contact: string | null; phone: string | null; buys: number; last: string; gap: number; since: number; avg: number };

/**
 * Customers gone quiet: they bought on at least 3 different days, and now it has been more than twice their usual time
 * between purchases (and at least 14 days) without buying or having an order waiting. Best customers first.
 * With a seller, only customers whose last order was theirs.
 */
export async function quietCustomers(sellerId?: number, limit = 8) {
  const d = local("o.dispatched_at");
  return [...await db.execute<QuietRow>(sql`
    with o as (select o.customer_id, ${d} as d, o.total_cents, o.created_by, o.dispatched_at from orders o where o.status = 'dispatched'),
    c as (
      select customer_id, count(distinct d)::int as buys, max(d) as last, avg(total_cents)::float8 as avg,
        (max(d) - min(d))::float8 / nullif(count(distinct d) - 1, 0) as gap,
        (array_agg(created_by order by dispatched_at desc))[1] as seller
      from o group by customer_id
    )
    select cu.id, cu.name, cu.contact, cu.phone, c.buys, to_char(c.last, 'YYYY-MM-DD') as last, round(c.gap)::int as gap,
      (${TODAY} - c.last)::int as since, c.avg
    from c join customers cu on cu.id = c.customer_id
    where cu.active and c.buys >= 3 and (${TODAY} - c.last) > greatest(2 * c.gap, 14) and (${TODAY} - c.last) <= 365
      and not exists (select 1 from orders p where p.customer_id = cu.id and p.status = 'confirmed')
      ${sellerId ? sql`and c.seller = ${sellerId}` : sql``}
    order by c.avg desc limit ${limit}`)];
}

export async function topCustomers(from: string, to: string, limit = 5) {
  const d = local("o.dispatched_at");
  return [...await db.execute<{ id: number; name: string; orders: number; total: number }>(sql`
    select c.id, c.name, count(*)::int as orders, sum(o.total_cents)::float8 as total
    from orders o join customers c on c.id = o.customer_id
    where o.status = 'dispatched' and ${d} between ${from}::date and ${to}::date
    group by c.id order by total desc limit ${limit}`)];
}

export { topSold };

/* ───────────── Best sellers at risk ───────────── */

/**
 * Products that sell and will run out before a new order can arrive (or already ran out), with the sales at risk:
 * daily sales × list price × the days it would be missing while a new order arrives.
 */
export async function bestSellersAtRisk(limit = 6) {
  const rows = (await replenishment()).filter((p) => p.active && p.daily > 0 && (p.state === "urgent" || p.available <= 0));
  return rows.map((p) => {
    // What is on hand plus what is already on the way, at today's pace; whatever the supplier's lead time leaves uncovered is lost.
    const covered = (Math.max(0, p.available) + p.transit) / p.daily;
    const missing = Math.max(p.available <= 0 && !p.transit ? 1 : 0, Math.ceil(p.leadDays - covered));
    return { ...p, perDay: p.daily * p.priceCents, atRisk: Math.round(p.daily * p.priceCents * missing), missing };
  }).filter((p) => p.missing > 0).sort((a, b) => b.atRisk - a.atRisk).slice(0, limit);
}

/** A salesperson's most sold products in 90 days, with what is available now. */
export async function sellerProducts(sellerId: number, limit = 8) {
  const [top, stock] = await Promise.all([
    db.execute<{ id: number; name: string; sku: string; unit: string; qty: number }>(sql`
      select p.id, p.name, p.sku, p.unit, sum(l.qty)::float8 as qty
      from order_lines l join orders o on o.id = l.order_id join products p on p.id = l.product_id
      where o.created_by = ${sellerId} and o.status <> 'cancelled' and o.created_at >= now() - interval '90 days'
      group by p.id order by qty desc limit ${limit}`),
    replenishment(),
  ]);
  const byId = new Map(stock.map((s) => [s.id, s]));
  return [...top].map((t) => ({ ...t, available: byId.get(t.id)?.available ?? 0, daysLeft: byId.get(t.id)?.daysLeft ?? null, transit: byId.get(t.id)?.transit ?? 0 }));
}

/* ───────────── Today ───────────── */

export interface Task { key: AlertKey | "orders" | "close-today"; level: Alert["level"]; title: string; detail: string; href: string; action: string; n: number }

const GROUP: Partial<Record<AlertKey, { title: (n: number) => string; href: string }>> = {
  returns: { title: (n) => `${n} devoluciones en revisión`, href: "/returns" },
  docs: { title: (n) => `${n} contenedores con documentos por vencer`, href: "/imports" },
  payables: { title: (n) => `${n} pagos a proveedores vencidos o por vencer`, href: "/payables" },
  cartera: { title: (n) => `${n} remisiones vencidas por cobrar`, href: "/receivables" },
  reorder: { title: (n) => `${n} productos por pedir`, href: "/reorder" },
  "below-cost": { title: (n) => `${n} ventas bajo costo esta semana`, href: "/alerts" },
  arriving: { title: (n) => `${n} contenedores llegan esta semana`, href: "/imports" },
  po: { title: (n) => `${n} órdenes de compra por recibir`, href: "/purchase-orders" },
};
const ACTION: Record<Task["key"], string> = {
  orders: "Alistar", returns: "Revisar", close: "Cerrar", "close-today": "Cerrar el día", docs: "Ver documentos", payables: "Ver pagos",
  cartera: "Cobrar", "late-orders": "Ver", reorder: "Pedir", "below-cost": "Revisar", dead: "Ver productos", arriving: "Ver",
  po: "Recibir", "count-approve": "Aprobar", "adj-approve": "Aprobar", cycle: "Contar", bank: "Conciliar", store: "Aprobar", quotes: "Convertir",
};
// Order inside the same level: what blocks the warehouse first, then money, then the rest.
const ORDER: Task["key"][] = ["store", "quotes", "orders", "adj-approve", "count-approve", "returns", "po", "arriving", "docs", "payables", "cartera",
  "reorder", "below-cost", "close", "cycle", "bank", "dead", "close-today", "late-orders"];
const RANK = { bad: 0, warn: 1, info: 2 };

/** Today's to-do list: the alerts grouped by kind, plus the orders waiting to leave and today's close. */
export async function todayTasks(opts: { finance: boolean; warehouse: boolean; locationId: number | null }) {
  const today = todayISO();
  const [list, [pend], closed, [moved]] = await Promise.all([
    alerts(opts.finance),
    db.execute<{ n: number; late: number; oldest: number | null }>(sql`
      select count(*)::int as n, count(*) filter (where created_at < now() - interval '2 days')::int as late,
        max((${TODAY} - ${local("created_at")}))::int as oldest
      from orders where status = 'confirmed' ${opts.locationId ? sql`and location_id = ${opts.locationId}` : sql``}`),
    opts.warehouse ? getClose(today, opts.locationId) : Promise.resolve(true),
    db.execute<{ n: number }>(sql`select count(*)::int as n from stock_movements where ${local("created_at")} = ${TODAY}`),
  ]);
  const tasks: Task[] = [];
  if (pend.n > 0) {
    tasks.push({
      key: "orders", level: pend.late ? "warn" : "info", n: pend.n, href: "/picking", action: ACTION.orders,
      title: pend.n === 1 ? "Un pedido por despachar" : `${pend.n} pedidos por despachar`,
      detail: pend.late ? `${pend.late} llevan más de 2 días esperando (el más viejo, ${pend.oldest} días)` : "Genera la lista de alistamiento y despacha",
    });
  }
  const groups = new Map<AlertKey, Alert[]>();
  for (const a of list) { if (a.key === "late-orders") continue; groups.set(a.key, [...(groups.get(a.key) ?? []), a]); }
  for (const [key, items] of groups) {
    const level = items.reduce<Alert["level"]>((l, a) => (RANK[a.level] < RANK[l] ? a.level : l), "info");
    // Reorder: only the urgent ones are a task for today; the rest live in Por reponer.
    const shown = key === "reorder" ? items.filter((a) => a.level !== "info") : items;
    if (shown.length === 0) continue;
    const g = GROUP[key];
    const one = shown.length === 1 || !g;
    tasks.push({
      key, level, n: shown.length, action: ACTION[key],
      title: one ? shown[0].title : g!.title(shown.length),
      detail: one ? shown[0].detail : shown.slice(0, 2).map((a) => a.title).join(" · ") + (shown.length > 2 ? ` y ${shown.length - 2} más` : ""),
      href: one ? shown[0].href : g!.href,
    });
  }
  if (opts.warehouse && !closed && moved.n > 0) {
    tasks.push({ key: "close-today", level: "info", n: 1, title: "Al terminar la jornada, cierra el día", detail: `Hoy van ${moved.n} movimientos`, href: "/close", action: ACTION["close-today"] });
  }
  return tasks.sort((a, b) => RANK[a.level] - RANK[b.level] || ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
}

/** Dispatches today against the daily average of the last 30 days (days with dispatches). */
export async function dispatchPace(locationId: number | null) {
  const d = local("dispatched_at");
  const [r] = await db.execute<{ today: number; avg: number | null }>(sql`
    select count(*) filter (where ${d} = ${TODAY})::int as today,
      (count(*) filter (where ${d} < ${TODAY})::float8 / nullif(count(distinct ${d}) filter (where ${d} < ${TODAY}), 0)) as avg
    from orders where status = 'dispatched' and dispatched_at >= now() - interval '31 days'
      ${locationId ? sql`and location_id = ${locationId}` : sql``}`);
  return { today: r.today, avg: r.avg == null ? null : Math.round(r.avg * 10) / 10 };
}

/** Containers and purchase orders arriving in the next 7 days (or late). */
export async function arrivals() {
  return [...await db.execute<{ kind: "po" | "ship"; id: number; label: string; supplier: string | null; day: string | null; status: string }>(sql`
    select 'ship' as kind, s.id, s.container as label, su.name as supplier, to_char(coalesce(s.arrived_on, s.eta), 'YYYY-MM-DD') as day, s.status::text as status
    from shipments s left join suppliers su on su.id = s.supplier_id
    where s.status = 'port' or (s.status = 'transit' and s.eta <= ${TODAY} + 7)
    union all
    select 'po', po.id, 'OC-' || lpad(po.id::text, 5, '0'), su.name, to_char(po.expected_on, 'YYYY-MM-DD'), po.status::text
    from purchase_orders po join suppliers su on su.id = po.supplier_id
    where po.status in ('open', 'partial') and po.expected_on <= ${TODAY} + 7
    order by day nulls last`)];
}

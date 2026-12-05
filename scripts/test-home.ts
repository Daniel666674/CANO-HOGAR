// Home page numbers: month windows, goals and pace, cash for 30 days, customers to call, quiet customers, today's tasks.
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { db } from "../src/db";
import { customers, locations, orders, users } from "../src/db/schema";
import {
  addDays, bestSellersAtRisk, cashFlow, change, customersToCall, getGoals, monthPace, monthWindows, quietCustomers, setGoal, todayTasks,
} from "../src/lib/home";
import { todayISO } from "../src/lib/format";
import { hashPassword } from "../src/lib/password";

async function main() {
  /* ── Month windows ── */
  assert.deepEqual(
    (({ start, prevStart, prevEnd, day, days, left }) => ({ start, prevStart, prevEnd, day, days, left }))(monthWindows("2026-12-05")),
    { start: "2026-12-01", prevStart: "2026-11-01", prevEnd: "2026-11-05", day: 5, days: 31, left: 27 });
  assert.equal(monthWindows("2026-03-31").prevEnd, "2026-02-28", "31 March compares with the end of February");
  assert.equal(monthWindows("2024-03-31").prevEnd, "2024-02-29", "leap year");
  assert.equal(monthWindows("2026-01-15").prevStart, "2025-12-01", "January compares with December of the year before");
  assert.equal(addDays("2026-12-30", 3), "2027-01-02");
  assert.equal(change(110, 100), 10); assert.equal(change(50, 0), null); assert.equal(change(0, 0), 0); assert.equal(change(80, 100), -20);
  console.log("month windows OK");

  const tag = Date.now().toString().slice(-8);
  const today = todayISO();
  const [loc] = await db.insert(locations).values({ name: "HOME" + tag }).returning();
  const [seller] = await db.insert(users).values({ name: "Vendedora " + tag, username: "v" + tag, role: "vendedor", passwordHash: hashPassword("x12345678") }).returning();
  const [c1] = await db.insert(customers).values({ name: "Quieto " + tag, phone: "3001234567", creditDays: 30 }).returning();
  const [c2] = await db.insert(customers).values({ name: "Activo " + tag, creditDays: 30 }).returning();
  const [c3] = await db.insert(customers).values({ name: "Moroso " + tag, creditDays: 30 }).returning();
  let rem = Number(tag) * 10;
  /** A dispatched order `ago` days back, due `due` days from today (negative = overdue). */
  const sale = async (customerId: number, ago: number, total: number, due = 30, createdBy: number = seller.id) => {
    const at = new Date(Date.now() - ago * 864e5 - 3600e3);
    const [o] = await db.insert(orders).values({
      customerId, locationId: loc.id, status: "dispatched", totalCents: total, createdBy, createdAt: at, dispatchedAt: at,
      remisionNumber: ++rem, dueDate: addDays(today, due),
    }).returning();
    return o.id;
  };

  /* ── Goals ── */
  await setGoal("company", 50_000_000_00, seller.id);
  await setGoal(seller.id, 1_000_000_00, seller.id);
  let g = await getGoals();
  assert.equal(g.company, 50_000_000_00);
  assert.equal(g.byUser.get(seller.id), 1_000_000_00);
  await setGoal(seller.id, null, seller.id);
  g = await getGoals();
  assert.equal(g.byUser.has(seller.id), false, "an empty goal removes it");
  await setGoal(seller.id, 1_000_000_00, seller.id);
  console.log("goals OK");

  /* ── Pace for one seller ── */
  const w = monthWindows();
  await sale(c2.id, 0, 300_000_00);
  const p = await monthPace(1_000_000_00, seller.id);
  assert.equal(p.cur, 300_000_00, "today's dispatch counts this month");
  assert.equal(p.curOrders, 1);
  assert.equal(p.goalPct, 30);
  assert.equal(Math.round(p.perDay!), Math.round(700_000_00 / w.left), "what is missing, spread over the days left (today included)");
  assert.equal(p.weeks.length, 12);
  assert.equal(p.weeks[11].total, 300_000_00, "the current week holds today's sale");
  assert.equal(p.projection, Math.round((300_000_00 / w.day) * w.days));
  console.log("pace OK");

  /* ── Quiet customers ── */
  for (const ago of [100, 90, 80]) await sale(c1.id, ago, 200_000_00);   // every 10 days, silent for 80: quiet
  for (const ago of [30, 20, 10]) await sale(c2.id, ago, 500_000_00);    // every 10 days, last 10 days ago: fine
  let quiet = await quietCustomers(seller.id);
  const q = quiet.find((r) => r.id === c1.id);
  assert.ok(q, "a regular customer silent for more than twice their gap is quiet");
  assert.equal(q!.gap, 10); assert.equal(q!.buys, 3); assert.ok(q!.since >= 80);
  assert.ok(!quiet.some((r) => r.id === c2.id), "a customer buying on rhythm is not quiet");
  await db.insert(orders).values({ customerId: c1.id, locationId: loc.id, status: "confirmed", createdBy: seller.id });
  quiet = await quietCustomers(seller.id);
  assert.ok(!quiet.some((r) => r.id === c1.id), "an order waiting to leave wakes the customer up");
  console.log("quiet customers OK");

  /* ── Customers to call ── */
  await sale(c3.id, 50, 120_000_00, -20);
  await sale(c3.id, 45, 80_000_00, -15);
  const call = await customersToCall(seller.id);
  const m = call.find((r) => r.id === c3.id)!;
  assert.equal(m.total, 200_000_00); assert.equal(m.docs, 2); assert.equal(m.days, 20);
  assert.ok(!call.some((r) => r.id === c2.id), "nothing overdue, not on the list");
  console.log("customers to call OK");

  /* ── Cash for 30 days ── */
  const before = await cashFlow();
  await sale(c2.id, 0, 75_000_00, 3);
  await sale(c2.id, 0, 25_000_00, 40);
  const after = await cashFlow();
  assert.equal(after.weeks[0].inflow - before.weeks[0].inflow, 75_000_00, "due in 3 days: this week");
  assert.equal(after.laterIn - before.laterIn, 25_000_00, "due in 40 days: after the 30");
  assert.equal(after.inflow - before.inflow, 75_000_00);
  assert.equal(after.weeks.length, 4);
  assert.equal(after.weeks[3].to, addDays(today, 29));
  console.log("cash flow OK");

  /* ── Today's tasks ── */
  const tasks = await todayTasks({ finance: true, warehouse: true, locationId: null });
  const ord = tasks.find((t) => t.key === "orders");
  assert.ok(ord && ord.href === "/picking" && ord.n >= 1, "orders waiting become the first warehouse task");
  assert.ok(tasks.some((t) => t.key === "cartera"), "overdue remisiones become a collection task");
  const ranks = { bad: 0, warn: 1, info: 2 };
  for (let i = 1; i < tasks.length; i++) assert.ok(ranks[tasks[i - 1].level] <= ranks[tasks[i].level], "worst first");
  const bodega = await todayTasks({ finance: false, warehouse: true, locationId: null });
  assert.ok(!bodega.some((t) => t.key === "cartera" || t.key === "payables"), "no money tasks for the warehouse");
  console.log("today tasks OK");

  const risk = await bestSellersAtRisk();
  for (let i = 1; i < risk.length; i++) assert.ok(risk[i - 1].atRisk >= risk[i].atRisk, "biggest sales at risk first");
  console.log("best sellers at risk OK");

  await db.execute(sql`delete from app_settings where key like 'goal:%'`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });

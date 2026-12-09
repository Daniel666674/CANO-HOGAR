// Read-only business figures for the client portal in Nexus (BlackScale's CRM): this month's sales, units, stock
// and best sellers. No customer data leaves here.
import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { listStock, salesSummary, topSold } from "@/lib/inventory";
import { todayISO } from "@/lib/format";

/**
 * Accepts the request when its bearer token equals one of the tokens in NEXUS_METRICS_TOKEN (comma-separated, so a
 * new token can be added before the old one is removed). Compared in constant time over SHA-256 digests, so neither
 * the content nor the length of a token leaks through timing.
 */
export function tokenOk(header: string | null, configured = process.env.NEXUS_METRICS_TOKEN) {
  const tokens = (configured ?? "").split(",").map((t) => t.trim()).filter((t) => t.length >= 32);
  if (!tokens.length || !header?.startsWith("Bearer ")) return false;
  const got = createHash("sha256").update(header.slice(7).trim()).digest();
  let ok = false;
  for (const t of tokens) ok = timingSafeEqual(got, createHash("sha256").update(t).digest()) || ok;
  return ok;
}

export interface NexusMetrics {
  periodLabel: string;
  revenueCents: number;
  ordersCount: number;
  unitsSold: number;
  stockLevel: number;
  lowStockCount: number;
  topProducts: { name: string; units: number }[];
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** This month (Bogotá time) up to today. Sales = dispatched orders, the same figure as «¿Cómo va el mes?». */
export async function nexusMetrics(today = todayISO()): Promise<NexusMetrics> {
  const start = today.slice(0, 8) + "01";
  const day = sql.raw(`(o.dispatched_at at time zone 'UTC' at time zone 'America/Bogota')::date`);
  const [[orders], units, top, stock] = await Promise.all([
    db.execute<{ revenue: number; n: number }>(sql`
      select coalesce(sum(o.total_cents), 0)::float8 as revenue, count(*)::int as n
      from orders o where o.status = 'dispatched' and ${day} between ${start}::date and ${today}::date`),
    salesSummary(start, today),
    topSold(start, today, 10),
    listStock(),
  ]);
  const active = stock.filter((p) => p.active);
  return {
    periodLabel: "Este mes",
    revenueCents: Math.round(orders.revenue),
    ordersCount: orders.n,
    unitsSold: r3(units.salesUnits),
    stockLevel: r3(active.reduce((t, p) => t + Math.max(0, p.qty), 0)),
    // Products with a minimum set (stock mínimo > 0) whose stock is at or below it.
    lowStockCount: active.filter((p) => p.reorderPoint > 0 && p.qty <= p.reorderPoint).length,
    topProducts: top.filter((t) => t.units > 0).slice(0, 10).map((t) => ({ name: t.name, units: r3(t.units) })),
  };
}

// What Sofía costs: token prices and today's spend (for the daily cap and the dashboard).
import { gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents } from "@/db/schema";
import { todayISO } from "@/lib/format";

export const SOFIA_MODEL = () => process.env.SOFIA_MODEL || "claude-opus-5-5";
export const claudeConfigured = () => !!process.env.ANTHROPIC_API_KEY;

/** USD per million tokens. Unknown models are priced like Opus 5.5 (an estimate, shown as approximate). */
const PRICES: Record<string, { in: number; out: number; read: number; write: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2, write: 5 },
};
export interface Tokens { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export function costUsd(model: string, t: Tokens) {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  return (t.inputTokens * p.in + t.outputTokens * p.out + t.cacheReadTokens * p.read + t.cacheWriteTokens * p.write) / 1e6;
}

/** Midnight in Colombia (UTC−5, no daylight saving) of a YYYY-MM-DD day. */
export const dayStart = (iso = todayISO()) => new Date(iso + "T05:00:00Z");

/** Cost of everything since a moment, in USD. */
export async function spentSince(from: Date) {
  const [t] = await db.select({
    inputTokens: sql<number>`coalesce(sum(${assistantEvents.inputTokens}), 0)::int`,
    outputTokens: sql<number>`coalesce(sum(${assistantEvents.outputTokens}), 0)::int`,
    cacheReadTokens: sql<number>`coalesce(sum(${assistantEvents.cacheReadTokens}), 0)::int`,
    cacheWriteTokens: sql<number>`coalesce(sum(${assistantEvents.cacheWriteTokens}), 0)::int`,
  }).from(assistantEvents).where(gte(assistantEvents.createdAt, from));
  return costUsd(SOFIA_MODEL(), t);
}

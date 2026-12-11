// What Sofía costs: token prices and today's spend (for the daily cap and the dashboard).
import { gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { assistantEvents } from "@/db/schema";
import { todayISO } from "@/lib/format";

/**
 * Sofía runs on the low-cost models only: Haiku by default, Sonnet at most.
 * SOFIA_MODEL may pick one of these; anything else (an Opus model, a typo) falls back to Haiku.
 */
export const DEFAULT_MODEL = "claude-haiku-5-5";
export const ALLOWED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
export const SOFIA_MODEL = (): string => {
  const wanted = process.env.SOFIA_MODEL?.trim();
  return wanted && (ALLOWED_MODELS as readonly string[]).includes(wanted) ? wanted : DEFAULT_MODEL;
};
/** Server-side fallback after a refusal exists for Sonnet, not for Haiku. */
export const supportsFallback = (model: string) => model === "claude-sonnet-5-5";
export const claudeConfigured = () => !!process.env.ANTHROPIC_API_KEY;

/** USD per million tokens (cache read 0.1x input, 5-minute cache write 1.25x). Older rows keep past records priced right. */
const PRICES: Record<string, { in: number; out: number; read: number; write: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5, read: 0.01, write: 0.125 },
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.1, write: 2.5 },
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2, write: 5 },
};
export interface Tokens { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export function costUsd(model: string, t: Tokens) {
  const p = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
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

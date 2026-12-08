// Pure price-list math, shared by the server and the browser (no database here).
export interface PriceRule { id: number; name: string; adjustPct: number; items: Record<number, number> }

/** Rounds to whole pesos. */
export const toPeso = (cents: number) => Math.round(cents / 100) * 100;
/** Rounds to the nearest 100 pesos, as list prices are (45.900 − 12% → 40.400). */
export const to100 = (cents: number) => Math.round(cents / 10000) * 10000;

/** The price of one product under a list (or the list price when there is no list). */
export function unitPrice(rule: Pick<PriceRule, "adjustPct" | "items"> | null | undefined, p: { id: number; priceCents: number }) {
  if (!rule) return p.priceCents;
  const fixed = rule.items[p.id];
  if (fixed != null) return fixed;
  return rule.adjustPct ? Math.max(0, to100(p.priceCents * (1 + rule.adjustPct / 100))) : p.priceCents;
}

export const pctText = (pct: number) => (pct === 0 ? "precio de lista" : pct < 0 ? `${String(-pct).replace(".", ",")}% menos` : `${String(pct).replace(".", ",")}% más`);

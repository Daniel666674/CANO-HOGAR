// Import costing, with no database access so every rule can be tested exactly.
//
// A container's cost is a list of items owed to someone (supplier invoice, freight, insurance, duties, VAT, customs
// agency, port, trucking), in USD or COP. Each item is paid with one or more abonos, each at the TRM actually paid.
//   cost in COP of an item = what was paid (at the real TRM of each abono) + what is still owed × estimated TRM
// The items that are part of the product cost are spread over the products by value: that is the landed cost
// (costo puesto en bodega) per unit, compared with the sale price to get the margin.

export type Currency = "USD" | "COP";

export const COST_CONCEPTS = {
  mercancia: { label: "Mercancía (factura del proveedor)", group: "mercancia", currency: "USD", inCost: true },
  flete: { label: "Flete marítimo", group: "flete", currency: "USD", inCost: true },
  seguro: { label: "Seguro internacional", group: "flete", currency: "USD", inCost: true },
  origen: { label: "Gastos en origen", group: "flete", currency: "USD", inCost: true },
  arancel: { label: "Arancel", group: "nacionalizacion", currency: "COP", inCost: true },
  iva: { label: "IVA de importación", group: "impuestos", currency: "COP", inCost: false },
  agencia: { label: "Agencia de aduanas", group: "nacionalizacion", currency: "COP", inCost: true },
  puerto: { label: "Puerto, bodegaje y naviera", group: "nacionalizacion", currency: "COP", inCost: true },
  nacionalizacion: { label: "Nacionalización (global)", group: "nacionalizacion", currency: "COP", inCost: true },
  transporte: { label: "Transporte a bodega", group: "transporte", currency: "COP", inCost: true },
  otro: { label: "Otro gasto", group: "transporte", currency: "COP", inCost: true },
} as const satisfies Record<string, { label: string; group: string; currency: Currency; inCost: boolean }>;
export type Concept = keyof typeof COST_CONCEPTS;
export const isConcept = (v: string): v is Concept => v in COST_CONCEPTS;
export const conceptLabel = (c: string) => (isConcept(c) ? COST_CONCEPTS[c].label : c);

export const COST_GROUPS = {
  mercancia: "Mercancía",
  flete: "Flete y seguro",
  nacionalizacion: "Nacionalización",
  transporte: "Transporte y otros",
  impuestos: "IVA (descontable)",
} as const;
export type CostGroup = keyof typeof COST_GROUPS;

export const SUPPLIER_KINDS = {
  fabricante: "Fabricante / proveedor",
  agente_carga: "Naviera / agente de carga",
  agencia_aduanas: "Agencia de aduanas",
  transportador: "Transportador",
  otro: "Otro",
} as const;
export type SupplierKind = keyof typeof SUPPLIER_KINDS;

export interface CostItem {
  id: number; concept: string; currency: Currency; amountCents: number; fxRate: number | null; dueOn: string | null; inCost: boolean;
}
export interface CostPayment { costId: number; amountCents: number; copCents: number }

export interface ItemStatus {
  amount: number;   // in the item's currency (cents)
  paid: number;     // in the item's currency (cents)
  balance: number;  // in the item's currency (cents)
  copPaid: number;  // pesos actually paid (cents)
  copPending: number | null; // pesos still to pay at the estimated TRM (null: USD without a TRM)
  copTotal: number | null;
  fxUsed: number | null;     // TRM used for the pending part
  fxPaid: number | null;     // average TRM of the abonos
  state: "pagado" | "parcial" | "pendiente";
  daysLate: number | null;   // > 0 overdue, <= 0 days left; null without a due date or when paid
}

const days = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);

/** Where an item stands: paid, balance, and its cost in pesos (real for what was paid, estimated for the rest). */
export function itemStatus(c: CostItem, pays: CostPayment[], containerFx: number | null, today: string): ItemStatus {
  const paid = pays.reduce((s, p) => s + p.amountCents, 0);
  const copPaid = pays.reduce((s, p) => s + p.copCents, 0);
  const balance = Math.max(0, c.amountCents - paid);
  const fxUsed = c.currency === "COP" ? 1 : c.fxRate ?? containerFx;
  const copPending = balance === 0 ? 0 : fxUsed == null ? null : Math.round(balance * fxUsed);
  const state = balance === 0 ? "pagado" : paid > 0 ? "parcial" : "pendiente";
  return {
    amount: c.amountCents, paid, balance, copPaid, copPending, copTotal: copPending == null ? null : copPaid + copPending,
    fxUsed: c.currency === "USD" ? fxUsed : null,
    fxPaid: c.currency === "USD" && paid > 0 ? Math.round((copPaid / paid) * 100) / 100 : null,
    state, daysLate: balance > 0 && c.dueOn ? days(c.dueOn, today) : null,
  };
}

export interface CostLine { id: number; qty: number; unitPriceUsd: number | null; unitCostCents: number; priceCents: number }

export interface Costing {
  items: Map<number, ItemStatus>;
  groups: Record<CostGroup, number>;  // COP cents per group
  landedTotal: number;                // COP cents in the product cost
  vatTotal: number;                   // COP cents not in the cost (recoverable VAT)
  total: number;                      // everything, COP cents
  paidCop: number; pendingCop: number;
  usdTotal: number; usdPaid: number; usdPending: number;
  fxPaidAvg: number | null;
  missingFx: boolean;                 // USD owed and no TRM to estimate it
  goodsFromLines: boolean;            // no supplier invoice item: the line costs are used as the goods value
  invoiceUsd: number; linesUsd: number; // supplier invoice vs packing list (USD cents), to catch differences
  lines: Map<number, { landed: number; share: number; margin: number | null; profit: number }>;
  units: number; revenue: number; profit: number; marginPct: number | null;
  /** Pesos of cost per peso of TRM still exposed (USD owed): cost grows this much for each 1 COP the dollar rises. */
  fxExposureUsd: number;
  breakEvenFx: number | null;         // TRM at which the projected profit is zero
}

/**
 * The full costing of a container. `qty` per line is what is expected, or what was received once received.
 * Prices are the products' current sale prices.
 */
export function costShipment(input: {
  items: CostItem[]; payments: CostPayment[]; lines: CostLine[]; fxRate: number | null; today: string; fxOverride?: number | null;
}): Costing {
  const fx = input.fxOverride ?? input.fxRate;
  const items = new Map<number, ItemStatus>();
  const groups: Record<CostGroup, number> = { mercancia: 0, flete: 0, nacionalizacion: 0, transporte: 0, impuestos: 0 };
  let landedTotal = 0, vatTotal = 0, paidCop = 0, pendingCop = 0, usdTotal = 0, usdPaid = 0, usdPaidCop = 0, missingFx = false;
  let invoiceUsd = 0, fxExposureUsd = 0, hasGoods = false;
  for (const c of input.items) {
    const st = itemStatus(input.fxOverride && c.currency === "USD" ? { ...c, fxRate: input.fxOverride } : c, input.payments.filter((p) => p.costId === c.id), fx, input.today);
    items.set(c.id, st);
    const cop = st.copTotal ?? st.copPaid;
    if (st.copPending == null) missingFx = true;
    const group: CostGroup = isConcept(c.concept) ? COST_CONCEPTS[c.concept].group : "transporte";
    if (c.concept === "mercancia") { hasGoods = true; if (c.currency === "USD") invoiceUsd += c.amountCents; }
    if (c.inCost) { landedTotal += cop; groups[group === "impuestos" ? "transporte" : group] += cop; if (c.currency === "USD") fxExposureUsd += st.balance; }
    else { vatTotal += cop; groups.impuestos += cop; }
    paidCop += st.copPaid; pendingCop += st.copPending ?? 0;
    if (c.currency === "USD") { usdTotal += c.amountCents; usdPaid += st.paid; usdPaidCop += st.copPaid; }
  }
  // Older containers have no supplier invoice item: the goods are valued at the line costs (already in COP).
  const goodsFromLines = !hasGoods;
  if (goodsFromLines) {
    const goods = input.lines.reduce((s, l) => s + l.qty * l.unitCostCents, 0);
    landedTotal += goods; groups.mercancia += goods;
  }
  const linesUsd = Math.round(input.lines.reduce((s, l) => s + l.qty * (l.unitPriceUsd ?? 0) * 100, 0));

  // Spread by value: supplier USD price when known, else the COP unit cost, else by quantity.
  const weightOf = (l: CostLine) => (l.unitPriceUsd != null && l.unitPriceUsd > 0 ? l.unitPriceUsd * (fx ?? 1) * 100 : l.unitCostCents);
  const totalWeight = input.lines.reduce((s, l) => s + l.qty * weightOf(l), 0);
  const units = input.lines.reduce((s, l) => s + l.qty, 0);
  const lines = new Map<number, { landed: number; share: number; margin: number | null; profit: number }>();
  let revenue = 0, profit = 0, pricedShare = 0;
  for (const l of input.lines) {
    const share = totalWeight > 0 ? (l.qty * weightOf(l)) / totalWeight : units > 0 ? l.qty / units : 0;
    const landed = l.qty > 0 ? Math.round((landedTotal * share) / l.qty) : 0;
    const lineProfit = l.priceCents > 0 ? Math.round(l.qty * (l.priceCents - landed)) : 0;
    lines.set(l.id, { landed, share, margin: l.priceCents > 0 ? (l.priceCents - landed) / l.priceCents : null, profit: lineProfit });
    if (l.priceCents > 0) { revenue += Math.round(l.qty * l.priceCents); profit += lineProfit; pricedShare += share; }
  }
  // Break-even TRM. The landed total is a fixed part plus the USD still owed × TRM:
  //   landed(x) = fixed + exposure × x;  profit(x) = revenue − pricedShare × landed(x) = 0.
  const fixed = landedTotal - (fx != null ? fxExposureUsd * fx : 0);
  const breakEvenFx = fxExposureUsd > 0 && revenue > 0 && pricedShare > 0 && fx != null
    ? Math.round(((revenue / pricedShare - fixed) / fxExposureUsd) * 100) / 100 : null;
  return {
    items, groups, landedTotal, vatTotal, total: landedTotal + vatTotal, paidCop, pendingCop,
    usdTotal, usdPaid, usdPending: usdTotal - usdPaid, fxPaidAvg: usdPaid > 0 ? Math.round((usdPaidCop / usdPaid) * 100) / 100 : null,
    missingFx, goodsFromLines, invoiceUsd, linesUsd, lines, units, revenue, profit,
    marginPct: revenue > 0 ? profit / revenue : null, fxExposureUsd, breakEvenFx,
  };
}

/** Deposit and balance of a supplier invoice: [deposit, balance] in cents, rounded so they add up exactly. */
export function splitDeposit(totalCents: number, pct: number): [number, number] {
  const dep = Math.round((totalCents * pct) / 100);
  return [dep, totalCents - dep];
}

/** Aging bucket of a payable by days late (positive = overdue). */
export function agingBucket(daysLate: number | null): "vencido" | "semana" | "mes" | "despues" | "sinfecha" {
  if (daysLate == null) return "sinfecha";
  if (daysLate > 0) return "vencido";
  if (daysLate >= -7) return "semana";
  if (daysLate >= -30) return "mes";
  return "despues";
}
export const AGING_LABEL = { vencido: "Vencido", semana: "Próximos 7 días", mes: "8 a 30 días", despues: "Más de 30 días", sinfecha: "Sin fecha" } as const;

export const usd = (cents: number) => "US$ " + new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
export const fxFmt = (n: number) => "$ " + new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(n);
export const inCurrency = (cents: number, cur: string) => (cur === "USD" ? usd(cents) : "$ " + new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(Math.round(cents / 100)));

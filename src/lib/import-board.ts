// The imports board: every container with its real stage, arrival, money and next steps, in one pass.
import { costsOf } from "@/lib/import-finance";
import { itemStatus, type CostItem } from "@/lib/import-costing";
import { arrivalInfo, nextSteps, stageOf, worst, type ShipDates, type Stage, type Step } from "@/lib/import-health";
import { todayISO } from "@/lib/format";
import type { ShipmentRow } from "@/lib/imports";

/** A timestamp as the Bogotá date ("YYYY-MM-DD"). */
export const bogotaDay = (d: Date | null | undefined) => (d ? new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(d) : null);

export interface Money {
  total: number; paid: number; pending: number; usd: number;
  next: string | null; overdue: number; dueSoon: number;
  hasInvoice: boolean; hasFreight: boolean; hasCustoms: boolean; missingFx: boolean; lastPaymentOn: string | null;
}
export interface BoardRow extends ShipmentRow { dates: ShipDates; stage: Stage; arrival: ReturnType<typeof arrivalInfo>; money: Money | null; steps: Step[]; level: ReturnType<typeof worst> }

const CUSTOMS = new Set(["arancel", "agencia", "puerto", "nacionalizacion", "iva"]);
const FREIGHT = new Set(["flete"]);

export const datesOf = (r: Pick<ShipmentRow, "status" | "orderedOn" | "etd" | "eta" | "arrivedOn" | "releasedOn" | "receivedAt">): ShipDates => ({
  status: r.status, orderedOn: r.orderedOn, etd: r.etd, eta: r.eta, arrivedOn: r.arrivedOn, releasedOn: r.releasedOn, receivedOn: bogotaDay(r.receivedAt),
});

export async function board(rows: ShipmentRow[], finance: boolean): Promise<BoardRow[]> {
  const today = todayISO();
  const money = new Map<number, Money>();
  if (finance && rows.length) {
    const { items, payments } = await costsOf(rows.map((r) => r.id));
    const fxOf = new Map(rows.map((r) => [r.id, r.fxRate]));
    for (const r of rows) money.set(r.id, { total: 0, paid: 0, pending: 0, usd: 0, next: null, overdue: 0, dueSoon: 0, hasInvoice: false, hasFreight: false, hasCustoms: false, missingFx: false, lastPaymentOn: null });
    for (const i of items) {
      const pays = payments.filter((p) => p.costId === i.id);
      const st = itemStatus(i as CostItem, pays, fxOf.get(i.shipmentId) ?? null, today);
      const e = money.get(i.shipmentId)!;
      e.total += st.copTotal ?? st.copPaid; e.paid += st.copPaid; e.pending += st.copPending ?? 0;
      if (i.currency === "USD") e.usd += i.amountCents;
      if (st.copPending == null) e.missingFx = true;
      if (st.balance > 0 && i.dueOn && (!e.next || i.dueOn < e.next)) e.next = i.dueOn;
      if (st.balance > 0 && st.daysLate != null && st.daysLate > 0) e.overdue++;
      else if (st.balance > 0 && st.daysLate != null && st.daysLate >= -7) e.dueSoon++;
      if (i.concept === "mercancia") e.hasInvoice = true;
      if (FREIGHT.has(i.concept)) e.hasFreight = true;
      if (CUSTOMS.has(i.concept)) e.hasCustoms = true;
      for (const p of pays) if (!e.lastPaymentOn || p.paidOn > e.lastPaymentOn) e.lastPaymentOn = p.paidOn;
    }
  }
  return rows.map((r) => {
    const dates = datesOf(r);
    const m = money.get(r.id) ?? null;
    const steps = nextSteps({
      dates, today, finance, container: r.container, supplier: !!r.supplierId, blNumber: !!r.blNumber, nationalized: r.nationalized,
      lines: r.lines, docsMissing: r.missing, docClock: r.clock, shortages: r.shortages,
      ...(m ? {
        hasInvoice: m.hasInvoice, hasFreight: m.hasFreight, hasCustoms: m.hasCustoms, missingFx: m.missingFx,
        overdue: m.overdue, dueSoon: m.dueSoon, pendingCop: m.pending, costClosedAt: bogotaDay(r.costClosedAt), lastPaymentOn: m.lastPaymentOn,
      } : {}),
    });
    return { ...r, dates, stage: stageOf(dates, today), arrival: arrivalInfo(dates, today), money: m, steps, level: worst(steps) };
  });
}

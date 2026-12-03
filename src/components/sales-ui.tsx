import { ORDER_STATUS_LABEL } from "@/lib/sales";

const TONE = { confirmed: "low", dispatched: "in", cancelled: "" } as const;

export function OrderStatusPill({ status }: { status: keyof typeof ORDER_STATUS_LABEL }) {
  return <span className={"pill " + TONE[status]}>{ORDER_STATUS_LABEL[status]}</span>;
}

/** "2026-12-03" -> "3 dic 2026" */
export const shortDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(iso.slice(0, 10) + "T00:00:00Z")) : "—";

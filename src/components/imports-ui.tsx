import { SHIPMENT_STATUS_LABEL, type ShipmentStatus, type docClock } from "@/lib/imports";

const TONE: Record<ShipmentStatus, string> = { transit: "adj", port: "low", received: "in", cancelled: "" };
export function ShipmentPill({ status }: { status: ShipmentStatus }) {
  return <span className={"pill " + TONE[status]}>{SHIPMENT_STATUS_LABEL[status]}</span>;
}

/** Customs status: nationalized (cleared) or not yet. */
export function NationalizedPill({ on }: { on: boolean }) {
  return <span className={"pill " + (on ? "in" : "low")}>{on ? "Nacionalizado" : "Sin nacionalizar"}</span>;
}

type Clock = ReturnType<typeof docClock>;
const CLOCK_TONE = { late: "out", soon: "out", ok: "low", done: "in", waiting: "", none: "" } as const;

export function DocClockPill({ clock }: { clock: Clock }) {
  return <span className={"pill " + CLOCK_TONE[clock.state]}>{clock.label}</span>;
}

/** Day N of 15 as a bar that turns red near the deadline. */
export function DocClockBar({ clock, days }: { clock: Clock; days: number }) {
  if (!("day" in clock) || clock.day == null) return null;
  const pct = Math.min(100, (clock.day / days) * 100);
  const color = clock.state === "late" || clock.state === "soon" ? "var(--out)" : "var(--brand)";
  return (
    <div className="clockbar" aria-label={`Día ${clock.day} de ${days}`}>
      <i style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

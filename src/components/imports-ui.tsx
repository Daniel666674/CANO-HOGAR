import { STAGES, STAGE_LABEL, stageIndex, type Stage, type Step, type Level } from "@/lib/import-health";
import Link from "next/link";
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

/* ── Stage, track and next steps (src/lib/import-health.ts) ── */

const STAGE_TONE: Record<Stage, string> = { pedido: "", transito: "adj", puerto: "low", levante: "low", bodega: "in", anulado: "" };
export function StagePill({ stage }: { stage: Stage }) {
  return <span className={"pill " + STAGE_TONE[stage]}>{STAGE_LABEL[stage]}</span>;
}

/** Five short segments: produced, at sea, in port, released, in the warehouse. */
export function StageTrack({ stage, late }: { stage: Stage; late?: boolean }) {
  const at = stageIndex(stage);
  return (
    <ol className={"stagetrack" + (late ? " late" : "")} aria-label={`Etapa: ${STAGE_LABEL[stage]}`}>
      {STAGES.map((k, i) => <li key={k} className={i < at ? "done" : i === at ? "now" : ""} title={STAGE_LABEL[k]}><i /><span>{STAGE_LABEL[k]}</span></li>)}
    </ol>
  );
}

const LEVEL_LABEL: Record<Level, string> = { bad: "Urgente", warn: "Atención", todo: "Pendiente", ok: "Al día" };
export function LevelPill({ level }: { level: Level }) {
  return <span className={"pill lvl-" + level}>{LEVEL_LABEL[level]}</span>;
}

/** The checklist of what a container needs, each step linking to where it is solved. */
export function StepList({ steps, href, max }: { steps: Step[]; href: (tab: Step["tab"]) => string; max?: number }) {
  const shown = max ? steps.slice(0, max) : steps;
  if (!steps.length) return <p className="steps-ok">✓ Todo al día: no hay nada pendiente en este contenedor.</p>;
  return (
    <ul className="steps">
      {shown.map((s) => (
        <li key={s.key} className={"lvl-" + s.level}>
          <i aria-hidden />
          <span>{s.text}</span>
          <Link href={href(s.tab)} className="small">{s.tab === "datos" ? "Editar" : "Ir"} →</Link>
        </li>
      ))}
      {max && steps.length > max && <li className="more muted small">y {steps.length - max} más…</li>}
    </ul>
  );
}

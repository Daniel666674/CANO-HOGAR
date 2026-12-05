// Pieces of the home page: the to-do list, change arrows, the goal bar, the weekly sales bars and the cash weeks.
import Link from "next/link";
import type { Task, CashWeek } from "@/lib/home";
import { money, shortDay } from "@/lib/format";

const compact = (cents: number) => "$" + new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 }).format(cents / 100);

export function TaskList({ tasks }: { tasks: Task[] }) {
  if (tasks.length === 0) {
    return <div className="tasks-done"><b>Todo al día</b><span>No hay nada pendiente por ahora.</span></div>;
  }
  return (
    <ul className="tasks">
      {tasks.map((t) => (
        <li key={t.key} className={t.level}>
          <i aria-hidden />
          <div><b>{t.title}</b><span>{t.detail}</span></div>
          <Link className="btn sm" href={t.href}>{t.action}</Link>
        </li>
      ))}
    </ul>
  );
}

/** "▲ 12 %" in green, "▼ 8 %" in red. `inverse` for things where going up is bad (losses). */
export function Delta({ pct, inverse, suffix = "vs. mes pasado" }: { pct: number | null; inverse?: boolean; suffix?: string }) {
  if (pct == null) return <small className="delta">sin datos del mes pasado</small>;
  if (pct === 0) return <small className="delta">= igual {suffix}</small>;
  const good = inverse ? pct <= 0 : pct >= 0;
  return <small className={"delta " + (pct === 0 ? "" : good ? "up" : "down")}>{pct > 0 ? "▲" : pct < 0 ? "▼" : "="} {Math.abs(pct)} % {suffix}</small>;
}

/** Progress against the goal, with a mark where the month should be by today. */
export function GoalBar({ pct, expected }: { pct: number; expected: number }) {
  const tone = pct >= expected ? "good" : pct >= expected * 0.85 ? "warn" : "bad";
  return (
    <div className={"goal-bar " + tone} role="img" aria-label={`${Math.round(pct)} % de la meta; a esta altura del mes iría en ${Math.round(expected)} %`}>
      <span style={{ width: `${Math.min(100, pct)}%` }} />
      <i style={{ left: `${Math.min(100, expected)}%` }} title="Donde debería ir hoy" />
    </div>
  );
}

/** Sales per week, the current week highlighted. */
export function WeekBars({ data }: { data: { week: string; total: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.total));
  const W = 560, H = 110, top = 16, pad = 10, bw = (W - pad * 2) / data.length;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H + top + 20}`} role="img" aria-label="Ventas por semana, últimas 12 semanas" style={{ width: "100%", height: "auto" }}>
      <g transform={`translate(0 ${top})`}>
        <line x1={pad} x2={W - pad} y1={H} y2={H} stroke="var(--line)" />
        {data.map((d, i) => {
          const h = (d.total / max) * H, x = pad + i * bw + 4, w = bw - 8, last = i === data.length - 1;
          return (
            <g key={d.week}>
              <title>{`Semana del ${shortDay(d.week)}: ${money(d.total)}`}</title>
              <rect x={x} y={H - h} width={w} height={Math.max(h, d.total ? 2 : 0)} rx="3" fill={last ? "var(--brand)" : "color-mix(in srgb, var(--brand) 45%, var(--soft))"} />
              {(last || d.total === max) && d.total > 0 && <text x={x + w / 2} y={H - h - 4} textAnchor="middle" style={{ fontWeight: 700 }}>{compact(d.total)}</text>}
              {(i % 2 === 1 || last) && <text x={x + w / 2} y={H + 14} textAnchor="middle">{shortDay(d.week)}</text>}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** Four weeks: what comes in against what goes out, and the running balance. */
export function CashWeeks({ weeks }: { weeks: CashWeek[] }) {
  const max = Math.max(1, ...weeks.flatMap((w) => [w.inflow, w.outflow]));
  let run = 0;
  return (
    <div className="cash">
      {weeks.map((w) => {
        run += w.inflow - w.outflow;
        const net = w.inflow - w.outflow;
        return (
          <div key={w.from} className="cash-week">
            <div className="cash-head"><b>{w.label}</b><span className="muted small">{shortDay(w.from)} – {shortDay(w.to)}</span></div>
            <div className="cash-row in"><span>Entra</span><i><em style={{ width: `${(w.inflow / max) * 100}%` }} /></i><b>{compact(w.inflow)}</b></div>
            <div className="cash-row out"><span>Sale</span><i><em style={{ width: `${(w.outflow / max) * 100}%` }} /></i><b>{compact(w.outflow)}</b></div>
            <div className="cash-net"><span className={net >= 0 ? "up" : "down"}>{net >= 0 ? "+" : "−"}{compact(Math.abs(net))}</span><span className="muted small">acumulado {run >= 0 ? "" : "−"}{compact(Math.abs(run))}</span></div>
          </div>
        );
      })}
    </div>
  );
}

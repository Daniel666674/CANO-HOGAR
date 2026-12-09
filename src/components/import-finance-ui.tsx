import { COST_GROUPS, fxFmt, type CostGroup, type ItemStatus } from "@/lib/import-costing";
import { TRM_SOURCE_LABEL } from "@/lib/trm";
import { money, todayISO } from "@/lib/format";
import { shortDate } from "@/components/sales-ui";

export function PayStatePill({ st }: { st: ItemStatus }) {
  const tone = st.state === "pagado" ? "in" : st.state === "parcial" ? "low" : "";
  return <span className={"pill " + tone}>{st.state === "pagado" ? "Pagado" : st.state === "parcial" ? "Abonado" : "Pendiente"}</span>;
}

/** "Vence 12 dic · en 5 días" / "Vencido hace 3 días". */
export function DueBadge({ dueOn, st, bare }: { dueOn: string | null; st: ItemStatus; bare?: boolean }) {
  if (!dueOn) return <span className="muted small">Sin fecha</span>;
  if (st.balance === 0) return <span className="muted small">{shortDate(dueOn)}</span>;
  const d = st.daysLate ?? 0;
  const tone = d > 0 ? "out" : d >= -5 ? "low" : "";
  const txt = d > 0 ? `Vencido hace ${d} ${d === 1 ? "día" : "días"}` : d === 0 ? "Vence hoy" : `En ${-d} ${d === -1 ? "día" : "días"}`;
  if (bare) return <span className={"pill " + tone}>{txt}</span>;
  return <span>{shortDate(dueOn)} <span className={"pill " + tone}>{txt}</span></span>;
}

const GROUP_COLOR: Record<CostGroup, string> = {
  mercancia: "var(--brand)", flete: "#5b7fa6", nacionalizacion: "#8a6bb0", transporte: "#6f9a6a", impuestos: "var(--line)",
};

/** Stacked bar of the landed cost by group, with a legend. */
export function CostBar({ groups, total }: { groups: Record<CostGroup, number>; total: number }) {
  const keys = (Object.keys(COST_GROUPS) as CostGroup[]).filter((k) => k !== "impuestos" && groups[k] > 0);
  if (total <= 0) return null;
  return (
    <div className="costbar">
      <div className="costbar-track" role="img" aria-label="Composición del costo">
        {keys.map((k) => <i key={k} style={{ width: `${(groups[k] / total) * 100}%`, background: GROUP_COLOR[k] }} title={COST_GROUPS[k]} />)}
      </div>
      <ul className="costbar-legend">
        {keys.map((k) => (
          <li key={k}><span className="dot" style={{ background: GROUP_COLOR[k] }} /><span>{COST_GROUPS[k]}</span>
            <b>{money(groups[k])}</b><span className="muted small">{Math.round((groups[k] / total) * 1000) / 10}%</span></li>
        ))}
        {groups.impuestos > 0 && <li><span className="dot" style={{ background: GROUP_COLOR.impuestos }} /><span>{COST_GROUPS.impuestos}</span><b>{money(groups.impuestos)}</b><span className="muted small">no va al costo</span></li>}
      </ul>
    </div>
  );
}

/** Pedido → Zarpe → Puerto → Levante → Bodega, with the date of each step and the days spent in each leg. */
export function ShipTimeline({ steps }: { steps: { label: string; date: string | null; est?: boolean; late?: boolean; note?: string | null }[] }) {
  const last = steps.reduce((n, s, i) => (s.date && !s.est ? i : n), -1);
  return (
    <ol className="timeline">
      {steps.map((s, i) => (
        <li key={s.label} className={(i <= last ? "done" : i === last + 1 ? "next" : "") + (s.late && i > last ? " late" : "")}>
          <span className="tl-dot" aria-hidden>{i <= last ? "✓" : i + 1}</span>
          <b>{s.label}</b>
          <span className="muted small">{s.date ? `${s.est ? "Est. " : ""}${shortDate(s.date)}` : "—"}</span>
          {s.note && <span className="tl-note">{s.note}</span>}
        </li>
      ))}
    </ol>
  );
}

/** Today's official TRM with its date and source. */
export function TrmStat({ trm }: { trm: { day: string; rate: number } | null }) {
  return (
    <div className="stat" title={TRM_SOURCE_LABEL}><span>TRM oficial de hoy</span><b>{trm ? fxFmt(trm.rate) : "—"}</b>
      <small>{trm ? (trm.day === todayISO() ? "Se actualiza sola cada mañana" : `Última: ${shortDate(trm.day)}`) : "Aún no se ha podido consultar"}</small></div>
  );
}

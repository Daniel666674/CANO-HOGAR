import Link from "next/link";
import { MOVEMENT_LABEL, MOVEMENT_TONE, fmtQty } from "@/lib/format";
import type { StockStatus } from "@/lib/inventory";
import { REASON_LABEL } from "@/lib/reasons";

export function PageHead({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return <div className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children && <div className="actions">{children}</div>}</div>;
}
export function Flash({ ok, error }: { ok?: string; error?: string }) {
  if (error) return <div className="flash error" role="alert">{error}</div>;
  if (ok) return <div className="flash ok" role="status">{ok}</div>;
  return null;
}
export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><b>{title}</b>{children}</div>;
}
export function StockPill({ status }: { status: StockStatus }) {
  return status === "out" ? <span className="pill out">Agotado</span> : status === "low" ? <span className="pill low">Bajo</span> : <span className="pill ok">OK</span>;
}
export function TypePill({ type }: { type: string }) {
  return <span className={"pill " + MOVEMENT_TONE[type]}>{MOVEMENT_LABEL[type]}</span>;
}
/** Small tags next to a movement's type: its reason, and whether it was undone or undoes another. */
export function MoveTags({ m }: { m: { reason?: string | null; reversesId?: number | null; reversedBy?: number | null } }) {
  return (
    <>
      {m.reason && m.reason !== "anulacion" && <span className="tag">{REASON_LABEL[m.reason] ?? m.reason}</span>}
      {m.reversesId ? <span className="tag bad">Anulación</span> : m.reversedBy ? <span className="tag bad">Anulado</span> : null}
    </>
  );
}
export function Qty({ n }: { n: number }) {
  return <span className={n < 0 ? "qty-out" : "qty-in"}>{n > 0 ? "+" : ""}{fmtQty(n)}</span>;
}
export function Pager({ page, pages, total, href }: { page: number; pages: number; total: number; href: (p: number) => string }) {
  return (
    <div className="pager">
      <span className="muted small">{total} registros · página {page} de {pages}</span>
      <span className="actions">
        {page > 1 ? <Link className="btn ghost sm" href={href(page - 1)}>← Anterior</Link> : null}
        {page < pages ? <Link className="btn ghost sm" href={href(page + 1)}>Siguiente →</Link> : null}
      </span>
    </div>
  );
}

/** Grouped bar chart (entradas vs salidas per day), rendered as static SVG. */
export function FlowChart({ data }: { data: { day: string; in: number; out: number }[] }) {
  // One huge day (a full container received) would flatten every other bar: when the biggest value is more than
  // 3 times the next one, the scale follows the next one and the tall bar is cut, with its number on top.
  const vals = data.flatMap((d) => [d.in, d.out]).filter((v) => v > 0).sort((a, b) => b - a);
  const capped = vals.length > 1 && vals[0] > vals[1] * 3;
  const max = Math.max(1, capped ? vals[1] * 1.25 : vals[0] ?? 1);
  const W = 560, H = 150, top = 14, pad = 18, bw = (W - pad * 2) / data.length;
  const fmt = (v: number) => new Intl.NumberFormat("es-CO", { notation: v >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(v);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H + top + 22}`} role="img" aria-label="Entradas y salidas por día" style={{ width: "100%", height: "auto" }}>
      <g transform={`translate(0 ${top})`}>
        {[0, 0.5, 1].map((t) => <line key={t} x1={pad} x2={W - pad} y1={H - t * H} y2={H - t * H} stroke="var(--line)" strokeWidth="1" />)}
        {data.map((d, i) => {
          const x = pad + i * bw, w = Math.max(3, bw / 2 - 3);
          const bar = (v: number, bx: number, fill: string) => {
            const cut = v > max, h = (Math.min(v, max) / max) * H;
            return (
              <g>
                <rect x={bx} y={H - h} width={w} height={h} rx="2" fill={fill} />
                {cut && <>
                  <path d={`M${bx - 1} ${12} l${w + 2} -5 M${bx - 1} ${18} l${w + 2} -5`} stroke="var(--surface)" strokeWidth="3" />
                  <text x={bx + w / 2} y={-3} textAnchor="middle" style={{ fontWeight: 700 }}>{fmt(v)}</text>
                </>}
              </g>
            );
          };
          return (
            <g key={d.day}>
              <title>{`${d.day}: +${fmtQty(d.in)} / −${fmtQty(d.out)}`}</title>
              {bar(d.in, x + 2, "var(--in)")}
              {bar(d.out, x + 3 + w, "var(--out)")}
              {(i % 2 === 0 || data.length < 8) && <text x={x + bw / 2} y={H + 14} textAnchor="middle">{d.day.slice(8)}</text>}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

import Link from "next/link";
import { MOVEMENT_LABEL, MOVEMENT_TONE, fmtQty } from "@/lib/format";
import type { StockStatus } from "@/lib/inventory";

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
  const max = Math.max(1, ...data.flatMap((d) => [d.in, d.out]));
  const W = 560, H = 150, pad = 18, bw = (W - pad * 2) / data.length;
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H + 22}`} role="img" aria-label="Entradas y salidas por día" style={{ width: "100%", height: "auto" }}>
      {[0, 0.5, 1].map((t) => <line key={t} x1={pad} x2={W - pad} y1={H - t * H} y2={H - t * H} stroke="var(--line)" strokeWidth="1" />)}
      {data.map((d, i) => {
        const x = pad + i * bw, h1 = (d.in / max) * H, h2 = (d.out / max) * H, w = Math.max(3, bw / 2 - 3);
        return (
          <g key={d.day}>
            <title>{`${d.day}: +${d.in} / −${d.out}`}</title>
            <rect x={x + 2} y={H - h1} width={w} height={h1} rx="2" fill="var(--in)" />
            <rect x={x + 2 + w + 1} y={H - h2} width={w} height={h2} rx="2" fill="var(--out)" />
            {(i % 2 === 0 || data.length < 8) && <text x={x + bw / 2} y={H + 14} textAnchor="middle">{d.day.slice(8)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

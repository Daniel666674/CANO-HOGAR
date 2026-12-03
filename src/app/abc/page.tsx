import { requireAdmin } from "@/lib/session";
import Link from "next/link";
import { abcAnalysis } from "@/lib/inventory";
import { daysAgoISO, int, money, todayISO, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const PERIODS = [["30", "30 días"], ["90", "90 días"], ["180", "6 meses"], ["365", "1 año"]];

export default async function Abc({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const d = PERIODS.some(([k]) => k === one(sp.d)) ? Number(one(sp.d)) : 90;
  const { ranked, unsold, total, days } = await abcAnalysis(daysAgoISO(d - 1), todayISO());
  const by = (c: string) => ranked.filter((r) => r.cls === c);
  const sum = (c: string) => by(c).reduce((s, r) => s + r.revenue, 0);
  const tone: Record<string, string> = { A: "in", B: "low", C: "" };

  return (
    <>
      <PageHead title="Análisis ABC" sub="Clasifica tus productos por ventas: los A son el 80% de tus ingresos, los B el siguiente 15% y los C el resto." />
      <div className="chips">{PERIODS.map(([k, l]) => <Link key={k} className={"chip" + (Number(k) === d ? " on" : "")} href={`/abc?d=${k}`}>{l}</Link>)}</div>
      <div className="stats">
        {["A", "B", "C"].map((c) => (
          <div className="stat" key={c}><span>Clase {c}</span><b>{by(c).length} productos</b><small>{total ? Math.round((sum(c) / total) * 100) : 0}% de las ventas · {money(sum(c))}</small></div>
        ))}
        <div className="stat bad"><span>Sin ventas</span><b>{unsold.length}</b><small>en {days} días</small></div>
      </div>
      <div className="card flush">
        {ranked.length === 0 ? <Empty title="Sin ventas en este periodo">Registra ventas para ver la clasificación.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>#</th><th>Producto</th><th>Clase</th><th className="num">Unid. vendidas</th><th className="num">Ventas</th><th className="num hide-sm">% del total</th><th className="num">Stock</th><th className="num hide-sm">Días de stock</th></tr></thead>
            <tbody>{ranked.map((r, i) => (
              <tr key={r.id}>
                <td className="muted">{i + 1}</td><td><Link className="row" href={`/products/${r.id}`}>{r.name}</Link><div className="muted small">{r.sku}</div></td>
                <td><span className={"pill " + tone[r.cls]}>{r.cls}</span></td><td className="num">{fmtQty(r.units)}</td><td className="num">{money(r.revenue)}</td>
                <td className="num hide-sm">{(r.share * 100).toFixed(1)}%</td><td className="num">{fmtQty(r.qty)}</td>
                <td className="num hide-sm">{r.daysLeft == null ? "—" : r.daysLeft > 365 ? "+365" : r.daysLeft}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      <p className="muted small">«Días de stock» estima cuánto te dura el inventario actual al ritmo de venta del periodo.</p>
    </>
  );
}

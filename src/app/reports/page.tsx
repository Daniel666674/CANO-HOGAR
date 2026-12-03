import { requireAdmin } from "@/lib/session";
import Link from "next/link";
import { listStock, salesSummary, slowMovers, topSold, valuation } from "@/lib/inventory";
import { daysAgoISO, int, money, todayISO, fmtQty } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const PRESETS: [string, string, () => [string, string]][] = [
  ["7d", "7 días", () => [daysAgoISO(6), todayISO()]],
  ["30d", "30 días", () => [daysAgoISO(29), todayISO()]],
  ["month", "Este mes", () => [todayISO().slice(0, 8) + "01", todayISO()]],
  ["90d", "90 días", () => [daysAgoISO(89), todayISO()]],
];

export default async function Reports({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const from = one(sp.from) ?? daysAgoISO(29), to = one(sp.to) ?? todayISO();
  const [sum, top, slow, stock] = await Promise.all([salesSummary(from, to), topSold(from, to, 10), slowMovers(60), listStock()]);
  const val = valuation(stock);
  const totals = val.reduce((a, v) => ({ units: a.units + v.units, cost: a.cost + v.cost, retail: a.retail + v.retail }), { units: 0, cost: 0, retail: 0 });
  const margin = sum.revenue - sum.cogs;
  const maxRev = Math.max(1, ...top.map((t) => t.revenue));
  const slowValue = slow.reduce((s, p) => s + p.qty * p.costCents, 0);

  return (
    <>
      <PageHead title="Reportes" sub={`Del ${from} al ${to}`}>
        <a className="btn ghost" href={`/api/export/movements?from=${from}&to=${to}`}>Exportar movimientos</a>
      </PageHead>

      <div className="chips">
        {PRESETS.map(([k, label, fn]) => { const [f, t] = fn(); return <Link key={k} className={"chip" + (f === from && t === to ? " on" : "")} href={`/reports?from=${f}&to=${t}`}>{label}</Link>; })}
      </div>
      <form className="filters" action="/reports">
        <label>Desde<input type="date" name="from" defaultValue={from} /></label><label>Hasta<input type="date" name="to" defaultValue={to} /></label><button>Aplicar</button>
      </form>

      <div className="stats">
        <div className="stat"><span>Ventas</span><b>{money(sum.revenue)}</b><small>{fmtQty(sum.salesUnits)} unidades</small></div>
        <div className="stat good"><span>Margen bruto</span><b>{money(margin)}</b><small>{sum.revenue > 0 ? `${Math.round((margin / sum.revenue) * 100)}% de las ventas` : "Sin ventas"}</small></div>
        <div className="stat"><span>Compras</span><b>{money(sum.purchaseSpend)}</b><small>{fmtQty(sum.purchaseUnits)} unidades</small></div>
        <div className={"stat" + (sum.lossUnits ? " bad" : "")}><span>Pérdidas y daños</span><b>{money(sum.lossValue)}</b><small>{fmtQty(sum.lossUnits)} unidades en ajustes negativos</small></div>
      </div>

      <div className="grid2" style={{ marginBottom: 16 }}>
        <div className="card flush">
          <div className="card-head"><h2>Más vendidos</h2></div>
          {top.length === 0 ? <Empty title="Sin ventas en este periodo" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Unid.</th><th>Ventas</th></tr></thead>
              <tbody>{top.map((t) => (
                <tr key={t.id}><td><Link className="row" href={`/products/${t.id}`}>{t.name}</Link></td><td className="num">{t.units}</td>
                  <td style={{ minWidth: 150 }}><div className="small">{money(t.revenue)}</div><div className="bar"><i style={{ width: `${(t.revenue / maxRev) * 100}%` }} /></div></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Sin rotación · 60 días</h2><span className="muted small">{slow.length} productos · {money(slowValue)} inmovilizados</span></div>
          {slow.length === 0 ? <Empty title="Todo lo que tienes en stock se ha vendido">Buen ritmo de rotación.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Stock</th><th className="num">Valor</th></tr></thead>
              <tbody>{slow.sort((a, b) => b.qty * b.costCents - a.qty * a.costCents).slice(0, 10).map((p) => <tr key={p.id}><td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link></td><td className="num">{p.qty}</td><td className="num">{money(p.qty * p.costCents)}</td></tr>)}</tbody>
            </table></div>
          )}
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Valoración del inventario por categoría</h2><span className="muted small">Hoy</span></div>
        {val.length === 0 ? <Empty title="Sin inventario" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Categoría</th><th className="num">Productos</th><th className="num">Unidades</th><th className="num">Valor a costo</th><th className="num">Valor de venta</th></tr></thead>
            <tbody>{val.map((v) => <tr key={v.category}><td>{v.category}</td><td className="num">{v.products}</td><td className="num">{fmtQty(v.units)}</td><td className="num">{money(v.cost)}</td><td className="num">{money(v.retail)}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{val.reduce((s, v) => s + v.products, 0)}</td><td className="num">{fmtQty(totals.units)}</td><td className="num">{money(totals.cost)}</td><td className="num">{money(totals.retail)}</td></tr></tfoot>
          </table></div>
        )}
      </div>
    </>
  );
}

import Link from "next/link";
import { dailySeries, listStock, movementsPage, salesSummary, stockStatus } from "@/lib/inventory";
import { dateTime, int, money, todayISO } from "@/lib/format";
import { Empty, FlowChart, PageHead, Qty, StockPill, TypePill } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const monthStart = todayISO().slice(0, 8) + "01";
  const [stock, series, recent, month] = await Promise.all([
    listStock(), dailySeries(14), movementsPage({ pageSize: 8 }), salesSummary(monthStart, todayISO()),
  ]);
  const active = stock.filter((p) => p.active);
  const units = active.reduce((s, p) => s + p.qty, 0);
  const cost = active.reduce((s, p) => s + p.qty * p.costCents, 0);
  const retail = active.reduce((s, p) => s + p.qty * p.priceCents, 0);
  const alerts = active.filter((p) => stockStatus(p) !== "ok").sort((a, b) => a.qty - b.qty);
  const out = alerts.filter((p) => p.qty <= 0).length;
  const margin = month.revenue - month.cogs;

  return (
    <>
      <PageHead title="Resumen" sub="Estado del inventario hoy">
        <Link className="btn" href="/movements">Registrar movimiento</Link>
        <Link className="btn ghost" href="/products/new">Nuevo producto</Link>
      </PageHead>

      <div className="stats">
        <div className="stat"><span>Productos activos</span><b>{int(active.length)}</b><small>{int(units)} unidades</small></div>
        <div className="stat"><span>Valor a costo</span><b>{money(cost)}</b><small>Venta potencial {money(retail)}</small></div>
        <div className={"stat" + (alerts.length ? " warn" : " good")}><span>Por reponer</span><b>{alerts.length}</b><small>{out} agotados</small></div>
        <div className="stat"><span>Ventas del mes</span><b>{money(month.revenue)}</b><small>Margen {money(margin)}{month.revenue > 0 ? ` (${Math.round((margin / month.revenue) * 100)}%)` : ""}</small></div>
      </div>

      <div className="grid2">
        <div className="card">
          <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 8 }}>
            <h2>Entradas y salidas · 14 días</h2>
            <span className="legend"><span><i style={{ background: "var(--in)" }} />Entradas</span><span><i style={{ background: "var(--out)" }} />Salidas</span></span>
          </div>
          <FlowChart data={series} />
        </div>

        <div className="card flush">
          <div className="card-head"><h2>Por reponer</h2><Link className="small" href="/products?f=low">Ver todos</Link></div>
          {alerts.length === 0 ? <Empty title="Todo en orden">Ningún producto bajo su mínimo.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Stock</th><th className="num">Mín.</th><th /></tr></thead>
              <tbody>{alerts.slice(0, 7).map((p) => (
                <tr key={p.id}><td><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.supplierName ? ` · ${p.supplierName}` : ""}</div></td>
                  <td className="num">{p.qty}</td><td className="num">{p.reorderPoint}</td><td><StockPill status={stockStatus(p)} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>

      <div className="card flush" style={{ marginTop: 16 }}>
        <div className="card-head"><h2>Últimos movimientos</h2><Link className="small" href="/movements">Ver historial</Link></div>
        {recent.rows.length === 0 ? <Empty title="Aún no hay movimientos">Registra una compra para cargar stock.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th className="num">Cant.</th><th>Sede</th></tr></thead>
            <tbody>{recent.rows.map((m) => (
              <tr key={m.id}><td>{dateTime(m.createdAt)}</td><td><Link className="row" href={`/products/${m.productId}`}>{m.product}</Link></td>
                <td><TypePill type={m.type} /></td><td className="num"><Qty n={m.qtyChange} /></td><td>{m.location}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

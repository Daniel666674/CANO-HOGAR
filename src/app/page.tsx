import { unitShort } from "@/lib/units";
import Link from "next/link";
import { dailySeries, listStock, movementsPage, salesSummary, stockStatus } from "@/lib/inventory";
import { dateTime, int, money, todayISO, fmtQty } from "@/lib/format";
import { Empty, Flash, FlowChart, PageHead, Qty, StockPill, TypePill } from "@/components/ui";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { one, type SP } from "@/lib/params";
import { listOrders, orderLabel, salesOverview } from "@/lib/sales";
import { listShipments } from "@/lib/imports";

export const dynamic = "force-dynamic";

export default async function Dashboard({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const me = await currentUser();
  const fin = seesFinance(me);
  const monthStart = todayISO().slice(0, 8) + "01";
  const [stock, series, recent, month, ov, pending, ships] = await Promise.all([
    listStock(), dailySeries(14), movementsPage({ pageSize: 8 }), salesSummary(monthStart, todayISO()), salesOverview(),
    listOrders({ status: "confirmed", limit: 6 }), listShipments({ status: "open" }),
  ]);
  const docsDue = ships.filter((s) => s.clock.state === "late" || s.clock.state === "soon");
  const active = stock.filter((p) => p.active);
  const cost = active.reduce((s, p) => s + p.qty * p.costCents, 0);
  const retail = active.reduce((s, p) => s + p.qty * p.priceCents, 0);
  const alerts = active.filter((p) => stockStatus(p) !== "ok").sort((a, b) => a.qty - b.qty);
  const out = alerts.filter((p) => p.qty <= 0).length;
  const margin = month.revenue - month.cogs;
  const inQty = series.reduce((s, d) => s + d.in, 0), outQty = series.reduce((s, d) => s + d.out, 0);

  return (
    <>
      <PageHead title={`Hola, ${me?.name.split(" ")[0] ?? ""}`} sub="Estado del inventario hoy">
        <Link className="btn" href="/orders/new">Nuevo pedido</Link>
        <Link className="btn ghost" href="/movements">Registrar movimiento</Link>
      </PageHead>

      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <Link href="/orders" className={"stat link" + (ov.pending ? " warn" : " good")}><span>Pedidos por despachar</span><b>{ov.pending}</b><small>{ov.pending ? "Mercancía apartada esperando salir" : "Nada pendiente"}</small></Link>
        {fin && <Link href="/receivables" className="stat link"><span>Por cobrar</span><b>{money(ov.open)}</b><small>Cartera total</small></Link>}
        {fin && <Link href="/receivables" className={"stat link" + (ov.overdue ? " bad" : " good")}><span>Vencido</span><b>{money(ov.overdue)}</b><small>{ov.overdue_docs} remisiones vencidas</small></Link>}
        <Link href="/imports" className={"stat link" + (docsDue.length ? " bad" : "")}><span>Contenedores abiertos</span><b>{ships.length}</b><small>{docsDue.length ? `${docsDue.length} con documentos por vencer` : `${ships.filter((s) => s.status === "port").length} en puerto`}</small></Link>
      </div>
      {docsDue.length > 0 && (
        <div className="flash error">{docsDue.map((s, i) => <span key={s.id}>{i > 0 && " · "}<Link href={`/imports/${s.id}`}><b>{s.container}</b></Link>: {s.clock.label}</span>)}. <Link href="/alerts">Ver todas las alertas</Link></div>
      )}
      {pending.length > 0 && (
        <div className="card flush">
          <div className="card-head"><h2>Por despachar</h2><Link className="small" href="/orders">Ver todos</Link></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Pedido</th><th>Cliente</th><th className="hide-sm">Bodega</th><th className="hide-sm">Creado</th></tr></thead>
            <tbody>{pending.map((o) => (
              <tr key={o.id}><td><Link className="row" href={`/orders/${o.id}`}>{orderLabel(o.id)}</Link></td><td>{o.customer}<div className="muted small">{o.lines} productos</div></td>
                <td className="hide-sm">{o.location}</td><td className="hide-sm">{dateTime(o.createdAt)}</td></tr>
            ))}</tbody>
          </table></div>
        </div>
      )}
      <div className="stats">
        <div className="stat"><span>Productos activos</span><b>{int(active.length)}</b><small>{int(active.filter((p) => p.qty > 0).length)} con existencias</small></div>
        {fin ? <div className="stat"><span>Valor a costo</span><b>{money(cost)}</b><small>Venta potencial {money(retail)}</small></div>
          : <div className="stat"><span>Entradas · 14 días</span><b>{fmtQty(inQty)}</b><small>suma de metros, kilos y unidades</small></div>}
        <div className={"stat" + (alerts.length ? " warn" : " good")}><span>Por reponer</span><b>{alerts.length}</b><small>{out} agotados</small></div>
        {fin ? <div className="stat"><span>Ventas del mes</span><b>{money(month.revenue)}</b><small>Margen {money(margin)}{month.revenue > 0 ? ` (${Math.round((margin / month.revenue) * 100)}%)` : ""}</small></div>
          : <div className="stat"><span>Salidas · 14 días</span><b>{fmtQty(outQty)}</b><small>suma de metros, kilos y unidades</small></div>}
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
                  <td className="num">{fmtQty(p.qty)} {unitShort(p.unit)}</td><td className="num">{fmtQty(p.reorderPoint)}</td><td><StockPill status={stockStatus(p)} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>

      <div className="card flush" style={{ marginTop: 16 }}>
        <div className="card-head"><h2>Últimos movimientos</h2><Link className="small" href="/movements">Ver historial</Link></div>
        {recent.rows.length === 0 ? <Empty title="Aún no hay movimientos">Registra una compra para cargar stock.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Fecha</th><th>Producto</th><th>Tipo</th><th className="num">Cant.</th><th>Bodega</th></tr></thead>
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

import { unitShort } from "@/lib/units";
import Link from "next/link";
import { dailySeries, listStock, movementsPage, salesSummary } from "@/lib/inventory";
import { dateTime, int, money, todayISO, fmtQty } from "@/lib/format";
import { Empty, Flash, FlowChart, MoveTags, PageHead, Qty, TypePill } from "@/components/ui";
import { currentUser, seesFinance, requireUser } from "@/lib/session";
import { one, type SP } from "@/lib/params";
import { listOrders, orderLabel, salesBySeller, salesOverview } from "@/lib/sales";
import { OrderStatusPill } from "@/components/sales-ui";
import { listShipments } from "@/lib/imports";
import { pendingAdjustments, warehouseHealth } from "@/lib/control";
import { cycleSchedule } from "@/lib/counts";
import { replenishment } from "@/lib/replenish";

export const dynamic = "force-dynamic";

export default async function Dashboard({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const me = await currentUser();
  const fin = seesFinance(me);
  const monthStart = todayISO().slice(0, 8) + "01";
  if (me?.role === "vendedor") return <SellerHome id={me.id} name={me.name} monthStart={monthStart} error={one(sp.error)} />;
  const [stock, series, recent, month, ov, pending, ships, health, adjWaiting, cycle] = await Promise.all([
    listStock(), dailySeries(14), movementsPage({ pageSize: 8 }), salesSummary(monthStart, todayISO()), salesOverview(),
    listOrders({ status: "confirmed", limit: 6 }), listShipments({ status: "open" }), warehouseHealth(), pendingAdjustments(), cycleSchedule(),
  ]);
  const toOrder = (await replenishment()).filter((p) => p.suggest > 0)
    .sort((a, b) => (a.state === "urgent" ? 0 : 1) - (b.state === "urgent" ? 0 : 1) || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
  const cycleLate = cycle.filter((r) => r.state === "late").length;
  const docsDue = ships.filter((s) => s.clock.state === "late" || s.clock.state === "soon");
  const active = stock.filter((p) => p.active);
  const cost = active.reduce((s, p) => s + p.qty * p.costCents, 0);
  const retail = active.reduce((s, p) => s + p.qty * p.priceCents, 0);
  const alerts = toOrder;
  const out = toOrder.filter((p) => p.state === "urgent").length;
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
        <Link href="/reorder" className={"stat link" + (out ? " bad" : alerts.length ? " warn" : " good")}><span>Por reponer</span><b>{alerts.length}</b><small>{out ? `${out} urgentes: se agotan antes del próximo pedido` : "ninguno urgente"}</small></Link>
        {fin ? <div className="stat"><span>Ventas del mes</span><b>{money(month.revenue)}</b><small>Margen {money(margin)}{month.revenue > 0 ? ` (${Math.round((margin / month.revenue) * 100)}%)` : ""}</small></div>
          : <div className="stat"><span>Salidas · 14 días</span><b>{fmtQty(outQty)}</b><small>suma de metros, kilos y unidades</small></div>}
      </div>

      <div className="card">
        <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 10 }}>
          <h2>Salud de la bodega</h2>
          {fin && adjWaiting > 0 && <Link className="small" href="/adjustments">{adjWaiting} {adjWaiting === 1 ? "ajuste espera" : "ajustes esperan"} tu aprobación</Link>}
        </div>
        <div className="stats" style={{ marginBottom: 0 }}>
          {fin && <div className="stat" title="Cuántas veces al año se vende el inventario completo, al ritmo de los últimos 90 días"><span>Rotación</span><b>{health.turnover == null ? "—" : `${health.turnover.toFixed(1)}×`}</b><small>veces al año</small></div>}
          {fin && <div className={"stat" + (health.daysOfStock != null && health.daysOfStock > 180 ? " warn" : "")} title="Cuántos días dura lo que hay, vendiendo como en los últimos 90 días"><span>Días de inventario</span><b>{health.daysOfStock == null ? "—" : int(health.daysOfStock)}</b><small>{health.daysOfStock == null ? "sin ventas en 90 días" : "al ritmo de venta actual"}</small></div>}
          <Link href="/count" className={"stat link" + (health.accuracy == null ? (cycleLate ? " warn" : "") : health.accuracy >= 97 ? " good" : health.accuracy >= 90 ? " warn" : " bad")}><span>Exactitud del inventario</span><b>{health.accuracy == null ? "—" : `${Math.round(health.accuracy)}%`}</b><small>{health.accuracy == null ? "sin conteos en 90 días" : `${health.accuracyCounts} conteos en 90 días`}{cycleLate ? ` · ${cycleLate} por contar` : ""}</small></Link>
          <Link href="/adjustments" className={"stat link" + (health.lossUnits > 0 ? " warn" : " good")}><span>Merma del mes</span><b>{fin ? money(health.lossValue) : fmtQty(health.lossUnits)}</b><small>{fin ? `${fmtQty(health.lossUnits)} unidades dadas de baja` : "unidades dadas de baja"}</small></Link>
          {fin && <Link href="/reports" className={"stat link" + (health.deadCount ? " warn" : " good")} title="Productos con stock, sin ninguna venta en 90 días (y con más de 90 días en el sistema)"><span>Stock muerto</span><b>{money(health.deadValue)}</b><small>{health.deadCount} productos sin venta en 90 días</small></Link>}
        </div>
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
          <div className="card-head"><h2>Por reponer</h2><Link className="small" href="/reorder">Ver todos</Link></div>
          {alerts.length === 0 ? <Empty title="Todo en orden">Con lo que hay y lo que viene alcanza hasta el próximo pedido.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Disponible</th><th>Se agota</th><th className="num">Pedir</th></tr></thead>
              <tbody>{alerts.slice(0, 7).map((p) => (
                <tr key={p.id}><td className="prod"><Link className="row" href={`/products/${p.id}`}>{p.name}</Link><div className="muted small">{p.sku}{p.supplierName ? ` · ${p.supplierName}` : ""}</div></td>
                  <td className="num">{fmtQty(p.available)} {unitShort(p.unit)}</td>
                  <td>{p.daysLeft == null ? <span className="muted">—</span> : <span className={"pill " + (p.state === "urgent" ? "out" : "low")}>{p.daysLeft === 0 ? "Agotado" : `${p.daysLeft} días`}</span>}</td>
                  <td className="num"><b>{fmtQty(p.suggest)}</b></td></tr>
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
                <td><TypePill type={m.type} /><MoveTags m={m} /></td><td className="num"><Qty n={m.qtyChange} /></td><td>{m.location}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

/** A salesperson's home: their orders and their month. */
async function SellerHome({ id, name, monthStart, error }: { id: number; name: string; monthStart: string; error?: string }) {
  const [mine, month] = await Promise.all([listOrders({ createdBy: id, limit: 12 }), salesBySeller(monthStart, todayISO())]);
  const m = month.find((r) => r.user_id === id);
  const waiting = mine.filter((o) => o.status === "confirmed");
  return (
    <>
      <PageHead title={`Hola, ${name.split(" ")[0]}`} sub="Tus pedidos y tus ventas del mes">
        <Link className="btn" href="/orders/new">Nuevo pedido</Link>
      </PageHead>
      <Flash error={error} />
      <div className="stats">
        <div className="stat"><span>Vendido este mes</span><b>{money(m?.total ?? 0)}</b><small>{m ? `${m.orders} despachos · ${m.customers} clientes` : "todavía nada despachado"}</small></div>
        <div className={"stat" + (waiting.length ? " warn" : "")}><span>Por despachar</span><b>{waiting.length}</b><small>bodega los despacha</small></div>
      </div>
      <div className="quick" style={{ marginBottom: 16 }}>
        <Link className="btn ghost" href="/customers">Clientes</Link><Link className="btn ghost" href="/products">Catálogo y disponible</Link><Link className="btn ghost" href="/scan">Escáner</Link>
      </div>
      <div className="card flush">
        <div className="card-head"><h2>Tus últimos pedidos</h2><Link className="small" href="/orders?s=all">Ver todos</Link></div>
        {mine.length === 0 ? <Empty title="Todavía no tienes pedidos">Crea uno con «Nuevo pedido».</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Pedido</th><th>Cliente</th><th>Estado</th><th className="num">Total</th></tr></thead>
            <tbody>{mine.map((o) => <tr key={o.id}><td><Link className="row" href={`/orders/${o.id}`}>{orderLabel(o.id)}</Link><div className="muted small">{dateTime(o.createdAt)}</div></td><td>{o.customer}</td><td><OrderStatusPill status={o.status} /></td><td className="num">{money(o.totalCents)}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

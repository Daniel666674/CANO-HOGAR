import Link from "next/link";
import { pendingRequests } from "@/lib/portal";
import { isWarehouse, seesFinance, seesPrices, requireUser } from "@/lib/session";
import { listOrders, orderLabel, remisionLabel } from "@/lib/sales";
import { dateTime, money } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { OrderStatusPill, shortDate } from "@/components/sales-ui";

export const dynamic = "force-dynamic";

const TABS = [["confirmed", "Por despachar"], ["dispatched", "Despachados"], ["cancelled", "Anulados"], ["all", "Todos"]] as const;

export default async function Orders({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const storeN = await pendingRequests();
  const sp = await searchParams;
  const fin = seesFinance(me), prices = seesPrices(me), wh = isWarehouse(me);
  const tab = TABS.find(([k]) => k === one(sp.s))?.[0] ?? "confirmed";
  const q = one(sp.q)?.trim();
  // Salespeople see their own orders; a user limited to one warehouse sees that warehouse's.
  const rows = await listOrders({ status: tab === "all" ? undefined : tab, q, createdBy: me.role === "vendedor" ? me.id : undefined, locationId: me.locationId });
  const pick = tab === "confirmed" && wh && rows.length > 0;

  return (
    <>
      <PageHead title="Pedidos" sub="Un pedido aparta la mercancía. Al despacharlo sale de la bodega, se numera la remisión y empieza a correr el plazo de pago.">
        <Link className="btn ghost" href="/orders/tienda">Tienda en línea{storeN ? ` (${storeN})` : ""}</Link>
        <Link className="btn" href="/orders/new">Nuevo pedido</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {storeN > 0 && <Link className="flash ok store-alert" href="/orders/tienda">🛒 {storeN} pedido{storeN === 1 ? "" : "s"} de la tienda en línea por revisar →</Link>}
      <div className="chips">
        {TABS.map(([k, label]) => <Link key={k} className={"chip" + (tab === k ? " on" : "")} href={`/orders?s=${k}${q ? `&q=${encodeURIComponent(q)}` : ""}`}>{label}</Link>)}
      </div>
      <form className="filters" action="/orders">
        <input type="hidden" name="s" value={tab} />
        <label className="grow">Buscar<input type="search" name="q" defaultValue={q} placeholder="Cliente, PED-, REM-, orden de compra o factura" /></label>
        <button>Buscar</button>
      </form>
      <form className="card flush" action="/picking">
        {pick && <div className="card-head"><h2>{rows.length} por despachar</h2><button className="ghost sm">Alistar seleccionados</button></div>}
        {rows.length === 0 ? <Empty title={tab === "confirmed" ? "No hay pedidos por despachar" : "Sin resultados"}>{tab === "confirmed" ? "Crea uno con «Nuevo pedido»." : "Prueba con otra búsqueda."}</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr>{pick && <th style={{ width: 34 }}><span className="sr-only">Alistar</span></th>}<th>Pedido</th><th>Cliente</th><th>Estado</th><th className="hide-sm">Bodega</th><th className="num hide-sm">Líneas</th>
              <th>{tab === "confirmed" ? "Creado" : "Remisión"}</th>{prices && <th className="num">Total</th>}{fin && <th className="num hide-sm">Saldo</th>}</tr></thead>
            <tbody>{rows.map((o) => {
              const bal = o.status === "dispatched" ? o.totalCents - o.paidCents : 0;
              return (
                <tr key={o.id}>
                  {pick && <td><input type="checkbox" name="o" value={o.id} defaultChecked aria-label={`Alistar ${orderLabel(o.id)}`} /></td>}
                  <td><Link className="row" href={`/orders/${o.id}`}>{orderLabel(o.id)}</Link>{o.parentOrderId && <span className="tag warn">Saldo</span>}{o.customerRef && <div className="muted small">OC {o.customerRef}</div>}{me.role === "admin" && o.createdByName && <div className="muted small">{o.createdByName}</div>}</td>
                  <td><Link href={`/customers/${o.customerId}`}>{o.customer}</Link>{o.city && <div className="muted small">{o.city}</div>}</td>
                  <td><OrderStatusPill status={o.status} /></td>
                  <td className="hide-sm">{o.location}</td>
                  <td className="num hide-sm">{o.lines}</td>
                  <td>{o.status === "confirmed" ? dateTime(o.createdAt) : <>{remisionLabel(o.remisionNumber)}{o.invoiceNumber && <div className="muted small">FE {o.invoiceNumber}</div>}{o.dueDate && o.status === "dispatched" && <div className="muted small">Vence {shortDate(o.dueDate)}</div>}</>}</td>
                  {prices && <td className="num">{money(o.totalCents)}</td>}
                  {fin && <td className="num hide-sm">{o.status !== "dispatched" ? "—" : bal > 0 ? money(bal) : <span className="pill ok">Pagado</span>}</td>}
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </form>
    </>
  );
}

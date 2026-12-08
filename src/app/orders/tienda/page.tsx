import Link from "next/link";
import { redirect } from "next/navigation";
import { listLocations, defaultLocationId } from "@/lib/inventory";
import { InventoryError } from "@/lib/errors";
import { myLocations, requireUser, seesFinance, seesPrices } from "@/lib/session";
import { approveRequest, listRequests, rejectRequest, type PortalLine } from "@/lib/portal";
import { orderLabel } from "@/lib/sales";
import { dateTime, money, fmtQty } from "@/lib/format";
import { msg, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function approve(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  let orderId = 0;
  try {
    orderId = await approveRequest(id, me, Number(formData.get("locationId")), formData.get("overrideCredit") === "1");
  } catch (e) { if (e instanceof InventoryError) redirect(msg("/orders/tienda", "error", e.message)); throw e; }
  redirect(msg(`/orders/${orderId}`, "ok", `Solicitud aprobada: quedó como ${orderLabel(orderId)} y la mercancía está apartada. El cliente la ve confirmada en su tienda.`));
}

async function reject(formData: FormData) {
  "use server";
  const me = await requireUser();
  try { await rejectRequest(Number(formData.get("id")), me.id, String(formData.get("reason") ?? "")); }
  catch (e) { if (e instanceof InventoryError) redirect(msg("/orders/tienda", "error", e.message)); throw e; }
  redirect(msg("/orders/tienda", "ok", "Solicitud rechazada. El cliente ve el motivo en su tienda."));
}

export default async function StoreRequests({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  const all = one(sp.ver) === "todas";
  const mine = me.role === "vendedor" && one(sp.de) !== "todos";
  const [rows, locs, def] = await Promise.all([listRequests(all ? "todas" : "nueva", mine ? me.id : undefined), listLocations(), defaultLocationId()]);
  const places = myLocations(me, locs);
  const prices = seesPrices(me), fin = seesFinance(me);
  return (
    <>
      <PageHead title="Pedidos de la tienda en línea" sub="Lo que los clientes piden desde su enlace. Al aprobar, se crea el pedido y se aparta la mercancía; al rechazar, el cliente ve el motivo.">
        <Link className="btn ghost" href="/orders">← Pedidos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="chips">
        <Link className={"chip" + (!all ? " on" : "")} href={`/orders/tienda${mine ? "" : "?de=todos"}`}>Por revisar</Link>
        <Link className={"chip" + (all ? " on" : "")} href={`/orders/tienda?ver=todas${mine ? "" : "&de=todos"}`}>Historial</Link>
        {me.role === "vendedor" && <Link className={"chip" + (!mine ? " on" : "")} href={mine ? "/orders/tienda?de=todos" : "/orders/tienda"}>{mine ? "Ver de todos los clientes" : "Solo mis clientes"}</Link>}
      </div>
      {rows.length === 0 ? (
        <div className="card"><Empty title={all ? "Aún no hay pedidos de la tienda" : "Nada por revisar"}>Envía el enlace de la tienda a tus clientes desde su ficha (Clientes → cliente → Tienda en línea).</Empty></div>
      ) : rows.map((r) => {
        const lines = r.lines as PortalLine[];
        return (
          <div className="card flush" key={r.id}>
            <div className="card-head">
              <h2><Link href={`/customers/${r.customerId}`}>{r.customer}</Link>{r.city ? <span className="muted small"> · {r.city}</span> : null}</h2>
              <span className={"pill " + (r.status === "nueva" ? "warn" : r.status === "aprobada" ? "in" : "out")}>{r.status === "nueva" ? "Por revisar" : r.status === "aprobada" ? "Aprobada" : "Rechazada"}</span>
            </div>
            <div className="pad small muted">Enviado {dateTime(r.createdAt)}{r.customerRef ? ` · OC del cliente ${r.customerRef}` : ""}{r.decidedBy ? ` · revisó ${r.decidedBy}` : ""}{r.orderId ? <> · <Link href={`/orders/${r.orderId}`}>{orderLabel(r.orderId)}</Link></> : null}{r.reason ? ` · motivo: ${r.reason}` : ""}</div>
            {r.note && <div className="pad small">📝 {r.note}</div>}
            <div className="table-wrap"><table>
              <thead><tr><th>Producto</th><th className="num">Cantidad</th>{prices && <th className="num">Precio</th>}{prices && <th className="num">Subtotal</th>}</tr></thead>
              <tbody>{lines.map((l) => (
                <tr key={l.productId}><td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                  <td className="num">{fmtQty(l.qty)} {l.unit}</td>
                  {prices && <td className="num">{money(l.unitPriceCents)}</td>}
                  {prices && <td className="num">{money(Math.round(l.qty * l.unitPriceCents))}</td>}</tr>
              ))}</tbody>
              {prices && <tfoot><tr><td colSpan={3}><b>Total</b></td><td className="num"><b>{money(r.totalCents)}</b></td></tr></tfoot>}
            </table></div>
            {r.status === "nueva" && (
              <div className="pad req-actions">
                <form action={approve} className="fields inline">
                  <input type="hidden" name="id" value={r.id} />
                  {places.length > 1 ? (
                    <label>Despachar desde<select name="locationId" defaultValue={me.locationId ?? def}>{places.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
                  ) : <input type="hidden" name="locationId" value={places[0]?.id ?? def} />}
                  {fin && <label className="check"><input type="checkbox" name="overrideCredit" value="1" /> Autorizar aunque supere el cupo</label>}
                  <button>Aprobar y crear pedido</button>
                </form>
                <details>
                  <summary className="small">Rechazar</summary>
                  <form action={reject} className="fields inline">
                    <input type="hidden" name="id" value={r.id} />
                    <label className="grow">Motivo (lo verá el cliente)<input name="reason" required maxLength={300} placeholder="Sin existencias de la sábana king; te llamamos para reemplazarla" /></label>
                    <button className="danger">Rechazar</button>
                  </form>
                </details>
              </div>
            )}
          </div>
        );
      })}
      {!fin && <p className="small muted">Al aprobar, el pedido queda con los precios actuales de la lista del cliente.</p>}
    </>
  );
}

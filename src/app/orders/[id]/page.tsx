import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, requireAdmin, requireUser, seesFinance } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { availability, cancelOrder, dispatchOrder, getOrder, orderLabel, remisionLabel, setInvoiceNumber, voidDispatch, PAYMENT_METHOD_LABEL } from "@/lib/sales";
import { parseAmount } from "@/lib/csv";
import { dateTime, fmtQty, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { OrderStatusPill, shortDate } from "@/components/sales-ui";
import { ShareDoc, type ShareVariant } from "@/components/ShareDoc";
import { docUrl, greeting, waPhone } from "@/lib/whatsapp";

export const dynamic = "force-dynamic";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim() || null;

async function run(back: string, ok: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", ok));
}

async function dispatch(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  const freight = seesFinance(me) && str(formData, "freight") ? parseAmount(str(formData, "freight")!) : NaN;
  let n = 0;
  try {
    n = await dispatchOrder({
      orderId: id, userId: me.id, vehicle: str(formData, "vehicle"), driver: str(formData, "driver"),
      invoiceNumber: seesFinance(me) ? str(formData, "invoiceNumber") : null,
      docType: seesFinance(me) && str(formData, "invoiceNumber") ? "factura" : "remision",
      freightCents: Number.isFinite(freight) && freight > 0 ? Math.round(freight * 100) : null,
    });
  } catch (e) { if (e instanceof InventoryError) redirect(msg(`/orders/${id}`, "error", e.message)); throw e; }
  redirect(msg(`/orders/${id}`, "ok", `Despachado con ${remisionLabel(n)}. Ya puedes imprimir la remisión.`));
}

async function cancel(formData: FormData) {
  "use server";
  const me = await requireUser();
  const id = Number(formData.get("id"));
  await run(`/orders/${id}`, "Pedido anulado. La mercancía apartada quedó libre.", () => cancelOrder(id, me.id, str(formData, "reason")));
}

async function voidIt(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  await run(`/orders/${id}`, "Despacho anulado: la mercancía volvió a la bodega y los pagos aplicados quedaron como saldo a favor.", () => voidDispatch(id, me.id, str(formData, "reason") ?? ""));
}

async function invoice(formData: FormData) {
  "use server";
  await requireAdmin();
  const id = Number(formData.get("id"));
  await run(`/orders/${id}`, "Número de factura guardado.", () => setInvoiceNumber(id, str(formData, "invoiceNumber")));
}

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = Number(raw);
  if (!Number.isInteger(id)) notFound();
  const o = await getOrder(id);
  if (!o) notFound();
  const fin = seesFinance(await currentUser());
  const avail = o.status === "confirmed" ? await availability(o.id) : null;
  const short = avail ? o.lines.filter((l) => l.qty > (avail.get(l.productId)?.[o.locationId] ?? 0)) : [];
  const kind = o.status === "dispatched" ? "rem" as const : o.status === "confirmed" ? "ped" as const : null;
  const docName = kind === "rem" ? remisionLabel(o.remisionNumber) : orderLabel(o.id);
  const share: ShareVariant[] = [];
  if (kind) {
    for (const p of fin ? [1, 0] as const : [0] as const) {
      const url = await docUrl({ t: kind, id: o.id, p });
      const n = `${o.lines.length} ${o.lines.length === 1 ? "producto" : "productos"}`;
      share.push({
        label: p ? "Con precios" : "Sin precios", url,
        message: kind === "rem"
          ? `${greeting(o.customer)} Le compartimos la remisión ${docName} de su pedido (${n}). Puede verla o descargarla aquí: ${url}`
          : `${greeting(o.customer)} Le confirmamos su pedido ${docName} (${n}${p ? `, total ${money(o.totalCents)}` : ""}). Puede verlo aquí: ${url}`,
      });
    }
  }
  const overdueDays = o.status === "dispatched" && o.dueDate && o.balanceCents > 0
    ? Math.max(0, Math.round((Date.now() - new Date(o.dueDate + "T05:00:00Z").getTime()) / 864e5)) : 0;

  return (
    <>
      <PageHead title={`${orderLabel(o.id)} · ${o.customer.name}`} sub={[o.location.name, o.customerRef && `OC ${o.customerRef}`, `Creado ${dateTime(o.createdAt)}${o.createdByName ? ` por ${o.createdByName}` : ""}`].filter(Boolean).join(" · ")}>
        <OrderStatusPill status={o.status} />
        {o.status === "dispatched" && <Link className="btn" href={`/orders/${o.id}/remision`}>Imprimir {remisionLabel(o.remisionNumber)}</Link>}
        <Link className="btn ghost" href="/orders">← Pedidos</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      {fin && o.status === "dispatched" && (
        <div className="stats">
          <div className="stat"><span>Total</span><b>{money(o.totalCents)}</b><small>{o.docType === "factura" ? `Factura ${o.invoiceNumber ?? ""}` : "Remisión"}</small></div>
          <div className="stat good"><span>Pagado</span><b>{money(o.paidCents)}</b></div>
          <div className={"stat" + (o.balanceCents > 0 ? (overdueDays > 0 ? " bad" : " warn") : " good")}><span>Saldo</span><b>{money(o.balanceCents)}</b><small>{o.balanceCents <= 0 ? "Pagada" : overdueDays > 0 ? `Vencida hace ${overdueDays} días` : `Vence ${shortDate(o.dueDate)}`}</small></div>
        </div>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Productos</h2><Link className="small" href={`/customers/${o.customerId}`}>Ver cliente</Link></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Producto</th><th className="num">Cantidad</th>{avail && <th className="num">Disponible</th>}{fin && <><th className="num">Precio</th><th className="num">Subtotal</th></>}</tr></thead>
          <tbody>{o.lines.map((l) => {
            const a = avail ? avail.get(l.productId)?.[o.locationId] ?? 0 : null;
            return (
              <tr key={l.id}>
                <td><Link className="row" href={`/products/${l.productId}`}>{l.name}</Link><div className="muted small">{l.sku}</div></td>
                <td className="num">{fmtQty(l.qty)} {unitShort(l.unit)}</td>
                {avail && <td className="num">{a! < l.qty ? <span className="pill out">{fmtQty(a!)} · faltan {fmtQty(l.qty - a!)}</span> : fmtQty(a!)}</td>}
                {fin && <><td className="num">{money(l.unitPriceCents)}</td><td className="num">{money(Math.round(l.qty * l.unitPriceCents))}</td></>}
              </tr>
            );
          })}</tbody>
          {fin && <tfoot><tr><td colSpan={avail ? 4 : 3} className="num"><b>Total</b></td><td className="num"><b>{money(o.totalCents)}</b></td></tr></tfoot>}
        </table></div>
        {o.notes && <p style={{ padding: "0 16px 14px" }}><b>Notas:</b> {o.notes}</p>}
      </div>

      {kind && (
        <div className="card">
          <h2>Enviar {kind === "rem" ? "la remisión" : "el pedido"} al cliente</h2>
          <p className="muted small">Se envía como PDF por WhatsApp. El enlace funciona 90 días y solo abre este documento.</p>
          <ShareDoc variants={share} phone={waPhone(o.customer.phone)} fileName={`${docName}.pdf`} />
        </div>
      )}

      {o.status === "confirmed" && (
        <div className="grid2">
          <div className="card">
            <h2>Despachar</h2>
            {short.length > 0 ? (
              <p className="flash error">No hay existencias suficientes en {o.location.name} para {short.map((l) => l.name).join(", ")}. Registra la entrada o un traslado antes de despachar.</p>
            ) : <p className="muted small">Al despachar, la mercancía sale de {o.location.name}, se asigna el número de remisión y empieza el plazo de {o.customer.creditDays} días para el pago.</p>}
            <form action={dispatch} className="fields">
              <input type="hidden" name="id" value={o.id} />
              <label>Vehículo / placa<input name="vehicle" placeholder="Opcional" /></label>
              <label>Conductor o transportadora<input name="driver" placeholder="Opcional" /></label>
              {fin && <label>Flete (COP)<input name="freight" inputMode="numeric" placeholder="Opcional" /></label>}
              {fin && <label>N.º factura electrónica<input name="invoiceNumber" placeholder="Si se factura, ej. FE-1234" /></label>}
              <button disabled={short.length > 0}>Despachar y generar remisión</button>
            </form>
          </div>
          <div className="card">
            <h2>Anular pedido</h2>
            <p className="muted small">La mercancía apartada queda libre. No afecta el inventario.</p>
            <form action={cancel} className="fields">
              <input type="hidden" name="id" value={o.id} />
              <label>Motivo<input name="reason" placeholder="Opcional" /></label>
              <button className="danger">Anular pedido</button>
            </form>
          </div>
        </div>
      )}

      {o.status === "dispatched" && (
        <div className="grid2">
          <div className="card">
            <h2>Despacho</h2>
            <dl className="kv">
              <dt>Remisión</dt><dd>{remisionLabel(o.remisionNumber)}</dd>
              <dt>Fecha</dt><dd>{o.dispatchedAt ? dateTime(o.dispatchedAt) : "—"}{o.dispatchedByName ? ` · ${o.dispatchedByName}` : ""}</dd>
              <dt>Vehículo</dt><dd>{o.vehicle ?? "—"}</dd>
              <dt>Conductor</dt><dd>{o.driver ?? "—"}</dd>
              {fin && <><dt>Flete</dt><dd>{o.freightCents ? money(o.freightCents) : "—"}</dd></>}
              {fin && <><dt>Vence</dt><dd>{shortDate(o.dueDate)}</dd></>}
            </dl>
            {fin && (
              <form action={invoice} className="inline" style={{ marginTop: 14 }}>
                <input type="hidden" name="id" value={o.id} />
                <label>N.º factura electrónica<input name="invoiceNumber" defaultValue={o.invoiceNumber ?? ""} placeholder="Vacío = solo remisión" /></label>
                <button className="sm">Guardar</button>
              </form>
            )}
          </div>
          {fin && (
            <div className="card">
              <h2>Pagos aplicados</h2>
              {o.allocs.length === 0 ? <p className="muted">Aún no tiene pagos.</p> : (
                <ul className="plain">{o.allocs.map((a) => (
                  <li key={a.id}>{shortDate(a.receivedOn)} · <b>{money(a.amountCents)}</b> · {PAYMENT_METHOD_LABEL[a.method]}{a.account ? ` · ${a.account}` : ""}{a.reference ? ` · ${a.reference}` : ""}</li>
                ))}</ul>
              )}
              {o.balanceCents > 0 && <Link className="btn" style={{ marginTop: 12 }} href={`/payments?customer=${o.customerId}&order=${o.id}#registrar`}>Registrar pago</Link>}
              <details className="edit" style={{ marginTop: 18 }}>
                <summary>Anular despacho</summary>
                <p className="muted small">Úsalo si la remisión salió mal o devolvieron todo. La mercancía vuelve a {o.location.name} y los pagos quedan como saldo a favor del cliente.</p>
                <form action={voidIt} className="fields">
                  <input type="hidden" name="id" value={o.id} />
                  <label>Motivo (obligatorio)<input name="reason" required /></label>
                  <button className="danger">Anular despacho</button>
                </form>
              </details>
            </div>
          )}
        </div>
      )}

      {o.status === "cancelled" && (
        <div className="card">
          <h2>Anulado</h2>
          <p>{o.cancelledAt ? dateTime(o.cancelledAt) : ""}{o.cancelledByName ? ` por ${o.cancelledByName}` : ""}{o.remisionNumber ? ` · tenía ${remisionLabel(o.remisionNumber)}` : ""}</p>
          {o.cancelReason && <p className="muted">Motivo: {o.cancelReason}</p>}
        </div>
      )}
    </>
  );
}

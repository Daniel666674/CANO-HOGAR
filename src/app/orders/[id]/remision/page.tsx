import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser, seesFinance, seesPrices, requireUser } from "@/lib/session";
import { getOrder, orderLabel, remisionLabel } from "@/lib/sales";
import { dateTime, fmtQty, money } from "@/lib/format";
import { metersText, unitShort } from "@/lib/units";
import { one, type SP } from "@/lib/params";
import { PrintButton } from "@/components/PrintButton";
import { shortDate } from "@/components/sales-ui";
import { company } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function Remision({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  await requireUser();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const o = await getOrder(Number(raw));
  if (!o || !o.remisionNumber) notFound();
  const prices = seesPrices(await currentUser()) && one(sp.precios) === "1";
  const c = o.customer;
  const co = await company();

  return (
    <div className="doc">
      <div className="no-print doc-bar">
        <Link className="btn ghost" href={`/orders/${o.id}`}>← Volver</Link>
        {seesPrices(await currentUser()) && (prices
          ? <Link className="btn ghost" href={`/orders/${o.id}/remision`}>Ocultar precios</Link>
          : <Link className="btn ghost" href={`/orders/${o.id}/remision?precios=1`}>Mostrar precios</Link>)}
        <PrintButton label="Imprimir remisión" />
      </div>
      <header className="doc-head">
        <div className="doc-co">
          <img src="/brand/logo-gold.png" alt={co.name} className="doc-logo" />
          {co.idLine && <div>{co.idLine}</div>}
          {co.contactLine && <div>{co.contactLine}</div>}
        </div>
        <div className="doc-title">
          <h1>Remisión {remisionLabel(o.remisionNumber)}</h1>
          <div>{o.dispatchedAt ? dateTime(o.dispatchedAt) : ""}</div>
          <div className="muted">{orderLabel(o.id)}{o.customerRef ? ` · OC ${o.customerRef}` : ""}{o.invoiceNumber ? ` · Factura ${o.invoiceNumber}` : ""}</div>
        </div>
      </header>
      {o.status === "cancelled" && <p className="doc-void">ANULADA{o.cancelReason ? ` — ${o.cancelReason}` : ""}</p>}
      <section className="doc-parties">
        <div><b>Cliente</b><div>{c.name}</div>{c.nit && <div>NIT {c.nit}</div>}{c.contact && <div>{c.contact}{c.phone ? ` · ${c.phone}` : ""}</div>}</div>
        <div><b>Entregar en</b><div>{c.address ?? "—"}</div><div>{c.city ?? ""}</div></div>
        <div><b>Despacha</b><div>{o.location.name}</div>{o.vehicle && <div>Vehículo: {o.vehicle}</div>}{o.driver && <div>Conductor: {o.driver}</div>}</div>
      </section>
      <table className="doc-table">
        <thead><tr><th>#</th><th>Código</th><th>Descripción</th><th className="num">Cantidad</th><th>Unidad</th>{prices && <><th className="num">Precio</th><th className="num">Subtotal</th></>}</tr></thead>
        <tbody>{o.lines.map((l, i) => (
          <tr key={l.id}><td>{i + 1}</td><td>{l.sku}</td><td>{l.name}{metersText(l.qty, l.unit, l.metersPerRoll, l.metersAvg) ? ` · ${metersText(l.qty, l.unit, l.metersPerRoll, l.metersAvg)}` : ""}</td><td className="num">{fmtQty(l.qty)}</td><td>{unitShort(l.unit)}</td>
            {prices && <><td className="num">{money(l.unitPriceCents)}</td><td className="num">{money(Math.round(l.qty * l.unitPriceCents))}</td></>}</tr>
        ))}</tbody>
        {prices && <tfoot><tr><td colSpan={6} className="num"><b>Total</b></td><td className="num"><b>{money(o.totalCents)}</b></td></tr></tfoot>}
      </table>
      {prices && o.dueDate && <p>Condición de pago: {c.creditDays === 0 ? "contado" : `${c.creditDays} días`} · vence {shortDate(o.dueDate)}</p>}
      {o.notes && <p><b>Notas:</b> {o.notes}</p>}
      {prices && co.paymentInfo && <p><b>Datos para pago:</b> {co.paymentInfo}</p>}
      <section className="doc-sign">
        <div><span />Entregado por</div>
        <div><span />Recibido por (nombre, cédula y fecha)</div>
      </section>
      <p className="doc-foot">{co.docFooter}</p>
    </div>
  );
}

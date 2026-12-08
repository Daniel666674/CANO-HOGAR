import Link from "next/link";
import { requireUser, seesPrices } from "@/lib/session";
import { listQuotes, lostReasons, QUOTE_LABEL, QUOTE_TONE, quoteLabel, quoteStats, type QuoteView } from "@/lib/quotes";
import { orderLabel } from "@/lib/sales";
import { dateTime, money, shortDay } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

const VIEWS: [string, string][] = [["activas", "Activas"], ["aceptada", "Aceptadas"], ["vencida", "Vencidas"], ["ganada", "Ganadas"], ["perdida", "Perdidas"], ["todas", "Todas"]];

export default async function Quotes({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const sp = await searchParams;
  const view = (VIEWS.find(([k]) => k === one(sp.ver))?.[0] ?? "activas") as QuoteView | "activas" | "todas";
  const mine = me.role === "vendedor" ? me.id : undefined;
  const [rows, st, lost] = await Promise.all([listQuotes({ view, sellerId: mine }), quoteStats(90, mine), lostReasons(180, mine)]);
  return (
    <>
      <PageHead title="Cotizaciones" sub="Envía precios por WhatsApp, mira cuándo el cliente la abre, y conviértela en pedido con un toque.">
        <Link className="btn" href="/quotes/new">+ Nueva cotización</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="stats">
        <div className="stat"><span>En juego ahora</span><b>{money(st.open_total)}</b><small>{st.open_n + st.accepted_n} cotizaciones activas</small></div>
        <div className="stat"><span>Aceptadas sin pedido</span><b>{st.accepted_n}</b><small>{st.accepted_n ? "Conviértelas en pedido" : "Al día"}</small></div>
        <div className="stat"><span>Tasa de cierre (90 días)</span><b>{st.winRate == null ? "—" : `${Math.round(st.winRate * 100)} %`}</b><small>{st.won_n} ganadas · {st.lost_n} perdidas · {st.expired_n} vencidas</small></div>
        <div className="stat"><span>Ganado (90 días)</span><b>{money(st.won_total)}</b><small>en pedidos desde cotización</small></div>
      </div>
      <div className="chips">
        {VIEWS.map(([k, label]) => <Link key={k} className={"chip" + (view === k ? " on" : "")} href={`/quotes?ver=${k}`}>{label}</Link>)}
      </div>
      {rows.length === 0 ? (
        <div className="card"><Empty title="No hay cotizaciones aquí">Crea una con «Nueva cotización»: eliges el cliente y los productos, y la envías por WhatsApp.</Empty></div>
      ) : (
        <div className="card flush"><div className="table-wrap"><table>
          <thead><tr><th>Cotización</th><th>Cliente</th>{!mine && <th>Vendedor</th>}<th>Estado</th><th>Vence</th><th className="num">Total</th></tr></thead>
          <tbody>{rows.map((q) => (
            <tr key={q.id}>
              <td><Link className="row" href={`/quotes/${q.id}`}><b>{quoteLabel(q.id)}</b></Link><div className="muted small">{dateTime(q.createdAt)} · {q.lines} {q.lines === 1 ? "producto" : "productos"}</div></td>
              <td><Link href={`/customers/${q.customerId}`}>{q.customer}</Link>{q.city ? <div className="muted small">{q.city}</div> : null}</td>
              {!mine && <td className="small">{q.seller ?? "—"}</td>}
              <td><span className={"pill " + QUOTE_TONE[q.view]}>{QUOTE_LABEL[q.view]}</span>
                <div className="muted small">{q.orderId ? <Link href={`/orders/${q.orderId}`}>{orderLabel(q.orderId)}</Link> : q.lostReason ?? (q.viewedAt ? `👁 Vista ${dateTime(q.viewedAt)}` : q.view === "abierta" ? "Aún no la abre" : "")}</div></td>
              <td className="small">{shortDay(q.validUntil)}</td>
              <td className="num">{money(q.totalCents)}</td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
      {lost.length > 0 && (
        <div className="card">
          <h2>Por qué se pierden (6 meses)</h2>
          <div className="table-wrap"><table>
            <thead><tr><th>Motivo</th><th className="num">Cotizaciones</th><th className="num">Valor</th></tr></thead>
            <tbody>{lost.map((l) => <tr key={l.reason}><td>{l.reason}</td><td className="num">{l.n}</td><td className="num">{money(l.total)}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
    </>
  );
}

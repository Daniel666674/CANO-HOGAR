import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { aging, customerSummaries, listCustomers, openReceivables, remisionLabel } from "@/lib/sales";
import { money } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Empty, PageHead } from "@/components/ui";
import { shortDate } from "@/components/sales-ui";
import { ago, lastReminders } from "@/lib/reminders";

export const dynamic = "force-dynamic";

export default async function Receivables({ searchParams }: { searchParams: SP }) {
  await requireAdmin();
  const sp = await searchParams;
  const bucket = one(sp.b);
  const [rows, sums, custs, reminded] = await Promise.all([openReceivables(), customerSummaries(), listCustomers(true), lastReminders()]);
  const buckets = aging(rows);
  const total = rows.reduce((s, r) => s + r.balance, 0);
  const overdue = rows.filter((r) => r.days_overdue > 0).reduce((s, r) => s + r.balance, 0);
  const credit = [...sums.values()].reduce((s, x) => s + x.credit, 0);
  const sel = buckets.find((b) => b.key === bucket);
  const docs = sel ? rows.filter((r) => sel.test(r.days_overdue)) : rows;
  const byCustomer = custs.map((c) => ({ c, s: sums.get(c.id)! })).filter((x) => x.s && x.s.open > 0)
    .sort((a, b) => b.s.overdue - a.s.overdue || b.s.open - a.s.open);

  return (
    <>
      <PageHead title="Cartera" sub="Lo que te deben los clientes por remisiones despachadas, de la más vencida a la más reciente.">
        <Link className="btn" href="/payments#registrar">Registrar pago</Link>
      </PageHead>
      <div className="stats">
        <div className="stat"><span>Por cobrar</span><b>{money(total)}</b><small>{rows.length} remisiones abiertas</small></div>
        <div className={"stat" + (overdue ? " bad" : " good")}><span>Vencido</span><b>{money(overdue)}</b><small>{total ? Math.round((overdue / total) * 100) : 0}% del total</small></div>
        <div className="stat"><span>Saldos a favor</span><b>{money(credit)}</b><small>Pagos sin remisión que cubrir</small></div>
      </div>

      <div className="card">
        <h2>Antigüedad de la cartera</h2>
        <div className="aging">
          {buckets.map((b) => (
            <Link key={b.key} href={bucket === b.key ? "/receivables" : `/receivables?b=${b.key}`} className={"aging-cell" + (b.key !== "current" ? " late" : "") + (bucket === b.key ? " on" : "")}>
              <span>{b.label}</span><b>{money(b.amount)}</b><small>{b.count} rem.</small>
              <i style={{ width: `${total ? Math.max(2, (b.amount / total) * 100) : 0}%` }} />
            </Link>
          ))}
        </div>
      </div>

      <div className="grid2">
        <div className="card flush">
          <div className="card-head"><h2>Por cliente</h2></div>
          {byCustomer.length === 0 ? <Empty title="Nadie debe nada">Cuando despaches pedidos a crédito aparecerán aquí.</Empty> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Cliente</th><th className="num">Debe</th><th className="num">Vencido</th><th>Recordar</th></tr></thead>
              <tbody>{byCustomer.map(({ c, s }) => (
                <tr key={c.id}>
                  <td><Link className="row" href={`/customers/${c.id}`}>{c.name}</Link><div className="muted small">{c.creditDays === 0 ? "Contado" : `${c.creditDays} días`}{c.phone ? ` · ${c.phone}` : ""}</div></td>
                  <td className="num">{money(s.open)}</td>
                  <td className="num">{s.overdue ? <span className="pill out">{money(s.overdue)} · {s.max_days} d</span> : "—"}</td>
                  <td>
                    <a className="btn sm wa" href={`/customers/${c.id}/remind`} target="_blank" rel="noopener noreferrer" title="Enviar recordatorio de pago por WhatsApp">WhatsApp</a>
                    {reminded.get(c.id) && <div className="muted small">Recordado {ago(reminded.get(c.id)!)}</div>}
                  </td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>

        <div className="card flush">
          <div className="card-head"><h2>Remisiones abiertas{sel ? ` · ${sel.label}` : ""}</h2>{sel && <Link className="small" href="/receivables">Ver todas</Link>}</div>
          {docs.length === 0 ? <Empty title="Sin remisiones en este rango" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Remisión</th><th>Cliente</th><th>Vence</th><th className="num">Saldo</th></tr></thead>
              <tbody>{docs.map((r) => (
                <tr key={r.id}>
                  <td><Link className="row" href={`/orders/${r.id}`}>{remisionLabel(r.remision_number)}</Link>{r.invoice_number && <div className="muted small">FE {r.invoice_number}</div>}</td>
                  <td><Link href={`/customers/${r.customer_id}`}>{r.customer}</Link></td>
                  <td>{shortDate(r.due_date)}{r.days_overdue > 0 && <div><span className="pill out">{r.days_overdue} d vencida</span></div>}</td>
                  <td className="num">{money(r.balance)}<div><Link className="small" href={`/payments?customer=${r.customer_id}&order=${r.id}#registrar`}>Registrar pago</Link></div></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      </div>
    </>
  );
}

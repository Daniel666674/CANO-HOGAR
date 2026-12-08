import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin, requireUser, seesFinance, seesPrices } from "@/lib/session";
import { commissionDetail, commissionReport, monthName, setCommissionPct, shiftMonth, validMonth } from "@/lib/commissions";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { money, shortDay, todayISO } from "@/lib/format";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function savePct(formData: FormData) {
  "use server";
  await requireAdmin();
  const m = String(formData.get("m") ?? "");
  const raw = String(formData.get("pct") ?? "").trim().replace(",", ".");
  const pct = raw === "" ? null : Number(raw);
  if (pct != null && !(pct >= 0 && pct <= 50)) redirect(msg(`/commissions?m=${m}`, "error", "La comisión debe estar entre 0 y 50 %."));
  await setCommissionPct(Number(formData.get("userId")), pct);
  redirect(msg(`/commissions?m=${m}`, "ok", pct == null ? "Ese vendedor vuelve a usar la comisión general." : `Comisión guardada: ${String(pct).replace(".", ",")} %.`));
}

export default async function Commissions({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  if (!seesPrices(me)) redirect("/");
  const sp = await searchParams;
  const admin = seesFinance(me);
  const m = validMonth(one(sp.m)) ?? todayISO().slice(0, 7);
  const r = await commissionReport(m, admin ? undefined : me.id);
  const pick = admin ? numParam(sp.v) : me.id;
  const sel = r.rows.find((x) => x.sellerId === pick) ?? (r.rows.length === 1 ? r.rows[0] : undefined);
  const detail = sel ? await commissionDetail(m, sel.sellerId, r.onPaid) : [];
  const total = r.rows.reduce((t, x) => t + x.commission, 0);
  const base = r.onPaid ? "recaudado" : "despachado";
  return (
    <>
      <PageHead title="Comisiones" sub={`Se calculan sobre lo ${base} en el mes${admin ? " (cámbialo en Configuración → Cotizaciones, comisiones y seguimiento)" : ""}.`}>
        <Link className="btn ghost" href={`/commissions?m=${shiftMonth(m, -1)}`}>←</Link>
        <span className="btn ghost" style={{ pointerEvents: "none", textTransform: "capitalize" }}>{monthName(m)}</span>
        <Link className="btn ghost" href={`/commissions?m=${shiftMonth(m, 1)}`}>→</Link>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {r.defaultPct === 0 && r.rows.every((x) => !x.own) && (
        <div className="flash">{admin ? "Aún no hay % de comisión. Pon el general en Configuración o uno por vendedor aquí abajo." : "La empresa aún no ha definido el % de comisión. Aquí ves tus ventas y recaudo."}</div>
      )}
      {r.rows.length === 0 ? (
        <div className="card"><Empty title="No hay vendedores">Crea usuarios con el rol Vendedor y asígnales clientes desde la ficha de cada cliente.</Empty></div>
      ) : (
        <div className="card flush"><div className="table-wrap"><table>
          <thead><tr><th>Vendedor</th><th className="num">Despachado</th><th className="num">Recaudado</th><th className="num">%</th><th className="num">Comisión</th>{admin && <th>Cambiar %</th>}</tr></thead>
          <tbody>{r.rows.map((x) => (
            <tr key={x.sellerId} className={sel?.sellerId === x.sellerId ? "sel" : ""}>
              <td><Link className="row" href={`/commissions?m=${m}&v=${x.sellerId}`}><b>{x.name}</b></Link><div className="muted small">{x.orders} despachos · {x.customers} clientes</div></td>
              <td className="num">{money(x.sold)}</td>
              <td className="num">{money(x.collected)}</td>
              <td className="num">{String(x.pct).replace(".", ",")} %{!x.own && <div className="muted small">general</div>}</td>
              <td className="num"><b>{money(x.commission)}</b></td>
              {admin && (
                <td><form action={savePct} className="fields inline tight">
                  <input type="hidden" name="userId" value={x.sellerId} /><input type="hidden" name="m" value={m} />
                  <input name="pct" inputMode="decimal" defaultValue={x.own ? String(x.pct).replace(".", ",") : ""} placeholder="general" style={{ width: 80 }} aria-label={`Comisión de ${x.name}`} />
                  <button className="ghost small">Guardar</button>
                </form></td>
              )}
            </tr>
          ))}</tbody>
          {admin && r.rows.length > 1 && <tfoot><tr><td colSpan={4}><b>Total a pagar</b></td><td className="num"><b>{money(total)}</b></td><td /></tr></tfoot>}
        </table></div></div>
      )}
      {sel && (
        <div className="card flush">
          <div className="card-head"><h2>{r.onPaid ? "Pagos aplicados" : "Despachos"} de {sel.name}</h2><span className="muted small">base {money(sel.base)} × {String(sel.pct).replace(".", ",")} % = <b>{money(sel.commission)}</b></span></div>
          {detail.length === 0 ? <div className="pad muted small">Nada en {monthName(m)}.</div> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Fecha</th><th>Cliente</th><th>Documento</th><th className="num">Valor</th><th className="num">Comisión</th></tr></thead>
              <tbody>{detail.map((d, i) => (
                <tr key={i}>
                  <td className="small">{shortDay(d.day)}</td>
                  <td><Link href={`/customers/${d.customer_id}`}>{d.customer}</Link></td>
                  <td className="small"><Link href={`/orders/${d.order_id}`}>{d.remision_number ? remisionLabel(d.remision_number) : orderLabel(d.order_id)}</Link>{d.ref ? <span className="muted"> · {d.ref}</span> : null}</td>
                  <td className="num">{money(d.amount)}</td>
                  <td className="num">{money(Math.round(d.amount * sel.pct / 100))}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
      <p className="small muted">Cada venta se acredita al vendedor del cliente (se asigna en la ficha del cliente) o, si el cliente no tiene, al vendedor que tomó el pedido.</p>
    </>
  );
}

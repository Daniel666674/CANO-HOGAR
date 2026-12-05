import Link from "next/link";
import { OpPage } from "@/components/OpPage";
import { Empty } from "@/components/ui";
import { currentUser } from "@/lib/session";
import { REASON_LABEL, SETTINGS, getSettings, listAdjustmentRequests, shrinkage } from "@/lib/control";
import { dateTime, fmtQty, int, money } from "@/lib/format";
import { unitShort } from "@/lib/units";
import type { SP } from "@/lib/params";
import { decideAdjustment, saveSettings } from "./actions";

export const dynamic = "force-dynamic";

async function Extra({ from, to, fin }: { from: string; to: string; fin: boolean }) {
  const me = await currentUser();
  const admin = me?.role === "admin";
  const [pending, report, settings] = await Promise.all([listAdjustmentRequests("pending"), shrinkage(from, to), getSettings()]);
  const mine = admin ? pending : pending.filter((r) => r.requestedById === me?.id);
  const outValue = report.byReason.reduce((s, r) => s + Math.min(0, r.value), 0);

  return (
    <>
      {mine.length > 0 && (
        <div className="card flush">
          <div className="card-head"><h2>{admin ? "Ajustes esperando tu aprobación" : "Tus ajustes esperando aprobación"}</h2></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Producto</th><th className="num">Cant.</th><th>Motivo</th>{fin && <th className="num">Valor</th>}<th className="hide-sm">Pidió</th><th className="hide-sm">Nota</th>{admin && <th />}</tr></thead>
            <tbody>{mine.map((r) => (
              <tr key={r.id}>
                <td className="prod"><Link className="row" href={`/products/${r.productId}`}>{r.product}</Link><div className="muted small">{r.sku} · {r.location}</div></td>
                <td className="num"><span className={r.qty < 0 ? "qty-out" : "qty-in"}>{r.qty > 0 ? "+" : ""}{fmtQty(r.qty)}</span> {unitShort(r.unit)}</td>
                <td>{REASON_LABEL[r.reason] ?? r.reason}</td>
                {fin && <td className="num">{money(r.valueCents)}</td>}
                <td className="hide-sm">{r.requestedBy ?? "—"}<div className="muted small">{dateTime(r.requestedAt)}</div></td>
                <td className="hide-sm clip" title={[r.reference, r.note].filter(Boolean).join(" · ")}>{[r.reference, r.note].filter(Boolean).join(" · ")}</td>
                {admin && (
                  <td>
                    <form action={decideAdjustment} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input type="hidden" name="id" value={r.id} />
                      <input name="note" placeholder="Motivo si rechazas" style={{ width: 150 }} aria-label="Motivo del rechazo" />
                      <button name="decision" value="approve" className="sm">Aprobar</button>
                      <button name="decision" value="reject" className="sm ghost">Rechazar</button>
                    </form>
                  </td>
                )}
              </tr>
            ))}</tbody>
          </table></div>
        </div>
      )}

      <div className="grid2">
        <div className="card flush">
          <div className="card-head"><h2>Merma por motivo</h2>{fin && <span className="small muted">Bajas {money(-outValue)} a costo</span>}</div>
          {report.byReason.length === 0 ? <Empty title="Sin ajustes en este periodo" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Motivo</th><th className="num">Ajustes</th><th className="num">Restó</th><th className="num">Sumó</th>{fin && <th className="num">Neto a costo</th>}</tr></thead>
              <tbody>{report.byReason.map((r) => (
                <tr key={r.reason}>
                  <td>{REASON_LABEL[r.reason] ? <Link href={`/movements?type=adjustment&reason=${r.reason}&from=${from}&to=${to}`}>{REASON_LABEL[r.reason]}</Link> : "Sin motivo (antiguos)"}</td>
                  <td className="num">{int(r.n)}</td><td className="num">{r.outUnits ? fmtQty(r.outUnits) : "—"}</td><td className="num">{r.inUnits ? fmtQty(r.inUnits) : "—"}</td>
                  {fin && <td className="num">{money(r.value)}</td>}
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Ajustes por persona</h2></div>
          {report.byUser.length === 0 ? <Empty title="Sin ajustes en este periodo" /> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Registró</th><th className="num">Ajustes</th>{fin && <th className="num">Neto a costo</th>}</tr></thead>
              <tbody>{report.byUser.map((r) => <tr key={r.user}><td>{r.user}</td><td className="num">{int(r.n)}</td>{fin && <td className="num">{money(r.value)}</td>}</tr>)}</tbody>
            </table></div>
          )}
          <p className="muted small" style={{ padding: "0 16px 14px" }}>No incluye movimientos anulados ni sus anulaciones.</p>
        </div>
      </div>

      {admin && (
        <div className="card">
          <details className="edit">
            <summary>Reglas de control</summary>
            <form action={saveSettings} className="fields" style={{ marginTop: 10 }}>
              <input type="hidden" name="back" value="/adjustments" />
              <label>{SETTINGS.adjust_approval_pesos.label}<input name="adjust_approval_pesos" inputMode="numeric" defaultValue={settings.adjust_approval_pesos} /></label>
              <label>{SETTINGS.recount_pct.label}<input name="recount_pct" inputMode="decimal" defaultValue={settings.recount_pct} /></label>
              <button>Guardar</button>
            </form>
            <p className="muted small">Los ajustes de un administrador se registran de una vez. Escribe 0 para que bodega nunca necesite aprobación.</p>
          </details>
        </div>
      )}
    </>
  );
}

export default function Page({ searchParams }: { searchParams: SP }) {
  return <OpPage title="Ajustes y mermas" sub="Daños, pérdidas, muestras y diferencias. Cada ajuste lleva motivo; los grandes de bodega los aprueba un administrador." path="/adjustments" types={["adjustment"]} kinds={["adjust_sub","adjust_add"]} defaultKind="adjust_sub" valueLabel="Valor ajustado (a costo)" formTitle="Registrar ajuste" searchParams={searchParams} extra={(r) => <Extra {...r} />} />;
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { myLocations, requireWarehouse, seesFinance } from "@/lib/session";
import { InventoryError, listLocations } from "@/lib/inventory";
import { closeDay, daySummary, getClose, recentCloses, unclosedDays, type DaySummary } from "@/lib/warehouse";
import { orderLabel, remisionLabel } from "@/lib/sales";
import { MOVEMENT_LABEL, dateTime, fmtQty, money, shortDay, todayISO } from "@/lib/format";
import { REASON_LABEL } from "@/lib/reasons";
import { waLink } from "@/lib/whatsapp";
import { msg, numParam, one, type SP } from "@/lib/params";
import { Empty, Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function close(f: FormData) {
  "use server";
  const me = await requireWarehouse();
  const day = String(f.get("day") ?? "");
  const loc = me.locationId ?? (Number(f.get("locationId")) || null);
  const back = `/close?day=${day}${loc ? `&loc=${loc}` : ""}`;
  try { await closeDay(day, loc, me.id, String(f.get("note") ?? "").trim().slice(0, 300)); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  redirect(msg(back, "ok", `Día ${shortDay(day)} cerrado.`));
}

const label = (t: string) => MOVEMENT_LABEL[t as keyof typeof MOVEMENT_LABEL] ?? t;

function whatsappText(s: DaySummary, place: string, fin: boolean) {
  const lines = [`Cierre del ${shortDay(s.day)} · ${place}`];
  for (const m of s.moves) lines.push(`- ${label(m.type)}: ${m.n} (${fmtQty(m.qty)} unidades)`);
  if (s.dispatches.length) lines.push(`Despachos: ${s.dispatches.map((d) => remisionLabel(d.remision)).join(", ")}`);
  if (fin && s.payments.n) lines.push(`Pagos recibidos: ${s.payments.n} por ${money(s.payments.total)}`);
  lines.push(`Pendiente: ${s.pending.orders} pedidos por despachar, ${s.pending.returns} devoluciones en revisión, ${s.pending.adjustments} ajustes por aprobar.`);
  return lines.join("\n");
}

export default async function Close({ searchParams }: { searchParams: SP }) {
  const me = await requireWarehouse();
  const sp = await searchParams;
  const fin = seesFinance(me);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(one(sp.day) ?? "") ? one(sp.day)! : todayISO();
  const allLocs = await listLocations();
  const locs = myLocations(me, allLocs);
  const loc = me.locationId ?? (numParam(sp.loc) && locs.some((l) => l.id === numParam(sp.loc)) ? numParam(sp.loc)! : null);
  const place = loc ? allLocs.find((l) => l.id === loc)?.name ?? "" : allLocs.length > 1 ? "todas las bodegas" : allLocs[0]?.name ?? "";
  const [closed, open, recent, missing] = await Promise.all([getClose(day, loc), daySummary(day, loc), recentCloses(), unclosedDays()]);
  const s = closed?.summary ?? open;
  const quiet = s.moves.length === 0 && s.dispatches.length === 0;

  return (
    <>
      <PageHead title="Cierre del día" sub="Al terminar la jornada: revisa lo que entró y salió, lo que quedó pendiente, y cierra el día. Queda una foto de cómo terminó.">
        <a className="btn ghost" href={waLink(null, whatsappText(s, place, fin))} target="_blank" rel="noreferrer">Enviar resumen</a>
      </PageHead>
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      {missing.length > 0 && <p className="flash error">Días con movimiento sin cerrar: {missing.map((d, i) => <span key={d}>{i ? ", " : ""}<Link href={`/close?day=${d}`}>{shortDay(d)}</Link></span>)}.</p>}

      <form className="filters" action="/close">
        <label>Día<input type="date" name="day" defaultValue={day} max={todayISO()} /></label>
        {!me.locationId && locs.length > 1 && <label>Bodega<select name="loc" defaultValue={loc ?? ""}><option value="">Todas</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        <button>Ver</button>
      </form>

      {closed
        ? <p className="flash ok">Cerrado {dateTime(closed.closedAt)}{closed.by ? ` por ${closed.by}` : ""}{closed.note ? ` · ${closed.note}` : ""}. Lo de abajo es la foto del momento del cierre.</p>
        : null}

      <div className="stats">
        <div className="stat"><span>Movimientos</span><b>{s.moves.reduce((a, m) => a + m.n, 0)}</b><small>{place}</small></div>
        <div className="stat"><span>Despachos</span><b>{s.dispatches.length}</b><small>{fin ? money(s.dispatches.reduce((a, d) => a + d.total, 0)) : "remisiones"}</small></div>
        {fin && <div className="stat"><span>Pagos recibidos</span><b>{money(s.payments.total)}</b><small>{s.payments.n} pagos</small></div>}
        <div className={"stat" + (s.pending.orders + s.pending.returns + s.pending.adjustments ? " warn" : " good")}><span>Quedó pendiente</span>
          <b>{s.pending.orders + s.pending.returns + s.pending.adjustments}</b>
          <small>{s.pending.orders} por despachar · {s.pending.returns} en revisión · {s.pending.adjustments} ajustes · {s.pending.counts} conteos</small></div>
      </div>

      {quiet ? <div className="card"><Empty title="Sin movimientos ese día" /></div> : (
        <div className="grid2">
          <div className="card flush">
            <div className="card-head"><h2>Entradas y salidas</h2></div>
            <div className="table-wrap"><table>
              <thead><tr><th>Tipo</th><th className="num">Registros</th><th className="num">Cantidad</th>{fin && <th className="num">A costo</th>}</tr></thead>
              <tbody>{s.moves.map((m) => <tr key={m.type}><td>{label(m.type)}</td><td className="num">{m.n}</td><td className="num">{fmtQty(m.qty)}</td>{fin && <td className="num">{money(m.value)}</td>}</tr>)}</tbody>
            </table></div>
            {s.byUser.length > 0 && <p className="muted small" style={{ padding: "0 16px 12px", margin: 0 }}>Registraron: {s.byUser.map((u) => `${u.name} (${u.n})`).join(", ")}</p>}
          </div>
          <div className="card flush">
            <div className="card-head"><h2>Despachos</h2><Link className="small" href="/orders?s=confirmed">Por despachar</Link></div>
            {s.dispatches.length === 0 ? <Empty title="Sin despachos" /> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Remisión</th><th>Cliente</th><th className="num">Líneas</th>{fin && <th className="num">Total</th>}</tr></thead>
                <tbody>{s.dispatches.map((d) => <tr key={d.id}><td><Link href={`/orders/${d.id}`}>{remisionLabel(d.remision)}</Link><div className="muted small">{orderLabel(d.id)}</div></td><td>{d.customer}</td><td className="num">{d.lines}</td>{fin && <td className="num">{money(d.total)}</td>}</tr>)}</tbody>
              </table></div>
            )}
          </div>
          {s.received.length > 0 && (
            <div className="card flush">
              <div className="card-head"><h2>Recibido</h2></div>
              <div className="table-wrap"><table>
                <thead><tr><th>Referencia</th><th className="num">Productos</th><th className="num">Cantidad</th></tr></thead>
                <tbody>{s.received.map((r) => <tr key={r.reference}><td>{r.reference}</td><td className="num">{r.n}</td><td className="num">{fmtQty(r.qty)}</td></tr>)}</tbody>
              </table></div>
            </div>
          )}
          {s.adjustments.length > 0 && (
            <div className="card flush">
              <div className="card-head"><h2>Ajustes</h2><Link className="small" href="/adjustments">Ver ajustes</Link></div>
              <div className="table-wrap"><table>
                <thead><tr><th>Motivo</th><th className="num">Registros</th><th className="num">Cantidad</th>{fin && <th className="num">A costo</th>}</tr></thead>
                <tbody>{s.adjustments.map((a) => <tr key={a.reason ?? "-"}><td>{a.reason ? REASON_LABEL[a.reason] ?? a.reason : "Sin motivo"}</td><td className="num">{a.n}</td><td className="num">{fmtQty(a.qty)}</td>{fin && <td className="num">{money(a.value)}</td>}</tr>)}</tbody>
              </table></div>
            </div>
          )}
        </div>
      )}

      {!closed && (
        <form action={close} className="card">
          <h2>Cerrar el {shortDay(day)}</h2>
          <input type="hidden" name="day" value={day} />
          {loc && <input type="hidden" name="locationId" value={loc} />}
          <div className="fields">
            <label className="grow">Nota (opcional)<input name="note" placeholder="Ej. quedó pendiente el camión de Medellín" /></label>
            <button>Cerrar el día</button>
          </div>
          <p className="muted small" style={{ marginBottom: 0 }}>Cerrar no bloquea nada: se puede seguir registrando. Queda la constancia de quién revisó el día y cómo terminó.</p>
        </form>
      )}

      <div className="card flush">
        <div className="card-head"><h2>Cierres recientes</h2></div>
        {recent.length === 0 ? <Empty title="Todavía no hay cierres" /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Día</th><th>Bodega</th><th>Cerró</th><th className="hide-sm">Nota</th></tr></thead>
            <tbody>{recent.map((c) => <tr key={c.id}><td><Link href={`/close?day=${c.day}${c.locationId ? `&loc=${c.locationId}` : ""}`}>{shortDay(c.day)}</Link></td><td>{c.location ?? "Todas"}</td><td>{c.by ?? "—"}<div className="muted small">{dateTime(c.closedAt)}</div></td><td className="hide-sm small">{c.note ?? ""}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </>
  );
}

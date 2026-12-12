import { humanLine, humanRows, thisMonth, valueHeadline, valueReport } from "@/lib/sofia/value";
import { monthName, previousMonth } from "@/lib/owner-report";
import { money } from "@/lib/format";
import { Chips } from "./shared";

const nf = (n: number, dec = 0) => n.toLocaleString("es-CO", { maximumFractionDigits: dec });

/** "Lo que hizo": the month's work in hours and pesos, and Sofía against hiring a person. */
export async function ValueTab({ sp }: { sp: { mes?: string } }) {
  const months: string[] = [thisMonth()];
  for (let i = 0; i < 5; i++) months.push(previousMonth(months[months.length - 1]));
  const ym = months.includes(sp.mes ?? "") ? sp.mes! : months[0];
  const r = await valueReport(ym);
  const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
  return (
    <>
      <div className="metrics-head">
        <Chips items={months.map((m) => [m, cap(monthName(m).split(" ")[0])])} current={ym} href={(v) => `/sofia?tab=valor&mes=${v}`} />
        <a className="btn" href={`/api/sofia/valor?mes=${ym}`}>Descargar PDF</a>
      </div>
      <div className="stats">
        <div className="stat good"><span>Horas ahorradas</span><b>{nf(r.hours, 1)}</b><small>{r.prev.hours ? `${cap(r.prevName.split(" ")[0])}: ${nf(r.prev.hours, 1)} h` : "estimación conservadora"}</small></div>
        <div className="stat"><span>Valor de ese tiempo</span><b>{r.hourValue ? money(r.value * 100) : "—"}</b><small>{r.hourValue ? `a ${money(r.hourValue * 100)} la hora` : "configura el valor de la hora en Ajustes"}</small></div>
        <div className="stat"><span>Mensajes atendidos</span><b>{nf(r.msgs)}</b><small>{r.people} {r.people === 1 ? "persona" : "personas"}{r.prev.msgs ? ` · ${cap(r.prevName.split(" ")[0])}: ${nf(r.prev.msgs)}` : ""}</small></div>
        <div className="stat"><span>Fuera de horario</span><b>{nf(r.afterHours)}</b><small>noches, madrugadas y domingos</small></div>
      </div>
      <div className="card">
        <p><b>{valueHeadline(r, money)}</b></p>
        {r.human && <p>{humanLine(r, money)}</p>}
        <p className="muted small">Se le manda al administrador en PDF el día del informe mensual, y Sofía lo envía si le preguntan «¿qué has hecho este mes?».</p>
      </div>

      {r.human && (
        <div className="card">
          <h3>Sofía vs. contratar a una persona</h3>
          <div className="table-wrap"><table className="table">
            <thead><tr><th></th><th>Sofía</th><th>Asistente de oficina</th></tr></thead>
            <tbody>{humanRows(r, money).map(([k, a, b]) => <tr key={k}><td><b>{k}</b></td><td>{a}</td><td className="muted">{b}</td></tr>)}</tbody>
          </table></div>
          <p className="muted small">El costo de la persona y la mensualidad de Sofía se cambian en Ajustes.</p>
        </div>
      )}

      <div className="card">
        <h3>Qué hizo y cuánto tiempo ahorró</h3>
        {r.work.some((w) => w.count > 0) ? (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Trabajo</th><th className="num">Cantidad</th><th className="num">Min. c/u</th><th className="num">Horas</th><th>Lo que habría tocado hacer</th></tr></thead>
            <tbody>
              {r.work.filter((w) => w.count > 0).map((w) => <tr key={w.kind}><td>{w.label}</td><td className="num">{nf(w.count)}</td><td className="num">{nf(w.min, 1)}</td><td className="num">{nf(w.hours, 1)}</td><td className="muted">{w.how}</td></tr>)}
              <tr><td><b>Total</b></td><td></td><td></td><td className="num"><b>{nf(r.hours, 1)}</b></td><td>{r.hourValue ? `≈ ${money(r.value * 100)}` : ""}</td></tr>
            </tbody>
          </table></div>
        ) : <p className="muted">Todavía no hay trabajo real por WhatsApp en {r.name}.</p>}
      </div>

      {(r.changes.length > 0 || r.queries.length > 0) && (
        <div className="card">
          {r.changes.length > 0 && <><h3>Cambios que dejó registrados</h3>
            <div className="table-wrap"><table className="table"><tbody>{r.changes.map((c) => <tr key={c.label}><td>{c.label}</td><td className="num">{nf(c.n)}</td></tr>)}</tbody></table></div></>}
          {r.queries.length > 0 && <><h3>Lo que más le preguntaron</h3>
            <div className="table-wrap"><table className="table"><tbody>{r.queries.slice(0, 8).map((q) => <tr key={q.label}><td>{q.label}</td><td className="num">{nf(q.n)}</td></tr>)}</tbody></table></div></>}
        </div>
      )}

      {r.cobroMsgs > 0 && (
        <div className="card">
          <h3>Cobros</h3>
          <p>Preparó {nf(r.cobroMsgs)} mensajes de cobro para {nf(r.remindedCustomers)} clientes. {r.payers ? `${nf(r.payers)} pagaron en los 15 días siguientes: ${money(r.collectedAfter)}.` : "Ninguno ha pagado todavía en los 15 días siguientes."}</p>
        </div>
      )}

      {r.team.length > 0 && (
        <div className="card">
          <h3>Quién la usó</h3>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Persona</th><th className="num">Mensajes</th><th className="num">Cambios</th></tr></thead>
            <tbody>{r.team.map((p) => <tr key={p.name}><td>{p.name}</td><td className="num">{nf(p.msgs)}</td><td className="num">{nf(p.changes)}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
      <p className="muted small">Solo cuenta conversaciones reales por WhatsApp (nunca el simulador ni el modo de prueba). Cada trabajo se multiplica por pocos minutos a propósito, para que el número aguante cualquier revisión.</p>
    </>
  );
}

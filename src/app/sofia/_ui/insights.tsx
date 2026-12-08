import Link from "next/link";
import { byPerson, daily, hours, lastSeen, summary, toolUsage, unknownNumbers } from "@/lib/sofia/stats";
import { claudeConfigured, SOFIA_MODEL } from "@/lib/sofia/pricing";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { formatPhone } from "@/lib/sofia/phone";
import { toolsFor } from "@/lib/sofia/tools";
import { baseUrl } from "@/lib/whatsapp";
import { ROLE_LABEL } from "@/lib/auth";
import type { Role } from "@/db/schema";
import { keysOf, type Settings } from "@/lib/settings";
import { money } from "@/lib/format";
import { SettingField } from "@/components/SettingField";
import { saveSofiaSettings, toggleUser } from "../actions";
import { ago, Bars, Chips, secs, TOOL_LABEL, usd } from "./shared";
import { shortDay } from "./panel";

export async function MetricsTab({ names, sp, trm }: { names: Map<number, string>; sp: { d?: string }; trm: number | null }) {
  const days = [7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 30;
  const from = new Date(Date.now() - days * 864e5);
  const [sum, trend, hrs, tools, people] = await Promise.all([summary(from), daily(days), hours(from), toolUsage(from), byPerson(from)]);
  const perMsg = sum.msgs ? sum.usd / sum.msgs : 0;
  const rated = sum.good + sum.bad;
  const maxH = Math.max(1, ...hrs);
  const maxTool = Math.max(1, ...tools.map((t) => t.n));
  const peakHour = hrs.indexOf(Math.max(...hrs));
  const fmtDay = (d: string) => (days > 30 ? new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(d + "T12:00:00Z")) : shortDay(d));
  return (
    <>
      <div className="metrics-head">
        <Chips items={[["7", "7 días"], ["30", "30 días"], ["90", "90 días"]]} current={String(days)} href={(v) => `/sofia?tab=metricas&d=${v}`} />
      </div>
      <div className="stats">
        <div className="stat"><span>Mensajes</span><b>{sum.msgs.toLocaleString("es-CO")}</b><small>{sum.people} personas · {(sum.msgs / days).toFixed(1).replace(".", ",")} por día</small></div>
        <div className="stat"><span>Tiempo de respuesta</span><b>{secs(sum.avgMs)}</b><small>{sum.p90Ms != null ? `90% en menos de ${secs(sum.p90Ms)}` : ""}</small></div>
        <div className="stat good"><span>Cambios guardados</span><b>{sum.saved}</b><small>{sum.proposals} preparados</small></div>
        <div className="stat"><span>Costo total</span><b>{usd(sum.usd)}</b><small>{usd(perMsg, 3)} por mensaje{trm ? ` · ≈ ${money(Math.round(sum.usd * trm * 100))}` : ""}</small></div>
        <div className={"stat" + (sum.errors ? " warn" : " good")}><span>Errores</span><b>{sum.errors}</b><small>{sum.msgs ? `${Math.round((sum.errors / sum.msgs) * 100)}% de los mensajes` : ""}</small></div>
        <div className="stat"><span>Calificación</span><b>{rated ? `${Math.round((sum.good / rated) * 100)}% 👍` : "—"}</b><small>{rated ? `${sum.good} buenas · ${sum.bad} malas` : "califica respuestas en Conversaciones"}</small></div>
      </div>

      <div className="grid2">
        <div className="card"><h2>Mensajes por día</h2>
          <Bars label="Mensajes por día" fmt={(n) => String(Math.round(n))} data={trend.map((d) => ({ key: d.day, label: fmtDay(d.day), value: d.msgs, note: `${d.saved} cambios · ${d.errors} errores` }))} /></div>
        <div className="card"><h2>Costo por día</h2>
          <Bars label="Costo por día en dólares" fmt={(n) => usd(n)} data={trend.map((d) => ({ key: d.day, label: fmtDay(d.day), value: d.usd, note: d.avgMs != null ? `respuesta promedio ${secs(d.avgMs)}` : undefined }))} /></div>
      </div>

      <div className="card">
        <h2>¿A qué hora le escriben?</h2>
        <p className="small muted">{sum.msgs ? `La hora con más mensajes es de ${peakHour}:00 a ${peakHour + 1}:00.` : "Aún no hay mensajes en este periodo."}</p>
        <div className="hours" role="img" aria-label="Mensajes por hora del día">
          {hrs.map((n, h) => (
            <div key={h} className="hour" tabIndex={0} aria-label={`${h}:00 — ${n} mensajes`} style={{ ["--a" as string]: n ? 0.15 + 0.85 * (n / maxH) : 0 }}>
              <span className="hour-tip" role="tooltip"><b>{n}</b> {h}:00–{h + 1}:00</span>
            </div>
          ))}
        </div>
        <div className="hours-x small muted" aria-hidden><span>12 a. m.</span><span>6 a. m.</span><span>12 m.</span><span>6 p. m.</span><span>11 p. m.</span></div>
      </div>

      <div className="grid2">
        <div className="card flush">
          <div className="card-head"><h2>Qué consulta Sofía</h2><span className="muted small">{tools.reduce((s, t) => s + t.n, 0)} consultas</span></div>
          {tools.length === 0 ? <div className="empty"><b>Sin consultas en este periodo</b></div> : (
            <div className="table-wrap"><table className="table"><thead><tr><th>Herramienta</th><th>Veces</th><th className="num">Fallos</th><th className="num">Tarda</th></tr></thead>
              <tbody>{tools.map((t) => (
                <tr key={t.name ?? ""}>
                  <td>{TOOL_LABEL[t.name ?? ""] ?? t.name}</td>
                  <td className="hbar-cell"><span className="hbar" style={{ width: `${(t.n / maxTool) * 100}%` }} /><span className="small">{t.n}</span></td>
                  <td className={"num small" + (t.fails ? " bad" : "")}>{t.fails ? `${t.fails} (${Math.round((t.fails / t.n) * 100)}%)` : "0"}</td>
                  <td className="num small">{secs(t.avgMs)}</td>
                </tr>
              ))}</tbody></table></div>
          )}
          <p className="small muted pad">Un fallo casi siempre es normal (no había stock, producto no encontrado). Si una herramienta falla mucho, revisa sus pasos en Registro.</p>
        </div>
        <div className="card flush">
          <div className="card-head"><h2>Por persona</h2></div>
          {people.size === 0 ? <div className="empty"><b>Sin actividad en este periodo</b></div> : (
            <div className="table-wrap"><table className="table"><thead><tr><th>Persona</th><th className="num">Mensajes</th><th className="num">Cambios</th><th className="num">Costo</th><th>Última vez</th></tr></thead>
              <tbody>{[...people].sort((a, b) => b[1].msgs - a[1].msgs).map(([id, p]) => (
                <tr key={id}>
                  <td><Link href={`/sofia?tab=registro&user=${id}`}>{names.get(id) ?? `#${id}`}</Link>{p.bad ? <span className="pill out">{p.bad} 👎</span> : null}</td>
                  <td className="num">{p.msgs}</td><td className="num">{p.saved}</td><td className="num small">{usd(p.usd)}</td><td className="small muted nowrap">{ago(p.last)}</td>
                </tr>
              ))}</tbody></table></div>
          )}
        </div>
      </div>
    </>
  );
}

export async function TeamTab({ team }: { team: { id: number; name: string; role: Role; phone: string | null; active: boolean; sofiaEnabled: boolean }[] }) {
  const from = new Date(Date.now() - 30 * 864e5);
  const [people, seen, unknown] = await Promise.all([byPerson(from), lastSeen(), unknownNumbers()]);
  const active = team.filter((u) => u.active);
  const withPhone = active.filter((u) => u.phone);
  return (
    <>
      <div className="stats">
        <div className="stat"><span>Pueden escribirle</span><b>{withPhone.filter((u) => u.sofiaEnabled).length}</b><small>de {active.length} personas activas</small></div>
        <div className="stat"><span>Sin número registrado</span><b>{active.length - withPhone.length}</b><small>se agrega en Usuarios</small></div>
        <div className={"stat" + (unknown.length ? " warn" : "")}><span>Números desconocidos</span><b>{unknown.length}</b><small>intentaron escribirle</small></div>
      </div>
      <div className="card flush">
        <div className="card-head"><h2>Equipo</h2><Link href="/users" className="small">Editar números en Usuarios</Link></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Persona</th><th>Rol</th><th>WhatsApp</th><th>Acceso a Sofía</th><th className="num">Mensajes 30 d</th><th className="num">Cambios</th><th className="num">Costo</th><th>Último mensaje</th></tr></thead>
          <tbody>{active.map((u) => {
            const p = people.get(u.id);
            const last = seen.get(u.id);
            return (
              <tr key={u.id}>
                <td><b>{u.name}</b></td>
                <td><span className="pill">{ROLE_LABEL[u.role]}</span></td>
                <td className="nowrap">{u.phone ? formatPhone(u.phone) : <Link href="/users" className="small muted">Agregar número</Link>}</td>
                <td>{u.phone ? (
                  <form action={toggleUser} className="inline"><input type="hidden" name="id" value={u.id} /><input type="hidden" name="on" value={u.sofiaEnabled ? "0" : "1"} />
                    <button className={"sm " + (u.sofiaEnabled ? "ghost" : "")} title={u.sofiaEnabled ? "Pausar su acceso" : "Activar su acceso"}>{u.sofiaEnabled ? "✅ Activo · pausar" : "⏸ Pausado · activar"}</button></form>
                ) : <span className="muted small">—</span>}</td>
                <td className="num">{p?.msgs ?? 0}</td><td className="num">{p?.saved ?? 0}</td><td className="num small">{p ? usd(p.usd) : "—"}</td>
                <td className="small muted nowrap">{last ? ago(last) : "nunca"}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </div>
      <Capabilities />
      <div className="card flush">
        <div className="card-head"><h2>Números desconocidos que escribieron</h2></div>
        {unknown.length === 0 ? <div className="empty"><b>Ninguno</b>Si alguien sin número registrado le escribe, aparece aquí. Solo recibe un saludo, nunca datos.</div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Número</th><th>Nombre en WhatsApp</th><th>Último mensaje</th><th className="num">Veces</th><th>Cuándo</th></tr></thead>
            <tbody>{unknown.map((n) => (
              <tr key={n.conv}><td className="nowrap"><Link href={`/sofia?tab=conversaciones&c=${n.conv}`}>{formatPhone(n.conv)}</Link></td><td>{n.perfil ?? "—"}</td>
                <td className="wrap small">{n.preview}</td><td className="num">{n.n}</td><td className="small muted nowrap">{ago(n.last)}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="small muted pad">¿Es alguien del equipo? En <Link href="/users">Usuarios</Link> edita a la persona y pon ese número en «Celular de WhatsApp».</p>
      </div>
    </>
  );
}

export async function SettingsTab({ s, lastWa, registered }: { s: Settings; lastWa: Date | null; registered: number }) {
  const url = `${await baseUrl()}/api/whatsapp`;
  const env = (k: string) => !!process.env[k];
  const checks: [string, boolean, string][] = [
    ["Clave de Claude (ANTHROPIC_API_KEY)", claudeConfigured(), "Sin ella, Sofía responde que está en mantenimiento."],
    ["Token de WhatsApp (WHATSAPP_TOKEN)", env("WHATSAPP_TOKEN"), "Token permanente de un usuario del sistema en Meta Business."],
    ["Id del número (WHATSAPP_PHONE_NUMBER_ID)", env("WHATSAPP_PHONE_NUMBER_ID"), "En Meta → WhatsApp → Configuración de la API."],
    ["Clave secreta de la app (WHATSAPP_APP_SECRET)", env("WHATSAPP_APP_SECRET"), "En Meta → Configuración de la app → Básica. Sirve para comprobar que los mensajes vienen de Meta."],
    ["Token de verificación (WHATSAPP_VERIFY_TOKEN)", env("WHATSAPP_VERIFY_TOKEN"), "Una palabra larga que tú inventas y pones igual en Meta."],
    ["Envíos programados (CRON_SECRET)", env("CRON_SECRET"), "Cualquier texto largo y secreto. Sin él no salen el resumen de la mañana ni los avisos."],
    ["Mensajes llegando desde WhatsApp", !!lastWa, lastWa ? `Último: ${ago(lastWa)}` : "Todavía no ha llegado ningún mensaje real."],
    ["Personas con número registrado", registered > 0, `${registered} ${registered === 1 ? "persona" : "personas"}`],
  ];
  const done = checks.filter((c) => c[1]).length;
  return (
    <div className="grid2">
      <div>
        <form action={saveSofiaSettings} className="card set-form">
          <div><h2 style={{ marginBottom: 2 }}>Cómo trabaja Sofía</h2><p className="muted small" style={{ margin: 0 }}>Cada cambio queda en el historial de Configuración.</p></div>
          <div>{keysOf("sofia").map((k) => <SettingField key={k} k={k} v={s[k]} />)}</div>
          <div className="set-save"><button>Guardar ajustes de Sofía</button></div>
        </form>
        <div className="card">
          <h2>Cerebro</h2>
          <dl className="sim-kv">
            <dt>Modelo</dt><dd>{SOFIA_MODEL()}</dd>
            <dt>Respaldo</dt><dd>Si Claude no puede responder algo, se reintenta solo con otro modelo.</dd>
            <dt>Esfuerzo</dt><dd>Bajo (respuestas rápidas y económicas para WhatsApp)</dd>
            <dt>Memoria</dt><dd>Recuerda las últimas 12 horas de cada conversación</dd>
          </dl>
        </div>
      </div>
      <div>
        <div className="card">
          <div className="setup-head"><h2>Conexión</h2><span className={"pill " + (done === checks.length ? "in" : "low")}>{done} de {checks.length} listos</span></div>
          <div className="meter big" aria-hidden><i style={{ width: `${(done / checks.length) * 100}%` }} /></div>
          <ul className="setup-list">{checks.map(([t, ok, help]) => (
            <li key={t} className={ok ? "ok" : ""}><span className="setup-dot" aria-hidden>{ok ? "✓" : ""}</span><div><b>{t}</b><div className="small muted">{help}</div></div></li>
          ))}</ul>
          <p className="small muted">Las claves se ponen en Vercel → Settings → Environment Variables (nunca en el chat). Después hay que volver a desplegar. Aquí solo se ve si existen, nunca su valor.</p>
          <label className="small"><b>URL del webhook para Meta</b><input readOnly value={url} className="mono" /></label>
          <p className="small muted">En Meta, suscribe el webhook al campo <code>messages</code>. WhatsApp {whatsappConfigured() ? "está configurado." : "aún no está configurado."}</p>
        </div>
        <div className="card">
          <h2>Pasos para conectar el número</h2>
          <ol className="small guide">
            <li>En developers.facebook.com crea una app de tipo <b>Business</b> y agrega el producto <b>WhatsApp</b>.</li>
            <li>Mientras llega la SIM, prueba con el <b>número de prueba</b> que da Meta (hasta 5 números verificados).</li>
            <li>Con la SIM: <b>no instales WhatsApp normal</b> en ese número. Agrégalo en Meta y verifícalo por SMS o llamada.</li>
            <li>Configura el webhook con la URL de arriba y tu token de verificación; suscríbete a <code>messages</code>.</li>
            <li>Crea un usuario del sistema en Meta Business con permiso <code>whatsapp_business_messaging</code> y genera el token permanente.</li>
            <li>Pon las 5 variables en Vercel y vuelve a desplegar.</li>
            <li>Registra el celular de cada persona en <Link href="/users">Usuarios</Link> y prueba escribiendo «hola».</li>
          </ol>
        </div>
      </div>
    </div>
  );
}

/** What Sofía can do for each role, built from the same rules she uses. */
function Capabilities() {
  const roles: Role[] = ["admin", "bodega", "vendedor"];
  const sets = new Map(roles.map((r) => [r, new Set(toolsFor({ id: 0, name: "", role: r, locationId: null }).map((t) => t.name))]));
  const all = toolsFor({ id: 0, name: "", role: "admin", locationId: null }).map((t) => t.name);
  const changes = all.filter((n) => n.startsWith("proponer_"));
  const lookups = all.filter((n) => !n.startsWith("proponer_"));
  const row = (n: string) => (
    <tr key={n}><td>{(TOOL_LABEL[n] ?? n).replace(/^Preparar /, "")}</td>
      {roles.map((r) => <td key={r} className="num">{sets.get(r)!.has(n) ? <span className="cap-yes" aria-label="Sí">✓</span> : <span className="muted" aria-label="No">—</span>}</td>)}</tr>
  );
  return (
    <div className="card flush">
      <div className="card-head"><h2>Qué puede hacer Sofía por cada rol</h2><span className="small muted">Lo mismo que cada rol puede hacer en la app</span></div>
      <div className="grid2 cap-grid">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Cambios (siempre con «¿Confirmo?»)</th>{roles.map((r) => <th key={r} className="num">{ROLE_LABEL[r]}</th>)}</tr></thead>
          <tbody>{changes.map(row)}</tbody>
        </table></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Consultas</th>{roles.map((r) => <th key={r} className="num">{ROLE_LABEL[r]}</th>)}</tr></thead>
          <tbody>{lookups.map(row)}</tbody>
        </table></div>
      </div>
      <p className="small muted pad">Solo en la app: recibir un contenedor con costos, aprobar conteos, anular despachos o pagos, cambiar costos, usuarios y configuración. Los pagos y precios se pueden apagar en Ajustes.</p>
    </div>
  );
}

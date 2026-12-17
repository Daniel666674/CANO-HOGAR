import Link from "next/link";
import { ROLE_LABEL } from "@/lib/auth";
import type { Role } from "@/db/schema";
import { keysOf, type Settings } from "@/lib/settings";
import { baseUrl } from "@/lib/whatsapp";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { formatPhone } from "@/lib/sofia/phone";
import { buildDigest, buildUrgent, isSunday, lastNoticeByUser, noticeLog, recentKeys, splitDocs } from "@/lib/sofia/notices";
import { SettingField } from "@/components/SettingField";
import { cancelWatchAction, saveNoticeSettings, savePilotSettings, sendNoticeNow, toggleNotice } from "../actions";
import { activeWatches } from "@/lib/sofia/watches";
import { ago, Chips, dayTime, WaText } from "./shared";

type Person = { id: number; name: string; role: Role; phone: string | null; active: boolean; sofiaEnabled: boolean; sofiaDigest: boolean; sofiaAlerts: boolean; sofiaAutopilot: boolean; locationId: number | null };

const STATUS: Record<string, [string, string]> = {
  sent: ["Enviado", "in"], delivered: ["Entregado al responder", "in"], queued: ["Plantilla enviada · espera respuesta", "low"],
  failed: ["Falló", "out"], expired: ["Venció sin respuesta", ""],
};
const KIND: Record<string, string> = { resumen: "Resumen", alerta: "Aviso urgente", manual: "Resumen (envío manual)", aviso: "Recordatorio o aviso pedido", camara: "Cámaras", piloto: "Piloto automático", guardian: "Revisión de la noche", caja: "Caja" };

export const TEMPLATE_TEXT = "Hola {{1}}, Sofía tiene {{2}} novedades de Cano Hogar para ti. Responde *ver* para recibirlas.";

export async function NoticesTab({ team, s, sp }: { team: Person[]; s: Settings; sp: { ver?: string; h?: string } }) {
  const people = team.filter((u) => u.active && u.phone && u.sofiaEnabled);
  const missing = team.filter((u) => u.active && (!u.phone || !u.sofiaEnabled));
  const pick = people.find((u) => u.id === Number(sp.ver)) ?? people.find((u) => u.sofiaDigest) ?? people[0];
  const base = await baseUrl();
  const [last, log, digest, urgent, watches] = await Promise.all([
    lastNoticeByUser(), noticeLog(sp.h === "fallas" ? 200 : 60),
    pick ? buildDigest(pick, { base }) : Promise.resolve(null),
    pick && pick.role !== "vendedor" ? recentKeys(pick.id).then((already) => buildUrgent(pick, { base, already })) : Promise.resolve(null),
    activeWatches(),
  ]);
  const names = new Map(team.map((u) => [u.id, u.name]));
  const rows = sp.h === "fallas" ? log.filter((n) => n.status === "failed") : log;
  const digestOn = people.filter((u) => u.sofiaDigest).length;
  const alertsOn = people.filter((u) => u.sofiaAlerts && u.role !== "vendedor").length;
  const failed = log.filter((n) => n.status === "failed" && Date.now() - n.createdAt.getTime() < 7 * 864e5).length;
  const cron = !!process.env.CRON_SECRET;
  const ready = s.sofia_notices && whatsappConfigured() && cron;
  const back = `/sofia?tab=avisos${pick ? `&ver=${pick.id}` : ""}`;

  return (
    <>
      <div className="stats">
        <div className="stat"><span>Reciben el resumen</span><b>{digestOn}</b><small>de {people.length} con WhatsApp</small></div>
        <div className="stat"><span>Reciben avisos urgentes</span><b>{alertsOn}</b><small>durante el día</small></div>
        <div className={"stat" + (failed ? " warn" : "")}><span>Fallas en 7 días</span><b>{failed}</b><small>{failed ? <Link href="/sofia?tab=avisos&h=fallas">ver cuáles</Link> : "todo salió bien"}</small></div>
      </div>

      <div className={"card notice-state " + (ready ? "ok" : "warn")}>
        <div>
          <b>{ready ? "Los avisos están activos" : "Los avisos aún no salen"}</b>
          <ul className="small notice-checks">
            <li className={s.sofia_notices ? "ok" : ""}>{s.sofia_notices ? "✓" : "✗"} Avisos encendidos en Ajustes (abajo)</li>
            <li className={whatsappConfigured() ? "ok" : ""}>{whatsappConfigured() ? "✓" : "✗"} WhatsApp conectado</li>
            <li className={cron ? "ok" : ""}>{cron ? "✓" : "✗"} Envío programado: variable <code>CRON_SECRET</code> en Vercel {cron ? "" : "(cualquier texto largo y secreto; luego volver a desplegar)"}</li>
            <li className={s.sofia_template ? "ok" : ""}>{s.sofia_template ? "✓" : "–"} Plantilla en Meta para escribir primero {s.sofia_template ? <>(<code>{s.sofia_template}</code>, debe estar aprobada)</> : "(sin ella solo escribe a quien habló en las últimas 24 h)"}</li>
          </ul>
        </div>
        <div className="small notice-when">
          <b>Cuándo salen</b>
          <div>☀️ Resumen: entre 6 y 7 a. m.</div>
          <div>⚠️ Avisos urgentes nuevos: hacia las 12 m. y las 4 p. m.</div>
          <div className="muted">De lunes a sábado. {isSunday() ? "Hoy es domingo: no sale nada." : ""}</div>
        </div>
      </div>

      <div className="grid2 notice-grid">
        <div className="card flush">
          <div className="card-head"><h2>Quién recibe qué</h2><Link href="/users" className="small">Números en Usuarios</Link></div>
          {people.length === 0 ? <div className="empty"><b>Nadie tiene WhatsApp registrado</b>Agrega el celular de cada persona en <Link href="/users">Usuarios</Link>.</div> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Persona</th><th>Resumen</th><th>Urgentes</th><th title="El dueño: lista de acciones de cada mañana, revisión de la noche y avisos de caja">Piloto</th><th>Último</th><th /></tr></thead>
              <tbody>{people.map((u) => {
                const l = last.get(u.id);
                return (
                  <tr key={u.id} className={pick?.id === u.id ? "row-on" : ""}>
                    <td><b>{u.name}</b><div className="small muted">{ROLE_LABEL[u.role]} · {formatPhone(u.phone!)}</div></td>
                    <td><Toggle id={u.id} field="digest" on={u.sofiaDigest} back={back} /></td>
                    <td>{u.role === "vendedor" ? <span className="small muted" title="Los vendedores reciben sus números en el resumen">solo resumen</span> : <Toggle id={u.id} field="alerts" on={u.sofiaAlerts} back={back} />}</td>
                    <td>{u.role === "admin" ? <Toggle id={u.id} field="autopilot" on={u.sofiaAutopilot} back={back} /> : <span className="small muted">—</span>}</td>
                    <td className="small nowrap">{l ? <><span className={"dot " + (STATUS[l.status]?.[1] ?? "")} aria-hidden /> {ago(l.at)}</> : <span className="muted">nunca</span>}</td>
                    <td><Link href={`/sofia?tab=avisos&ver=${u.id}`} className="small nowrap">{pick?.id === u.id ? "Viendo ▸" : "Vista previa"}</Link></td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
          {missing.length > 0 && <p className="small muted pad">Sin avisos ({missing.length}): {missing.map((u) => u.name).join(", ")} — sin número o con el acceso a Sofía pausado.</p>}
        </div>

        <div className="card">
          <div className="card-head tight"><h2>Lo que recibiría {pick ? pick.name.split(" ")[0] : ""}</h2>{pick && <span className="pill">{ROLE_LABEL[pick.role]}</span>}</div>
          {!pick ? <div className="empty"><b>Sin vista previa</b>Primero registra un número.</div> : (
            <>
              <p className="small muted" style={{ marginTop: 0 }}>Hecho ahora mismo con los datos reales. Así le llegaría el resumen de mañana.</p>
              <div className="sofia-chat preview"><div className="bubble her"><b className="who">☀️ Resumen de la mañana</b><p><WaText text={digest!.body} /></p></div>
                {urgent ? <div className="bubble her"><b className="who">⚠️ Aviso urgente (aún no enviado)</b><p><WaText text={urgent.body} /></p></div>
                  : pick.role !== "vendedor" && <div className="chat-step">Sin avisos urgentes nuevos para esta persona.</div>}
              </div>
              <div className="notice-send">
                <form action={sendNoticeNow}><input type="hidden" name="id" value={pick.id} /><input type="hidden" name="kind" value="resumen" /><input type="hidden" name="back" value={back} />
                  <button className="sm" disabled={!whatsappConfigured()}>Enviarle el resumen ahora</button></form>
                {urgent && <form action={sendNoticeNow}><input type="hidden" name="id" value={pick.id} /><input type="hidden" name="kind" value="alerta" /><input type="hidden" name="back" value={back} />
                  <button className="sm ghost" disabled={!whatsappConfigured()}>Enviarle los avisos urgentes</button></form>}
              </div>
              <p className="small muted">{whatsappConfigured() ? "El envío es real: le llega por WhatsApp." : "Cuando WhatsApp esté conectado podrás enviarlo de verdad."} También puede escribirle «resumen» a Sofía cuando quiera.</p>
            </>
          )}
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Recordatorios y avisos pedidos</h2><span className="muted small">{watches.length} pendiente{watches.length === 1 ? "" : "s"}</span></div>
        {watches.length === 0 ? <div className="empty"><b>Nadie tiene avisos pendientes</b>Por WhatsApp: «recuérdame el jueves a las 3 llamar a Marta», «avísame cuando llegue el contenedor…», «avísame si la cobija gris baja de 20». Sofía los revisa cada hora, de 6 a. m. a 10 p. m.</div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Para</th><th>Qué</th><th>Cuándo</th><th></th></tr></thead>
            <tbody>{watches.map((w) => (
              <tr key={w.id}>
                <td className="nowrap">{w.who}</td>
                <td className="wrap">{w.kind === "recordatorio" ? "⏰ " : w.kind === "contenedor" ? "🚢 " : "📉 "}{w.text}</td>
                <td className="small nowrap">{w.dueAt ? dayTime(w.dueAt) : "cuando pase"}</td>
                <td><form action={cancelWatchAction}><input type="hidden" name="id" value={w.id} /><input type="hidden" name="back" value={back} /><button className="ghost sm" aria-label={`Cancelar: ${w.text}`}>Cancelar</button></form></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Historial de avisos</h2>
          <Chips items={[["", "Todos"], ["fallas", "Fallas"]]} current={sp.h ?? ""} href={(v) => `/sofia?tab=avisos${v ? `&h=${v}` : ""}`} /></div>
        {rows.length === 0 ? <div className="empty"><b>{sp.h === "fallas" ? "Ninguna falla" : "Todavía no ha salido ningún aviso"}</b>{sp.h ? "" : "Cuando salga el primero, queda aquí con lo que decía y si llegó."}</div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Cuándo</th><th>Para</th><th>Qué</th><th>Estado</th><th>Mensaje</th></tr></thead>
            <tbody>{rows.map((n) => {
              const [label, cls] = STATUS[n.status] ?? [n.status, ""];
              return (
                <tr key={n.id}>
                  <td className="small nowrap">{dayTime(n.createdAt)}</td>
                  <td className="nowrap">{names.get(n.userId) ?? "—"}</td>
                  <td className="small">{KIND[n.kind] ?? n.kind}{n.via === "plantilla" ? " · plantilla" : ""}</td>
                  <td><span className={"pill " + cls}>{label}</span>{n.error && <div className="small" style={{ color: "var(--out)" }}>{n.error}</div>}</td>
                  <td className="wrap"><details><summary className="small">{n.body.split("\n").find((x) => x.trim() && !x.startsWith("☀️") && !x.startsWith("⚠️"))?.slice(0, 70) ?? "ver"}</summary><div className="notice-body"><WaText text={splitDocs(n.body).text} />{splitDocs(n.body).docs.length ? <p className="small muted">📄 Con {splitDocs(n.body).docs.length > 1 ? "los informes del mes" : "el informe del mes"} en PDF</p> : null}</div></details></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </div>

      <div className="grid2">
        <form action={saveNoticeSettings} className="card set-form">
          <div><h2 style={{ marginBottom: 2 }}>Ajustes de avisos</h2><p className="muted small" style={{ margin: 0 }}>Cada cambio queda en el historial de Configuración.</p></div>
          <div>{keysOf("sofia_avisos").map((k) => <SettingField key={k} k={k} v={s[k]} />)}</div>
          <div className="set-save"><button>Guardar ajustes de avisos</button></div>
        </form>
        <form action={savePilotSettings} className="card set-form">
          <div><h2 style={{ marginBottom: 2 }}>Piloto automático</h2><p className="muted small" style={{ margin: 0 }}>Solo le llega a quien tenga «Piloto» encendido arriba (el dueño). Nada con dinero se hace sin su «sí».</p></div>
          <div>{keysOf("sofia_piloto").map((k) => <SettingField key={k} k={k} v={s[k]} />)}</div>
          <div className="set-save"><button>Guardar piloto automático</button></div>
        </form>
        <div className="card">
          <h2>Crear la plantilla en Meta (una sola vez)</h2>
          <p className="small">WhatsApp no deja que una empresa escriba primero con texto libre a alguien que no le ha escrito en las últimas 24 horas. Para eso se usa una plantilla aprobada; la persona responde «ver» y Sofía le manda el resumen completo.</p>
          <ol className="small guide">
            <li>En Meta Business → WhatsApp Manager → <b>Plantillas de mensajes</b> → Crear plantilla.</li>
            <li>Categoría <b>Utilidad</b>, nombre <code>{s.sofia_template || "sofia_aviso"}</code>, idioma <b>Español</b> (código <code>{s.sofia_template_lang}</code>).</li>
            <li>En el cuerpo pega exactamente:<pre className="tpl">{TEMPLATE_TEXT}</pre>Ejemplos para Meta: {"{{1}}"} = Jesús, {"{{2}}"} = 3.</li>
            <li>Envíala a revisión. Suele aprobarse en minutos u horas.</li>
          </ol>
          <p className="small muted">Cada plantilla enviada tiene un costo pequeño en Meta (categoría utilidad). Los días sin nada urgente, Sofía no gasta plantillas: solo escribe «todo en orden» a quien habló con ella en las últimas 24 horas.</p>
        </div>
      </div>
    </>
  );
}

function Toggle({ id, field, on, back }: { id: number; field: "digest" | "alerts" | "autopilot"; on: boolean; back: string }) {
  return (
    <form action={toggleNotice} className="inline">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="field" value={field} /><input type="hidden" name="on" value={on ? "0" : "1"} /><input type="hidden" name="back" value={back} />
      <button className={"tgl" + (on ? " on" : "")} role="switch" aria-checked={on} aria-label={field === "digest" ? "Resumen diario" : field === "autopilot" ? "Piloto automático" : "Avisos urgentes"}><i /></button>
    </form>
  );
}

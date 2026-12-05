import { requireUser } from "@/lib/session";
import { MIN_PASSWORD } from "@/lib/password";
import { ROLE_LABEL } from "@/lib/auth";
import { changePassword, signOutEverywhere, startTotp, cancelTotp, confirmTotp, disableTotp } from "@/lib/account-actions";
import { totpSetupData } from "@/lib/totp-setup";
import { device, recentEvents } from "@/lib/security";
import { EventPill } from "@/components/security-ui";
import { dateTime } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { PasskeyRegister } from "@/components/Passkey";
import { listPasskeys } from "@/lib/passkeys";
import { removeMyPasskey, renameMyPasskey } from "@/lib/passkey-actions";
import { getAllSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function Account({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  const setup = !me.totpEnabled && one(sp.totp) === "setup" ? await totpSetupData(me.id) : null;
  const [events, keys, settings] = await Promise.all([recentEvents({ userId: me.id, limit: 12 }), listPasskeys(me.id), getAllSettings()]);

  return (
    <>
      <PageHead title="Mi cuenta" sub={`${me.name} · usuario ${me.username} · ${ROLE_LABEL[me.role]}`} />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card" id="huella">
        <h2>Entrar con huella o Face ID {keys.length ? <span className="pill ok">{keys.length} {keys.length === 1 ? "dispositivo" : "dispositivos"}</span> : <span className="pill low">Sin activar</span>}</h2>
        {!settings.passkeys_enabled ? (
          <p className="muted">Un administrador apagó el ingreso con huella o Face ID en Configuración. Mientras tanto entras con tu contraseña{keys.length ? "; tus dispositivos quedan guardados para cuando se vuelva a encender" : ""}.</p>
        ) : (
          <>
            <p className="muted" style={{ marginTop: 0 }}>Entra tocando el lector de huella o mirando la cámara, sin escribir la contraseña. Tu huella o rostro nunca salen del celular: el dispositivo solo confirma que eres tú. {me.totpEnabled ? "Reemplaza también el código de 6 dígitos." : ""}</p>
            <PasskeyRegister label={keys.length ? "Activar también en este dispositivo" : "Activar en este dispositivo"} />
          </>
        )}
        {keys.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 12 }}><table>
            <thead><tr><th>Dispositivo</th><th className="hide-sm">Activado</th><th>Último uso</th><th /></tr></thead>
            <tbody>{keys.map((k) => (
              <tr key={k.id}>
                <td>
                  <details className="edit"><summary><b>{k.name}</b>{k.backedUp ? <span className="pill" title="Guardado en la nube del celular (iCloud o Google): funciona en tus otros equipos con la misma cuenta"> sincronizado</span> : null}</summary>
                    <form action={renameMyPasskey} className="inline" style={{ marginTop: 6 }}>
                      <input type="hidden" name="id" value={k.id} />
                      <input name="name" defaultValue={k.name} maxLength={60} aria-label="Nombre del dispositivo" style={{ width: 180 }} />
                      <button className="ghost sm">Guardar</button>
                    </form>
                  </details>
                </td>
                <td className="hide-sm small">{dateTime(k.createdAt)}</td>
                <td className="small">{k.lastUsedAt ? dateTime(k.lastUsedAt) : <span className="muted">Nunca</span>}</td>
                <td className="num"><form action={removeMyPasskey}><input type="hidden" name="id" value={k.id} /><button className="danger sm">Quitar</button></form></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="muted small" style={{ marginBottom: 0 }}>¿Perdiste o cambiaste el celular? Quítalo de esta lista (o pide a un administrador que lo haga) y nadie podrá entrar con él.</p>
      </div>

      <div className="grid2" style={{ alignItems: "start" }}>
        <div className="card">
          <h2>Cambiar mi contraseña</h2>
          <form action={changePassword} className="fields" style={{ gridTemplateColumns: "1fr" }}>
            <input type="hidden" name="username" value={me.username} autoComplete="username" />
            <label>Contraseña actual<input name="current" type="password" required autoComplete="current-password" /></label>
            <label>Nueva contraseña<input name="next" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
            <label>Repite la nueva<input name="again" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
            <button>Guardar</button>
          </form>
          <p className="muted small" style={{ marginBottom: 0 }}>Mínimo {MIN_PASSWORD} caracteres, sin tu nombre ni usuario. Al cambiarla se cierra la sesión en tus otros dispositivos.</p>
        </div>

        <div className="card" id="dos-pasos">
          <h2>Verificación en dos pasos {me.totpEnabled ? <span className="pill ok">Activa</span> : <span className="pill low">Apagada</span>}</h2>
          {me.totpEnabled ? (
            <>
              <p className="muted">Al ingresar te pedimos la contraseña y un código de 6 dígitos de la aplicación de tu celular. Aunque alguien conozca tu contraseña, no puede entrar sin tu celular.</p>
              <details className="edit"><summary>Desactivar</summary>
                <form action={disableTotp} className="fields" style={{ gridTemplateColumns: "1fr", marginTop: 8 }}>
                  <label>Tu contraseña<input name="password" type="password" required autoComplete="current-password" /></label>
                  <button className="danger">Desactivar verificación en dos pasos</button>
                </form>
              </details>
            </>
          ) : setup ? (
            <>
              <ol className="small" style={{ paddingLeft: 18 }}>
                <li>Instala <b>Google Authenticator</b> o <b>Microsoft Authenticator</b> en tu celular.</li>
                <li>Toca «+» y escanea este código:</li>
              </ol>
              <div className="qr" dangerouslySetInnerHTML={{ __html: setup.svg }} />
              <p className="small muted">¿No puedes escanear? Escribe esta clave en la aplicación: <code className="totp-key">{setup.key}</code></p>
              <form action={confirmTotp} className="fields" style={{ gridTemplateColumns: "1fr" }}>
                <label>3. Escribe el código de 6 dígitos que aparece<input name="code" required inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123 456" /></label>
                <button>Activar</button>
              </form>
              <form action={cancelTotp}><button className="link small">Cancelar</button></form>
            </>
          ) : (
            <>
              <p className="muted">Agrega una segunda protección: además de la contraseña, un código que cambia cada 30 segundos en tu celular. {me.role === "admin" ? <b>Recomendado para administradores, que ven la información financiera.</b> : null}</p>
              <form action={startTotp}><button>Activar verificación en dos pasos</button></form>
            </>
          )}
        </div>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Mi actividad reciente</h2>
          <form action={signOutEverywhere}><button className="ghost sm">Cerrar sesión en los demás dispositivos</button></form>
        </div>
        <div className="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Evento</th><th className="hide-sm">Dispositivo</th><th className="hide-sm">IP</th></tr></thead>
          <tbody>{events.map((e) => (
            <tr key={e.id}><td>{dateTime(e.at)}</td><td><EventPill event={e.event} /></td><td className="hide-sm">{device(e.userAgent)}</td><td className="hide-sm muted small">{e.ip ?? "—"}</td></tr>
          ))}</tbody>
        </table></div>
        <p className="muted small" style={{ padding: "0 16px 14px", margin: 0 }}>Si ves un ingreso que no reconoces, cambia tu contraseña de inmediato y avisa al administrador.</p>
      </div>
    </>
  );
}

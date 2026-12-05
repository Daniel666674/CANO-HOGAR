import Link from "next/link";
import { cookies } from "next/headers";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { requireUser } from "@/lib/session";
import { DEFS, GROUPS, company, getAllSettings, keysOf, labelOf, recentChanges, show, type GroupKey, type SettingKey, type Settings } from "@/lib/settings";
import { THEMES, THEME_COOKIE, themeOf } from "@/lib/theme";
import { dateTime } from "@/lib/format";
import { one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";
import { saveSettingsGroup, setTheme } from "./actions";

export const dynamic = "force-dynamic";

const ADMIN_TABS: [string, string][] = [["empresa", "Empresa"], ["ventas", "Ventas y cartera"], ["inventario", "Inventario y compras"], ["seguridad", "Seguridad"], ["apariencia", "Apariencia"], ["sistema", "Sistema"], ["historial", "Historial de cambios"]];
const USER_TABS: [string, string][] = [["apariencia", "Apariencia"], ["sistema", "Mi cuenta y ayuda"]];

/** What goes after the number (días, %, pesos). */
const UNIT: Partial<Record<SettingKey, string>> = {
  default_credit_days: "días", overdue_bad_days: "días de vencida", safety_days: "días", cover_days: "días", dead_days: "días", session_days: "días",
  recount_pct: "%", adjust_approval_pesos: "pesos",
};

function Field({ k, v }: { k: SettingKey; v: string | number | boolean }) {
  const d = DEFS[k] as (typeof DEFS)[SettingKey] & { help?: string; placeholder?: string; maxLen?: number; min?: number; max?: number; required?: boolean };
  const id = `f-${k}`;
  const info = <div><label htmlFor={id} style={{ display: "contents" }}><b>{d.label}</b></label>{d.help && <small>{d.help}</small>}</div>;
  if (d.kind === "bool") return (
    <div className="set-row">{info}<div><label className="switch"><input id={id} type="checkbox" name={k} defaultChecked={!!v} /><span className="on">Activado</span><span className="off">Apagado</span></label></div></div>
  );
  if (d.kind === "longtext") return (
    <div className="set-row">{info}<div><textarea id={id} name={k} defaultValue={String(v)} placeholder={d.placeholder} maxLength={d.maxLen} rows={3} /></div></div>
  );
  if (d.kind === "text") return (
    <div className="set-row">{info}<div><input id={id} name={k} defaultValue={String(v)} placeholder={d.placeholder} maxLength={d.maxLen} required={d.required} /></div></div>
  );
  const shown = d.kind === "money" ? new Intl.NumberFormat("es-CO").format(Number(v)) : String(v).replace(".", ",");
  return (
    <div className="set-row">{info}<div className="unit">
      {d.kind === "money" && <span>$</span>}
      <input id={id} name={k} defaultValue={shown} inputMode={d.kind === "pct" ? "decimal" : "numeric"} required />
      {UNIT[k] && d.kind !== "money" && <span>{UNIT[k]}</span>}
    </div></div>
  );
}

function GroupForm({ g, s }: { g: GroupKey; s: Settings }) {
  const keys = keysOf(g);
  return (
    <form action={saveSettingsGroup} className="card set-form">
      <input type="hidden" name="group" value={g} />
      <div><h2 style={{ marginBottom: 2 }}>{GROUPS[g].title}</h2><p className="muted small" style={{ margin: 0 }}>{GROUPS[g].sub}</p></div>
      <div>{keys.map((k) => <Field key={k} k={k} v={s[k]} />)}</div>
      <div className="set-save"><button>Guardar {GROUPS[g].title.toLowerCase()}</button><span className="muted small">Solo se guarda lo que cambies; cada cambio queda en el historial.</span></div>
    </form>
  );
}

async function CompanyPreview() {
  const co = await company();
  return (
    <div className="card">
      <h2>Así se ve en remisiones y PDF</h2>
      <div className="doc-co" style={{ padding: 14, border: "1px dashed var(--line)", borderRadius: 10, background: "#fffdf9", color: "#76695a" }}>
        <img src="/brand/logo-gold.png" alt={co.name} className="doc-logo" style={{ width: 130 }} />
        <div style={{ font: "700 20px/1.2 var(--display)", color: "#8a6418" }}>{co.name}</div>
        {co.idLine ? <div>{co.idLine}</div> : <div style={{ fontStyle: "italic" }}>Agrega razón social y NIT</div>}
        {co.contactLine && <div>{co.contactLine}</div>}
        {co.paymentInfo && <div style={{ marginTop: 8, color: "#231a12" }}><b>Datos para pago:</b> {co.paymentInfo}</div>}
        <div style={{ marginTop: 8, fontSize: 10 }}>{co.docFooter}</div>
      </div>
      <p className="muted small" style={{ marginBottom: 0 }}>El nombre comercial también se usa en los mensajes de WhatsApp («le saludamos de …»).</p>
    </div>
  );
}

async function SystemInfo({ admin }: { admin: boolean }) {
  const links: [string, string, string][] = admin ? [
    ["/users", "Usuarios", "Quién entra, con qué rol y bodega. Seguridad y accesos."],
    ["/locations", "Bodegas", "Bodegas y puntos de despacho."],
    ["/", "Metas de ventas", "En Resumen → «¿Cómo va el mes?» → Metas."],
    ["/data", "Respaldo y datos", "Descarga todo en Excel o importa productos."],
    ["/scanner", "Probar lector", "Revisa que el lector de códigos funcione."],
    ["/account", "Mi cuenta", "Tu contraseña, huella / Face ID y verificación."],
    ["/help", "Ayuda", "Preguntas frecuentes."],
  ] : [
    ["/account", "Mi cuenta", "Tu contraseña, huella / Face ID y verificación."],
    ["/help", "Ayuda", "Preguntas frecuentes."],
  ];
  const stats = admin ? (await db.execute<{ users: number; products: number; passkeys: number; orders: number }>(sql`
    select (select count(*) from users where active)::int as users, (select count(*) from products where active)::int as products,
      (select count(*) from passkeys)::int as passkeys, (select count(*) from orders)::int as orders`))[0] : null;
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7);
  return (
    <>
      <div className="set-hub" style={{ marginBottom: 16 }}>{links.map(([href, t, d]) => <Link key={href + t} href={href}><b>{t}</b><small>{d}</small></Link>)}</div>
      {stats && (
        <div className="stats">
          <div className="stat"><span>Personas activas</span><b>{stats.users}</b></div>
          <div className="stat"><span>Productos activos</span><b>{stats.products}</b></div>
          <div className="stat"><span>Pedidos registrados</span><b>{stats.orders}</b></div>
          <div className="stat"><span>Dispositivos con huella / Face ID</span><b>{stats.passkeys}</b></div>
        </div>
      )}
      <p className="muted small">Versión {sha ?? "local"} · Los datos se guardan en una base de datos en la nube con copias automáticas.</p>
    </>
  );
}

export default async function SettingsPage({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  const admin = me.role === "admin";
  const tabs = admin ? ADMIN_TABS : USER_TABS;
  const tab = tabs.some(([t]) => t === one(sp.tab)) ? one(sp.tab)! : tabs[0][0];
  const s = await getAllSettings();
  const theme = themeOf((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <>
      <PageHead title="Configuración" sub={admin ? "Datos de la empresa, reglas del negocio, seguridad y apariencia." : "Apariencia de este dispositivo y tu cuenta."} />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <nav className="set-tabs" aria-label="Secciones">
        {tabs.map(([t, label]) => <Link key={t} href={`/settings?tab=${t}`} className={t === tab ? "on" : ""} aria-current={t === tab ? "page" : undefined}>{label}</Link>)}
      </nav>

      {tab === "empresa" && admin && <div className="grid2"><GroupForm g="empresa" s={s} /><CompanyPreview /></div>}
      {(tab === "ventas" || tab === "inventario") && admin && <GroupForm g={tab} s={s} />}
      {tab === "seguridad" && admin && (
        <>
          <GroupForm g="seguridad" s={s} />
          <div className="card">
            <h2>Cómo funciona la huella o Face ID</h2>
            <p className="muted" style={{ marginTop: 0 }}>Cada persona la activa en <Link href="/account#huella">Mi cuenta</Link> desde su celular o computador. El dispositivo guarda una llave que solo se abre con su dedo, su rostro o el bloqueo de pantalla; la huella nunca sale del dispositivo ni llega a nuestro servidor.</p>
            <ul className="small" style={{ paddingLeft: 18, marginBottom: 0 }}>
              <li>Reemplaza la contraseña y el código de 6 dígitos (ya cuenta como verificación en dos pasos).</li>
              <li>Si alguien pierde el celular, quítalo en <Link href="/users">Usuarios</Link> → Opciones → «Quitar huellas / Face ID».</li>
              <li>Desactivar a una persona también le bloquea la huella al instante.</li>
            </ul>
          </div>
        </>
      )}
      {tab === "apariencia" && (
        <form action={setTheme} className="card" style={{ maxWidth: 520 }}>
          <h2>Apariencia en este dispositivo</h2>
          <div className="choice">{THEMES.map(([v, label]) => (
            <label key={v}><input type="radio" name="theme" value={v} defaultChecked={theme === v} /> {label}</label>
          ))}</div>
          <p className="muted small">El modo oscuro cansa menos la vista de noche y ahorra batería en celulares con pantalla OLED. Cada dispositivo guarda su propia elección.</p>
          <button>Guardar</button>
        </form>
      )}
      {tab === "sistema" && <SystemInfo admin={admin} />}
      {tab === "historial" && admin && <History />}
    </>
  );
}

async function History() {
  const rows = await recentChanges(60);
  return (
    <div className="card flush">
      <div className="card-head"><h2>Últimos cambios en la configuración</h2></div>
      {rows.length === 0 ? <p className="muted" style={{ padding: "0 18px 14px" }}>Todavía no se ha cambiado nada: se están usando los valores iniciales.</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Quién</th><th>Ajuste</th><th>Antes</th><th>Ahora</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td className="small">{dateTime(r.at)}</td><td>{r.name ?? "—"}</td><td className="wrap" style={{ minWidth: 200 }}>{labelOf(r.key)}</td>
              <td className="muted wrap">{show(r.key, r.oldValue)}</td><td className="wrap"><b>{show(r.key, r.newValue)}</b></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

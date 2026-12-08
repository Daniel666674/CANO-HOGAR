import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { locations, passkeys, users } from "@/db/schema";
import { passkeyCounts } from "@/lib/passkeys";
import { requireAdmin } from "@/lib/session";
import { hashPassword, MIN_PASSWORD, passwordProblem } from "@/lib/password";
import { ROLE_LABEL } from "@/lib/auth";
import { bumpSessions, device, failuresSince, lockedUsernames, logEvent, recentEvents } from "@/lib/security";
import { msg, one, type SP } from "@/lib/params";
import { dateTime } from "@/lib/format";
import { Flash, PageHead } from "@/components/ui";
import { EventPill } from "@/components/security-ui";
import { PasswordField } from "@/components/PasswordField";
import { formatPhone, normalizePhone } from "@/lib/sofia/phone";

export const dynamic = "force-dynamic";

const back = "/users";
const role = z.enum(["admin", "bodega", "vendedor"]);
const username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, "El usuario debe tener 3 a 30 letras o números, sin espacios ni tildes");
const newUser = z.object({ name: z.string().trim().min(1, "Escribe el nombre").max(80), username, password: z.string(), role, locationId: z.string().optional(), phone: z.string().optional() });

/** The WhatsApp number Sofía recognizes: valid and not used by someone else. Returns the error or the value. */
async function phoneFor(raw: string | undefined | null, id?: number): Promise<{ error: string } | { phone: string | null }> {
  if (!String(raw ?? "").trim()) return { phone: null };
  const phone = normalizePhone(raw);
  if (!phone) return { error: "El celular no parece válido. Escríbelo así: 300 123 4567." };
  const [other] = await db.select({ name: users.name }).from(users).where(id ? and(eq(users.phone, phone), ne(users.id, id)) : eq(users.phone, phone));
  if (other) return { error: `Ese celular ya está registrado para ${other.name}.` };
  return { phone };
}
/** Administrators always see every warehouse. */
const locFor = (r: string, v: FormDataEntryValue | string | null | undefined) => (r === "admin" ? null : Number(v) || null);

async function otherActiveAdmins(id: number) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true), ne(users.id, id)));
  return n;
}

async function createUser(formData: FormData) {
  "use server";
  await requireAdmin();
  const p = newUser.safeParse(Object.fromEntries(formData));
  if (!p.success) redirect(msg(back, "error", p.error.issues[0].message));
  const problem = passwordProblem(p.data.password, p.data);
  if (problem) redirect(msg(back, "error", problem));
  const exists = await db.select({ id: users.id }).from(users).where(eq(users.username, p.data.username));
  if (exists.length) redirect(msg(back, "error", `Ya existe el usuario «${p.data.username}».`));
  const ph = await phoneFor(p.data.phone);
  if ("error" in ph) redirect(msg(back, "error", ph.error));
  await db.insert(users).values({ phone: ph.phone, name: p.data.name, username: p.data.username, role: p.data.role, locationId: locFor(p.data.role, p.data.locationId), passwordHash: hashPassword(p.data.password), mustChangePassword: true });
  revalidatePath(back);
  redirect(msg(back, "ok", `Usuario «${p.data.username}» creado. Entrégale la contraseña temporal en persona o por un canal privado: al entrar deberá crear la suya.`));
}

async function updateUser(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u) redirect(msg(back, "error", "Usuario no encontrado."));
  const op = String(formData.get("op"));
  const audit = (event: string) => logEvent({ userId: u.id, username: u.username, event });

  if (op === "password") {
    const pw = String(formData.get("password") ?? "");
    const problem = passwordProblem(pw, u);
    if (problem) redirect(msg(back, "error", problem));
    await db.update(users).set({ passwordHash: hashPassword(pw), mustChangePassword: true }).where(eq(users.id, id));
    await bumpSessions(id);
    await audit("password_reset");
    await logEvent({ userId: u.id, username: u.username, event: "unlocked" });
    redirect(msg(back, "ok", `Contraseña temporal de ${u.name} asignada. Se cerraron sus sesiones y al entrar deberá crear una nueva.`));
  }
  if (op === "profile") {
    const name = String(formData.get("name") ?? "").trim();
    const un = username.safeParse(formData.get("username"));
    if (!name) redirect(msg(back, "error", "Escribe el nombre."));
    if (!un.success) redirect(msg(back, "error", un.error.issues[0].message));
    const [dup] = await db.select({ id: users.id }).from(users).where(and(eq(users.username, un.data), ne(users.id, id)));
    if (dup) redirect(msg(back, "error", `Ya existe el usuario «${un.data}».`));
    const ph = await phoneFor(String(formData.get("phone") ?? ""), id);
    if ("error" in ph) redirect(msg(back, "error", ph.error));
    if (ph.phone !== u.phone) await audit(ph.phone ? "phone_set" : "phone_removed");
    await db.update(users).set({ name: name.slice(0, 80), username: un.data, phone: ph.phone }).where(eq(users.id, id));
    if (un.data !== u.username) await bumpSessions(id);
  }
  if (op === "role") {
    const r = role.safeParse(formData.get("role"));
    if (!r.success) redirect(msg(back, "error", "Rol inválido."));
    const loc = locFor(r.data, formData.get("locationId"));
    if (r.data === u.role) {
      if (loc !== u.locationId) await db.update(users).set({ locationId: loc }).where(eq(users.id, id)); // applies on the next page
    } else {
      if (u.role === "admin" && (await otherActiveAdmins(id)) === 0) redirect(msg(back, "error", "Debe quedar al menos un administrador activo."));
      await db.update(users).set({ role: r.data, locationId: loc }).where(eq(users.id, id));
      await bumpSessions(id); // the new permissions apply right away
      await audit("role_changed");
      if (id === me.id) redirect("/login");
    }
  }
  if (op === "toggle") {
    if (u.id === me.id) redirect(msg(back, "error", "No puedes desactivar tu propio usuario."));
    if (u.active && u.role === "admin" && (await otherActiveAdmins(id)) === 0) redirect(msg(back, "error", "Debe quedar al menos un administrador activo."));
    await db.update(users).set({ active: !u.active }).where(eq(users.id, id));
    if (u.active) { await bumpSessions(id); await audit("deactivated"); }
  }
  if (op === "unlock") await audit("unlocked");
  if (op === "totp") {
    await db.update(users).set({ totpEnabled: false, totpSecret: null, totpLastStep: null }).where(eq(users.id, id));
    await bumpSessions(id);
    await audit("totp_reset");
  }
  if (op === "passkeys") {
    await db.delete(passkeys).where(eq(passkeys.userId, id));
    await bumpSessions(id);
    await audit("passkey_reset");
  }
  if (op === "signout") { await bumpSessions(id); await audit("sessions_revoked"); }
  revalidatePath(back);
  redirect(msg(back, "ok", `${u.name}: cambios guardados.`));
}

export default async function Users({ searchParams }: { searchParams: SP }) {
  const me = await requireAdmin();
  const sp = await searchParams;
  const [list, locked, events, fails, locs, pkCount] = await Promise.all([
    db.select().from(users).orderBy(asc(users.name)), lockedUsernames(), recentEvents({ limit: 40 }), failuresSince(24),
    db.select().from(locations).where(eq(locations.active, true)).orderBy(asc(locations.name)), passkeyCounts(),
  ]);
  const locSelect = (def: number | null, label: string) => locs.length > 1 && (
    <select name="locationId" defaultValue={def ?? ""} aria-label={label}><option value="">Todas las bodegas</option>{locs.map((l) => <option key={l.id} value={l.id}>Solo {l.name}</option>)}</select>
  );
  list.sort((a, b) => Number(b.active) - Number(a.active));
  const admins = list.filter((u) => u.active && u.role === "admin");
  const no2fa = admins.filter((u) => !u.totpEnabled && !pkCount.get(u.id));

  return (
    <>
      <PageHead title="Usuarios y seguridad" sub="Cada persona entra con su propio usuario. Todo lo que registra queda a su nombre." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="stats">
        <div className="stat"><span>Personas con acceso</span><b>{list.filter((u) => u.active).length}</b><small>{admins.length} administradores</small></div>
        <div className={"stat" + (no2fa.length ? " warn" : " good")}><span>Administradores sin verificación fuerte</span><b>{no2fa.length}</b><small>{no2fa.length ? no2fa.map((u) => u.name.split(" ")[0]).join(", ") : "Todos con huella o código"}</small></div>
        <div className={"stat" + (fails > 10 ? " bad" : fails ? " warn" : " good")}><span>Intentos fallidos (24 h)</span><b>{fails}</b><small>{locked.size ? `${locked.size} bloqueado${locked.size > 1 ? "s" : ""} ahora` : "Nadie bloqueado"}</small></div>
      </div>

      <div className="card">
        <h2>Qué puede hacer cada rol</h2>
        <dl className="kv">
          <dt>Administrador</dt><dd>Todo: costos, márgenes, precios, cartera, pagos, conciliación, reportes de dinero, respaldos y usuarios.</dd>
          <dt>Bodega</dt><dd>Productos, existencias, pedidos y despachos, importaciones, entradas y salidas, traslados, conteos y etiquetas. No ve costos, precios, márgenes, cartera ni reportes de dinero.</dd>
          <dt>Vendedor</dt><dd>Crea pedidos a precio de lista (respetando el cupo de crédito), ve sus pedidos, los clientes, el catálogo con lo disponible y lo que viene en camino. No mueve inventario, no despacha y no ve costos, cartera ni pagos.</dd>
          {locs.length > 1 && <><dt>Bodega asignada</dt><dd>Un usuario de bodega o vendedor puede quedar limitado a una sola bodega: solo registra, despacha y cuenta allí.</dd></>}
        </dl>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Personas con acceso</h2></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Nombre</th><th>Rol</th><th>Seguridad</th><th className="hide-sm">Último ingreso</th></tr></thead>
          <tbody>{list.map((u) => (
            <tr key={u.id} style={u.active ? undefined : { opacity: .6 }}>
              <td><b>{u.name}</b>{u.id === me.id && <span className="muted small"> (tú)</span>}<div className="muted small"><code>{u.username}</code></div>
                <details><summary className="small">Opciones</summary>
                  <div className="useropts">
                    {locked.has(u.username) && <form action={updateUser}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="unlock" /><button className="sm">Desbloquear</button></form>}
                    <form action={updateUser} className="fields">
                      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="profile" />
                      <label>Nombre<input name="name" defaultValue={u.name} required /></label>
                      <label>Usuario<input name="username" defaultValue={u.username} required autoCapitalize="none" /></label>
                      <label>Celular de WhatsApp (Sofía)<input name="phone" type="tel" inputMode="tel" defaultValue={u.phone ? formatPhone(u.phone) : ""} placeholder="300 123 4567" /></label>
                      <button className="ghost sm">Guardar</button>
                    </form>
                    <form action={updateUser} className="fields">
                      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="password" />
                      <PasswordField name="password" label="Contraseña temporal" />
                      <button className="sm">Asignar contraseña temporal</button>
                    </form>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {!!pkCount.get(u.id) && <form action={updateUser}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="passkeys" /><button className="ghost sm">Quitar huellas / Face ID</button></form>}
                      {u.totpEnabled && <form action={updateUser}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="totp" /><button className="ghost sm">Quitar verificación en dos pasos</button></form>}
                      {u.id !== me.id && <form action={updateUser}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="signout" /><button className="ghost sm">Cerrar sus sesiones</button></form>}
                      {u.id !== me.id && (
                        <form action={updateUser}>
                          <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="toggle" />
                          <button className={u.active ? "danger sm" : "sm"}>{u.active ? "Desactivar acceso" : "Reactivar acceso"}</button>
                        </form>
                      )}
                    </div>
                  </div>
                </details>
              </td>
              <td>
                <form action={updateUser} className="inline">
                  <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="role" />
                  <select name="role" defaultValue={u.role} aria-label={`Rol de ${u.name}`}>{role.options.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
                  {u.role !== "admin" && locSelect(u.locationId, `Bodega de ${u.name}`)}
                  <button className="ghost sm">Cambiar</button>
                </form>
              </td>
              <td><div className="sec-pills">
                {!u.active ? <span className="pill out">Inactivo</span> : locked.has(u.username) ? <span className="pill out">Bloqueado</span> : <span className="pill ok">Activo</span>}
                {pkCount.get(u.id) ? <span className="pill in">Huella / Face ID ({pkCount.get(u.id)})</span> : null}
                {u.totpEnabled ? <span className="pill in">2 pasos</span> : !pkCount.get(u.id) ? <span className="pill">Solo contraseña</span> : null}
                {u.mustChangePassword && <span className="pill low">Contraseña temporal</span>}
                {u.phone && <span className="pill in" title={formatPhone(u.phone)}>Sofía: {formatPhone(u.phone)}</span>}
              </div></td>
              <td className="hide-sm small">{u.lastLoginAt ? dateTime(u.lastLoginAt) : <span className="muted">Nunca</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      <div className="card">
        <h2>Nuevo usuario</h2>
        <form action={createUser} className="fields">
          <label>Nombre completo<input name="name" required placeholder="Jesús Coy" /></label>
          <label>Usuario<input name="username" required placeholder="jesus" autoCapitalize="none" autoComplete="off" /></label>
          <PasswordField name="password" label="Contraseña temporal" />
          <label>Celular de WhatsApp (opcional)<input name="phone" type="tel" inputMode="tel" placeholder="300 123 4567" /></label>
          <label>Rol<select name="role" defaultValue="bodega">{role.options.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
          {locs.length > 1 && <label>Bodega{locSelect(null, "Bodega")}</label>}
          <button>Crear usuario</button>
        </form>
        <p className="muted small" style={{ marginBottom: 0 }}>La contraseña temporal sirve una sola vez: al entrar, la persona debe crear la suya (mínimo {MIN_PASSWORD} caracteres). Entrégala en persona.</p>
      </div>

      <div className="card flush">
        <div className="card-head"><h2>Registro de accesos</h2><span className="muted small">Últimos 40 eventos</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Fecha</th><th>Persona</th><th>Evento</th><th className="hide-sm">Dispositivo</th><th className="hide-sm">IP</th></tr></thead>
          <tbody>{events.map((e) => (
            <tr key={e.id}>
              <td className="small">{dateTime(e.at)}</td>
              <td>{e.name ?? <span className="muted">«{e.username}» (no existe)</span>}</td>
              <td><EventPill event={e.event} /></td>
              <td className="hide-sm small">{device(e.userAgent)}</td>
              <td className="hide-sm muted small">{e.ip ?? "—"}</td>
            </tr>
          ))}</tbody>
        </table></div>
        <p className="muted small" style={{ padding: "0 16px 14px", margin: 0 }}>Tras 5 intentos fallidos el usuario queda bloqueado 15 minutos (o hasta que lo desbloquees). Un administrador nunca ve las contraseñas.</p>
      </div>
    </>
  );
}

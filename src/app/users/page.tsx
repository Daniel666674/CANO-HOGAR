import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { hashPassword, MIN_PASSWORD } from "@/lib/password";
import { ROLE_LABEL } from "@/lib/auth";
import { msg, one, type SP } from "@/lib/params";
import { dateTime } from "@/lib/format";
import { Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

const back = "/users";
const role = z.enum(["admin", "bodega"]);
const newUser = z.object({
  name: z.string().trim().min(1, "Escribe el nombre"),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, "El usuario debe tener 3 a 30 letras o números, sin espacios"),
  password: z.string().min(MIN_PASSWORD, `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`),
  role,
});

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
  const exists = await db.select({ id: users.id }).from(users).where(eq(users.username, p.data.username));
  if (exists.length) redirect(msg(back, "error", `Ya existe el usuario «${p.data.username}».`));
  await db.insert(users).values({ name: p.data.name, username: p.data.username, role: p.data.role, passwordHash: hashPassword(p.data.password) });
  revalidatePath(back);
  redirect(msg(back, "ok", `Usuario «${p.data.username}» creado. Entrégale su contraseña en persona.`));
}

async function updateUser(formData: FormData) {
  "use server";
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  const [u] = await db.select().from(users).where(eq(users.id, id));
  if (!u) redirect(msg(back, "error", "Usuario no encontrado."));
  const op = String(formData.get("op"));

  if (op === "password") {
    const pw = String(formData.get("password") ?? "");
    if (pw.length < MIN_PASSWORD) redirect(msg(back, "error", `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`));
    await db.update(users).set({ passwordHash: hashPassword(pw) }).where(eq(users.id, id));
    redirect(msg(back, "ok", `Contraseña de ${u.name} cambiada.`));
  }
  if (op === "role") {
    const r = role.safeParse(formData.get("role"));
    if (!r.success) redirect(msg(back, "error", "Rol inválido."));
    if (u.role === "admin" && r.data !== "admin" && (await otherActiveAdmins(id)) === 0) redirect(msg(back, "error", "Debe quedar al menos un administrador activo."));
    await db.update(users).set({ role: r.data }).where(eq(users.id, id));
  }
  if (op === "toggle") {
    if (u.id === me.id) redirect(msg(back, "error", "No puedes desactivar tu propio usuario."));
    if (u.active && u.role === "admin" && (await otherActiveAdmins(id)) === 0) redirect(msg(back, "error", "Debe quedar al menos un administrador activo."));
    await db.update(users).set({ active: !u.active }).where(eq(users.id, id));
  }
  revalidatePath(back);
  redirect(msg(back, "ok", `${u.name}: cambios guardados.`));
}

export default async function Users({ searchParams }: { searchParams: SP }) {
  const me = await requireAdmin();
  const sp = await searchParams;
  const list = await db.select().from(users).orderBy(asc(users.active), asc(users.name));
  list.sort((a, b) => Number(b.active) - Number(a.active));
  return (
    <>
      <PageHead title="Usuarios" sub="Cada persona entra con su propio usuario. Todo lo que registra queda a su nombre." />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />

      <div className="card">
        <h2>Qué puede hacer cada rol</h2>
        <dl className="kv">
          <dt>Administrador</dt><dd>Todo: costos, márgenes, reportes de dinero, respaldos y usuarios.</dd>
          <dt>Bodega</dt><dd>Productos, existencias, entradas y salidas, traslados, conteos y etiquetas. No ve costos, márgenes ni reportes de dinero.</dd>
        </dl>
      </div>

      <div className="card">
        <h2>Personas con acceso</h2>
        <div className="table-wrap"><table>
          <thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Estado</th><th className="hide-sm">Creado</th><th /></tr></thead>
          <tbody>{list.map((u) => (
            <tr key={u.id} style={u.active ? undefined : { opacity: .6 }}>
              <td><b>{u.name}</b>{u.id === me.id && <span className="muted small"> (tú)</span>}</td>
              <td><code>{u.username}</code></td>
              <td>
                <form action={updateUser} className="inline">
                  <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="role" />
                  <select name="role" defaultValue={u.role} aria-label={`Rol de ${u.name}`}>{role.options.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
                  <button className="ghost sm">Cambiar</button>
                </form>
              </td>
              <td>{u.active ? <span className="pill ok">Activo</span> : <span className="pill out">Inactivo</span>}</td>
              <td className="hide-sm muted small">{dateTime(u.createdAt)}</td>
              <td>
                <details><summary className="small">Opciones</summary>
                  <form action={updateUser} className="fields" style={{ marginTop: 8 }}>
                    <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="password" />
                    <label>Nueva contraseña<input name="password" type="text" minLength={MIN_PASSWORD} required autoComplete="off" /></label>
                    <button className="sm">Cambiar contraseña</button>
                  </form>
                  {u.id !== me.id && (
                    <form action={updateUser} style={{ marginTop: 8 }}>
                      <input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="toggle" />
                      <button className={u.active ? "danger sm" : "sm"}>{u.active ? "Desactivar acceso" : "Reactivar acceso"}</button>
                    </form>
                  )}
                </details>
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      </div>

      <div className="card">
        <h2>Nuevo usuario</h2>
        <form action={createUser} className="fields">
          <label>Nombre<input name="name" required placeholder="Jesús" /></label>
          <label>Usuario<input name="username" required placeholder="jesus" autoCapitalize="none" autoComplete="off" /></label>
          <label>Contraseña<input name="password" type="text" minLength={MIN_PASSWORD} required autoComplete="off" placeholder={`Mínimo ${MIN_PASSWORD} caracteres`} /></label>
          <label>Rol<select name="role" defaultValue="bodega">{role.options.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
          <button>Crear usuario</button>
        </form>
      </div>
    </>
  );
}

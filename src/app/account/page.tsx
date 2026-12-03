import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { hashPassword, MIN_PASSWORD, verifyPassword } from "@/lib/password";
import { ROLE_LABEL } from "@/lib/auth";
import { msg, one, type SP } from "@/lib/params";
import { Flash, PageHead } from "@/components/ui";

export const dynamic = "force-dynamic";

async function changePassword(formData: FormData) {
  "use server";
  const me = await requireUser();
  const current = String(formData.get("current") ?? ""), next = String(formData.get("next") ?? ""), again = String(formData.get("again") ?? "");
  const [u] = await db.select().from(users).where(eq(users.id, me.id));
  if (!u || !verifyPassword(current, u.passwordHash)) redirect(msg("/account", "error", "La contraseña actual no es correcta."));
  if (next.length < MIN_PASSWORD) redirect(msg("/account", "error", `La nueva contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`));
  if (next !== again) redirect(msg("/account", "error", "Las dos contraseñas nuevas no coinciden."));
  await db.update(users).set({ passwordHash: hashPassword(next) }).where(eq(users.id, me.id));
  redirect(msg("/account", "ok", "Contraseña cambiada."));
}

export default async function Account({ searchParams }: { searchParams: SP }) {
  const me = await requireUser();
  const sp = await searchParams;
  return (
    <>
      <PageHead title="Mi cuenta" sub={`${me.name} · usuario ${me.username} · ${ROLE_LABEL[me.role]}`} />
      <Flash ok={one(sp.ok)} error={one(sp.error)} />
      <div className="card" style={{ maxWidth: 520 }}>
        <h2>Cambiar mi contraseña</h2>
        <form action={changePassword} className="fields" style={{ gridTemplateColumns: "1fr" }}>
          <label>Contraseña actual<input name="current" type="password" required autoComplete="current-password" /></label>
          <label>Nueva contraseña<input name="next" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
          <label>Repite la nueva<input name="again" type="password" minLength={MIN_PASSWORD} required autoComplete="new-password" /></label>
          <button>Guardar</button>
        </form>
      </div>
    </>
  );
}

import { Pwa } from "@/components/Pwa";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { COOKIE, SESSION_DAYS, makeSessionToken } from "@/lib/auth";
import { verifyPassword } from "@/lib/password";

async function login(formData: FormData) {
  "use server";
  const username = String(formData.get("username") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const [u] = username ? await db.select().from(users).where(eq(users.username, username)) : [];
  if (!u || !u.active || !verifyPassword(password, u.passwordHash)) {
    await new Promise((r) => setTimeout(r, 400)); // slow down password guessing
    redirect("/login?error=1&u=" + encodeURIComponent(username));
  }
  (await cookies()).set(COOKIE, await makeSessionToken({ uid: u.id, name: u.name, role: u.role }), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * SESSION_DAYS,
  });
  redirect("/");
}

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string; u?: string }> }) {
  const { error, u } = await searchParams;
  return (
    <div className="login">
      <div className="login-card">
        <img src="/brand/logo.jpg" alt="Cano Hogar, lencería de hogar" className="login-logo" />
        <div className="login-form">
          <h1>Ingresar</h1>
          <p className="muted small">Inventario y operación de Cano Hogar</p>
          {error && <div className="flash error" role="alert">Usuario o contraseña incorrectos.</div>}
          <form action={login} className="fields" style={{ gridTemplateColumns: "1fr" }}>
            <label>Usuario<input name="username" required autoFocus={!u} defaultValue={u} autoCapitalize="none" autoComplete="username" /></label>
            <label>Contraseña<input name="password" type="password" required autoFocus={!!u} autoComplete="current-password" /></label>
            <button>Entrar</button>
          </form>
          <Pwa />
        </div>
      </div>
    </div>
  );
}

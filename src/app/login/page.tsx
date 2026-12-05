import { Pwa } from "@/components/Pwa";
import { PasskeyLogin } from "@/components/Passkey";
import { getAllSettings } from "@/lib/settings";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { CHANGE_PASSWORD_PATH, PENDING_COOKIE, PENDING_MINUTES, makePendingToken, readPending } from "@/lib/auth";
import { DUMMY_HASH, MAX_PASSWORD, verifyPassword } from "@/lib/password";
import { clearCookie, clientInfo, loginBlocked, logEvent, pendingCookieOptions, startSession } from "@/lib/security";
import { openSecret, verifyCode } from "@/lib/totp";
import { currentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const pause = () => new Promise((r) => setTimeout(r, 300 + Math.random() * 300)); // slows down guessing, hides timing

async function login(formData: FormData) {
  "use server";
  const username = String(formData.get("username") ?? "").trim().toLowerCase().slice(0, 60);
  const password = String(formData.get("password") ?? "").slice(0, MAX_PASSWORD + 1);
  const back = (q: string) => `/login?${q}&u=${encodeURIComponent(username)}`;
  if (!username || !password) redirect(back("error=1"));

  const { ip } = await clientInfo();
  const wait = await loginBlocked(username, ip);
  if (wait) { await logEvent({ username, event: "blocked" }); redirect(back(`error=blocked&m=${wait}`)); }

  const [u] = await db.select().from(users).where(eq(users.username, username));
  // Always run the hash, so a wrong username takes as long as a wrong password.
  const ok = verifyPassword(password, u?.passwordHash ?? DUMMY_HASH) && !!u;
  if (!ok) { await logEvent({ userId: u?.id, username, event: "bad_password" }); await pause(); redirect(back("error=1")); }
  if (!u.active) { await logEvent({ userId: u.id, username, event: "inactive" }); await pause(); redirect(back("error=1")); }

  if (u.totpEnabled && u.totpSecret) {
    (await cookies()).set(PENDING_COOKIE, await makePendingToken({ uid: u.id, sv: u.sessionVersion }), pendingCookieOptions(PENDING_MINUTES));
    redirect("/login?step=code");
  }
  await startSession(u);
  await logEvent({ userId: u.id, username, event: "ok" });
  redirect(u.mustChangePassword ? CHANGE_PASSWORD_PATH : "/");
}

async function confirmCode(formData: FormData) {
  "use server";
  const jar = await cookies();
  const p = await readPending(jar.get(PENDING_COOKIE)?.value);
  if (!p) redirect("/login?error=expired");
  const [u] = await db.select().from(users).where(eq(users.id, p.uid));
  if (!u || !u.active || u.sessionVersion !== p.sv || !u.totpEnabled || !u.totpSecret) { await clearCookie(PENDING_COOKIE); redirect("/login?error=expired"); }

  const { ip } = await clientInfo();
  const wait = await loginBlocked(u.username, ip);
  if (wait) { await clearCookie(PENDING_COOKIE); await logEvent({ userId: u.id, username: u.username, event: "blocked" }); redirect(`/login?error=blocked&m=${wait}&u=${encodeURIComponent(u.username)}`); }

  const step = verifyCode(openSecret(u.totpSecret), String(formData.get("code") ?? ""), u.totpLastStep);
  if (step == null) { await logEvent({ userId: u.id, username: u.username, event: "bad_code" }); await pause(); redirect("/login?step=code&error=code"); }
  await db.update(users).set({ totpLastStep: step }).where(eq(users.id, u.id));
  await startSession(u);
  await logEvent({ userId: u.id, username: u.username, event: "ok" });
  redirect(u.mustChangePassword ? CHANGE_PASSWORD_PATH : "/");
}

async function cancelCode() {
  "use server";
  await clearCookie(PENDING_COOKIE);
  redirect("/login");
}

const ERRORS: Record<string, (m?: string) => string> = {
  "1": () => "Usuario o contraseña incorrectos.",
  code: () => "El código no es correcto o ya se usó. Escribe el código que muestra ahora la aplicación.",
  expired: () => "Pasaron más de 5 minutos. Vuelve a escribir tu contraseña.",
  blocked: (m) => `Demasiados intentos fallidos. Por seguridad espera ${m ?? 15} ${m === "1" ? "minuto" : "minutos"} o pide a un administrador que te desbloquee.`,
};

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string; u?: string; step?: string; m?: string }> }) {
  const { error, u, step, m } = await searchParams;
  const me = await currentUser();
  if (me) redirect(me.mustChangePassword ? CHANGE_PASSWORD_PATH : "/");
  const pending = step === "code" ? await readPending((await cookies()).get(PENDING_COOKIE)?.value) : null;
  const msg = error && ERRORS[error]?.(m);
  const passkeys = (await getAllSettings()).passkeys_enabled;

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-logo"><img src="/brand/logo-gold.png" alt="Cano Hogar, lencería de hogar" /></div>
        <div className="login-form">
          {pending ? (
            <>
              <h1>Verificación</h1>
              <p className="muted small">Abre tu aplicación de autenticación (Google Authenticator, Microsoft Authenticator…) y escribe el código de 6 dígitos de Cano Hogar.</p>
              {msg && <div className="flash error" role="alert">{msg}</div>}
              <form action={confirmCode} className="fields" style={{ gridTemplateColumns: "1fr" }}>
                <label>Código<input name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} placeholder="123 456" style={{ fontSize: 22, letterSpacing: ".2em", textAlign: "center" }} /></label>
                <button>Verificar</button>
              </form>
              <form action={cancelCode}><button className="link small" style={{ marginTop: 10 }}>Volver</button></form>
            </>
          ) : (
            <>
              <h1>Ingresar</h1>
              <p className="muted small">Inventario y operación de Cano Hogar</p>
              {msg && <div className="flash error" role="alert">{msg}</div>}
              <form action={login} className="fields" style={{ gridTemplateColumns: "1fr" }}>
                <label>Usuario<input name="username" required autoFocus={!u} defaultValue={u} autoCapitalize="none" autoComplete="username" maxLength={60} /></label>
                <label>Contraseña<input name="password" type="password" required autoFocus={!!u} autoComplete="current-password" maxLength={MAX_PASSWORD} /></label>
                <button>Entrar</button>
              </form>
              {passkeys && <><div className="or"><span>o</span></div><PasskeyLogin /></>}
            </>
          )}
          <Pwa />
        </div>
      </div>
    </div>
  );
}

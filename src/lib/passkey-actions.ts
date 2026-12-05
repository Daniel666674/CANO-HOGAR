"use server";
// Fingerprint / Face ID: called from the browser (login page, Mi cuenta, the offer after signing in).
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { db } from "@/db";
import { passkeys, users } from "@/db/schema";
import { CHALLENGE_COOKIE, CHANGE_PASSWORD_PATH, COOKIE, makeChallengeToken, readChallengeToken, readSession } from "@/lib/auth";
import { authenticationOptions, PasskeyError, registrationOptions, saveRegistration, verifySignIn } from "@/lib/passkeys";
import { verifyPassword } from "@/lib/password";
import { clearCookie, clientInfo, device, loginBlocked, logEvent, pendingCookieOptions, startSession } from "@/lib/security";
import { currentUser, requireUser } from "@/lib/session";
import { getAllSettings } from "@/lib/settings";
import { msg } from "@/lib/params";

/** Adding a passkey needs a recent sign-in on this device (or the password again), so an unlocked phone left on a desk isn't enough. */
const FRESH_MINUTES = 15;

type Fail = { ok: false; error: string; needPassword?: boolean };

async function enabled() { return (await getAllSettings()).passkeys_enabled; }

export async function startPasskeyRegistration(password?: string): Promise<{ ok: true; options: PublicKeyCredentialCreationOptionsJSON } | Fail> {
  const me = await currentUser();
  if (!me || me.mustChangePassword) return { ok: false, error: "Tu sesión terminó. Vuelve a ingresar." };
  if (!(await enabled())) return { ok: false, error: "El ingreso con huella o Face ID está apagado en Configuración." };
  const s = await readSession((await cookies()).get(COOKIE)?.value);
  const fresh = !!s?.at && Date.now() - s.at < FRESH_MINUTES * 60e3;
  if (!fresh) {
    if (!password) return { ok: false, needPassword: true, error: "Por seguridad, confirma tu contraseña." };
    const [row] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, me.id));
    if (!row || !verifyPassword(password, row.hash)) {
      await logEvent({ userId: me.id, username: me.username, event: "bad_password" });
      return { ok: false, needPassword: true, error: "La contraseña no es correcta." };
    }
  }
  const options = await registrationOptions(me, (await getAllSettings()).company_name);
  (await cookies()).set(CHALLENGE_COOKIE, await makeChallengeToken({ ch: options.challenge, uid: me.id, purpose: "reg" }), pendingCookieOptions(5));
  return { ok: true, options };
}

export async function finishPasskeyRegistration(response: RegistrationResponseJSON): Promise<{ ok: true; name: string } | Fail> {
  const me = await currentUser();
  if (!me) return { ok: false, error: "Tu sesión terminó. Vuelve a ingresar." };
  const jar = await cookies();
  const c = await readChallengeToken(jar.get(CHALLENGE_COOKIE)?.value);
  await clearCookie(CHALLENGE_COOKIE);
  if (!c || c.purpose !== "reg" || c.uid !== me.id) return { ok: false, error: "Pasaron más de 5 minutos. Intenta de nuevo." };
  const name = device((await clientInfo()).userAgent);
  try { await saveRegistration(me, response, c.ch, name); }
  catch (e) { if (e instanceof PasskeyError) return { ok: false, error: e.message }; throw e; }
  await logEvent({ userId: me.id, username: me.username, event: "passkey_added" });
  return { ok: true, name };
}

export async function startPasskeyLogin(): Promise<{ ok: true; options: PublicKeyCredentialRequestOptionsJSON } | Fail> {
  if (!(await enabled())) return { ok: false, error: "El ingreso con huella o Face ID está apagado. Entra con tu contraseña." };
  const { ip } = await clientInfo();
  const wait = await loginBlocked("", ip);
  if (wait) return { ok: false, error: `Demasiados intentos fallidos desde esta red. Espera ${wait} ${wait === 1 ? "minuto" : "minutos"}.` };
  const options = await authenticationOptions();
  (await cookies()).set(CHALLENGE_COOKIE, await makeChallengeToken({ ch: options.challenge, uid: 0, purpose: "auth" }), pendingCookieOptions(5));
  return { ok: true, options };
}

export async function finishPasskeyLogin(response: AuthenticationResponseJSON): Promise<{ ok: true; to: string } | Fail> {
  if (!(await enabled())) return { ok: false, error: "El ingreso con huella o Face ID está apagado. Entra con tu contraseña." };
  const jar = await cookies();
  const c = await readChallengeToken(jar.get(CHALLENGE_COOKIE)?.value);
  await clearCookie(CHALLENGE_COOKIE);
  if (!c || c.purpose !== "auth") return { ok: false, error: "Pasaron más de 5 minutos. Intenta de nuevo." };
  let u;
  try { u = await verifySignIn(response, c.ch); }
  catch (e) {
    if (!(e instanceof PasskeyError)) throw e;
    await logEvent({ username: "", event: "bad_passkey" });
    return { ok: false, error: e.message };
  }
  if (!u || !u.active) { await logEvent({ userId: u?.id, username: u?.username ?? "", event: "inactive" }); return { ok: false, error: "Tu acceso está desactivado. Habla con un administrador." }; }
  const wait = await loginBlocked(u.username, (await clientInfo()).ip);
  if (wait) return { ok: false, error: `Tu usuario está bloqueado por intentos fallidos. Espera ${wait} ${wait === 1 ? "minuto" : "minutos"} o pide a un administrador que te desbloquee.` };
  await startSession(u);
  await logEvent({ userId: u.id, username: u.username, event: "ok_passkey" });
  return { ok: true, to: u.mustChangePassword ? CHANGE_PASSWORD_PATH : "/" };
}

/** Mi cuenta: remove one of my devices. */
export async function removeMyPasskey(formData: FormData) {
  const me = await requireUser();
  const id = String(formData.get("id") ?? "");
  const r = await db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, me.id))).returning({ id: passkeys.id });
  if (r.length) await logEvent({ userId: me.id, username: me.username, event: "passkey_removed" });
  redirect(msg("/account", "ok", "Dispositivo quitado: ya no podrá entrar con huella o Face ID.") + "#huella");
}

export async function renameMyPasskey(formData: FormData) {
  const me = await requireUser();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!name) redirect(msg("/account", "error", "Escribe un nombre.") + "#huella");
  await db.update(passkeys).set({ name }).where(and(eq(passkeys.id, id), eq(passkeys.userId, me.id)));
  redirect(msg("/account", "ok", "Nombre guardado.") + "#huella");
}

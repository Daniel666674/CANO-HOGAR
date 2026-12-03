"use server";
// Actions a signed-in person takes on their own account: password, two-step verification, sessions.
import { redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/password";
import { bumpSessions, logEvent, startSession } from "@/lib/security";
import { currentUser, requireUser } from "@/lib/session";
import { msg } from "@/lib/params";
import { newSecret, openSecret, sealSecret, verifyCode } from "@/lib/totp";

async function me() {
  const u = await currentUser();
  if (!u) redirect("/login");
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  return row;
}

/** Re-issues this device's cookie after the session version changed, so only the other devices are signed out. */
async function keepThisDevice(userId: number) {
  const [u] = await db.select().from(users).where(eq(users.id, userId));
  await startSession(u);
}

export async function changePassword(formData: FormData) {
  const u = await me();
  const forced = formData.get("forced") === "1";
  const back = forced ? "/account/password" : "/account";
  const current = String(formData.get("current") ?? ""), next = String(formData.get("next") ?? ""), again = String(formData.get("again") ?? "");
  if (!verifyPassword(current, u.passwordHash)) {
    await logEvent({ userId: u.id, username: u.username, event: "bad_password" });
    redirect(msg(back, "error", "La contraseña actual no es correcta."));
  }
  const problem = passwordProblem(next, u);
  if (problem) redirect(msg(back, "error", problem));
  if (next !== again) redirect(msg(back, "error", "Las dos contraseñas nuevas no coinciden."));
  if (verifyPassword(next, u.passwordHash)) redirect(msg(back, "error", "La nueva contraseña debe ser distinta de la actual."));
  await db.update(users).set({ passwordHash: hashPassword(next), mustChangePassword: false }).where(eq(users.id, u.id));
  await bumpSessions(u.id); // any other device signed in with the old password is signed out
  await keepThisDevice(u.id);
  await logEvent({ userId: u.id, username: u.username, event: "password_changed" });
  redirect(forced ? msg("/", "ok", "Contraseña guardada. Bienvenido.") : msg("/account", "ok", "Contraseña cambiada. Se cerró la sesión en tus otros dispositivos."));
}

export async function signOutEverywhere() {
  const u = await requireUser();
  await bumpSessions(u.id);
  await keepThisDevice(u.id);
  await logEvent({ userId: u.id, username: u.username, event: "sessions_revoked" });
  redirect(msg("/account", "ok", "Listo: se cerró tu sesión en todos los demás dispositivos."));
}

export async function startTotp() {
  const u = await requireUser();
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  if (row.totpEnabled) redirect("/account");
  await db.update(users).set({ totpSecret: sealSecret(newSecret()), totpLastStep: null }).where(eq(users.id, u.id));
  redirect("/account?totp=setup#dos-pasos");
}

export async function cancelTotp() {
  const u = await requireUser();
  await db.update(users).set({ totpSecret: null }).where(and(eq(users.id, u.id), eq(users.totpEnabled, false)));
  redirect("/account#dos-pasos");
}

export async function confirmTotp(formData: FormData) {
  const u = await requireUser();
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  if (row.totpEnabled || !row.totpSecret) redirect("/account");
  const step = verifyCode(openSecret(row.totpSecret), String(formData.get("code") ?? ""), null);
  if (step == null) redirect(msg("/account?totp=setup", "error", "El código no coincide. Revisa que la hora del celular esté automática y escribe el código actual.") + "#dos-pasos");
  await db.update(users).set({ totpEnabled: true, totpLastStep: step }).where(eq(users.id, u.id));
  await bumpSessions(u.id);
  await keepThisDevice(u.id);
  await logEvent({ userId: u.id, username: u.username, event: "totp_on" });
  redirect(msg("/account", "ok", "Verificación en dos pasos activada. Desde ahora te pediremos el código al ingresar.") + "#dos-pasos");
}

export async function disableTotp(formData: FormData) {
  const u = await requireUser();
  const [row] = await db.select().from(users).where(eq(users.id, u.id));
  if (!verifyPassword(String(formData.get("password") ?? ""), row.passwordHash)) redirect(msg("/account", "error", "La contraseña no es correcta.") + "#dos-pasos");
  await db.update(users).set({ totpEnabled: false, totpSecret: null, totpLastStep: null }).where(eq(users.id, u.id));
  await logEvent({ userId: u.id, username: u.username, event: "totp_off" });
  redirect(msg("/account", "ok", "Verificación en dos pasos desactivada.") + "#dos-pasos");
}

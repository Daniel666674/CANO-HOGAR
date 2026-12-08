// Sign-in protection: lockouts after repeated failures, the access log, starting and revoking sessions.
import { cookies, headers } from "next/headers";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { loginEvents, users, type Role } from "@/db/schema";
import { COOKIE, PENDING_COOKIE, SESSION_DAYS, makeSessionToken } from "@/lib/auth";
import { getAllSettings } from "@/lib/settings";

export const WINDOW_MIN = 15;
export const MAX_PER_USER = 5; // wrong passwords or codes for one username in the window
export const MAX_PER_IP = 30; // failures from one network in the window (many usernames)
const FAIL = ["bad_password", "bad_code", "bad_passkey"];

export const EVENT_LABEL: Record<string, string> = {
  ok: "Ingresó", bad_password: "Contraseña incorrecta", bad_code: "Código de verificación incorrecto", blocked: "Bloqueado por intentos",
  inactive: "Usuario inactivo", logout: "Salió", password_changed: "Cambió su contraseña", password_reset: "Un administrador le asignó contraseña",
  totp_on: "Activó verificación en dos pasos", totp_off: "Desactivó verificación en dos pasos", totp_reset: "Un administrador quitó su verificación en dos pasos",
  ok_passkey: "Ingresó con huella / Face ID", bad_passkey: "Huella / Face ID no reconocida", passkey_added: "Activó huella / Face ID en un dispositivo",
  passkey_removed: "Quitó huella / Face ID de un dispositivo", phone_set: "Se registró su celular para Sofía", phone_removed: "Se quitó su celular de Sofía", passkey_reset: "Un administrador quitó sus huellas / Face ID",
  sessions_revoked: "Cerró sesión en todos los dispositivos", unlocked: "Un administrador lo desbloqueó", role_changed: "Cambio de rol", deactivated: "Acceso desactivado",
};

export async function clientInfo() {
  const h = await headers();
  const ip = (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "").trim().slice(0, 64) || null;
  return { ip, userAgent: (h.get("user-agent") ?? "").slice(0, 200) || null };
}

export async function logEvent(e: { userId?: number | null; username: string; event: string }) {
  const c = await clientInfo();
  await db.insert(loginEvents).values({ userId: e.userId ?? null, username: e.username.slice(0, 60), event: e.event, ...c });
}

/** Minutes until this username (or this network) may try again; 0 if allowed. */
export async function loginBlocked(username: string, ip: string | null) {
  const since = sql`now() - make_interval(mins => ${WINDOW_MIN})`;
  // Failures count only after the last successful sign-in or admin unlock.
  const [u] = await db.execute<{ n: number; first: string | null }>(sql`
    select count(*)::int as n, min(at)::text as first from ${loginEvents}
    where username = ${username} and event in ('bad_password', 'bad_code') and at > ${since}
      and at > coalesce((select max(at) from ${loginEvents} where username = ${username} and event in ('ok', 'ok_passkey', 'unlocked')), 'epoch')`);
  if (u.n >= MAX_PER_USER && u.first) return minutesLeft(u.first);
  if (ip) {
    const [r] = await db.execute<{ n: number; first: string | null }>(sql`
      select count(*)::int as n, min(at)::text as first from ${loginEvents} where ip = ${ip} and event in ('bad_password', 'bad_code', 'bad_passkey') and at > ${since}`);
    if (r.n >= MAX_PER_IP && r.first) return minutesLeft(r.first);
  }
  return 0;
}
const minutesLeft = (first: string) => Math.max(1, Math.ceil((Date.parse(first.replace(" ", "T") + "Z") + WINDOW_MIN * 60e3 - Date.now()) / 60e3));

/** Failed attempts for a username since its last success (shown to admins as "locked"). */
export async function lockedUsernames() {
  const rows = await db.execute<{ username: string }>(sql`
    select e.username from ${loginEvents} e
    where e.event in ('bad_password', 'bad_code') and e.at > now() - make_interval(mins => ${WINDOW_MIN})
      and e.at > coalesce((select max(x.at) from ${loginEvents} x where x.username = e.username and x.event in ('ok', 'ok_passkey', 'unlocked')), 'epoch')
    group by e.username having count(*) >= ${MAX_PER_USER}`);
  return new Set(rows.map((r) => r.username));
}

const cookieOptions = (maxAge: number) => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge });
/** "__Host-" cookies can only be removed with the same Secure/Path attributes they were set with. */
export async function clearCookie(name: string) {
  (await cookies()).set(name, "", { ...cookieOptions(0), expires: new Date(0) });
}

export const pendingCookieOptions = (minutes: number) => ({ ...cookieOptions(minutes * 60), sameSite: "strict" as const });

/** Signs the user in on this device. */
export async function startSession(u: { id: number; name: string; username: string; role: Role; sessionVersion: number; mustChangePassword: boolean }) {
  await clearCookie(PENDING_COOKIE);
  const days = (await getAllSettings()).session_days;
  (await cookies()).set(COOKIE, await makeSessionToken({ uid: u.id, name: u.name, role: u.role, sv: u.sessionVersion, mc: u.mustChangePassword, at: Date.now() }, days), cookieOptions(60 * 60 * 24 * days));
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, u.id));
}

/** Invalidates every session of the user (all devices). Returns the new version. */
export async function bumpSessions(userId: number) {
  const [r] = await db.update(users).set({ sessionVersion: sql`${users.sessionVersion} + 1` }).where(eq(users.id, userId)).returning({ sv: users.sessionVersion });
  return r?.sv ?? 0;
}

export async function recentEvents(f: { userId?: number; limit?: number; failuresOnly?: boolean } = {}) {
  return db.select({ id: loginEvents.id, username: loginEvents.username, event: loginEvents.event, ip: loginEvents.ip, userAgent: loginEvents.userAgent, at: loginEvents.at, name: users.name })
    .from(loginEvents).leftJoin(users, eq(users.id, loginEvents.userId))
    .where(and(f.userId ? eq(loginEvents.userId, f.userId) : undefined, f.failuresOnly ? inArray(loginEvents.event, FAIL) : undefined))
    .orderBy(desc(loginEvents.at)).limit(f.limit ?? 50);
}

export async function failuresSince(hours: number) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(loginEvents)
    .where(and(inArray(loginEvents.event, FAIL), gt(loginEvents.at, sql`now() - make_interval(hours => ${hours})`)));
  return r.n;
}

/** Short device description from the browser's user agent. */
export function device(ua: string | null) {
  if (!ua) return "—";
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Otro";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  return `${br} · ${os}`;
}

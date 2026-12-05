// Fingerprint / Face ID sign-in with passkeys (WebAuthn).
// The phone or computer creates a key pair that only unlocks with the person's fingerprint, face or
// screen lock. We keep the public key; signing in means the device signs a random challenge with the
// private key, which never leaves the device. A passkey already proves "something you have" (the device)
// and "something you are / know" (fingerprint, face, PIN), so it replaces password + 6-digit code.
import { headers } from "next/headers";
import { asc, eq, sql } from "drizzle-orm";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransportFuture, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { db } from "@/db";
import { passkeys, users } from "@/db/schema";

export const MAX_PASSKEYS = 10;

/** Who we are, as the browser sees it: the site's host name and full origin. */
export async function relyingParty() {
  if (process.env.APP_URL) {
    const u = new URL(process.env.APP_URL);
    return { rpID: u.hostname, origin: u.origin };
  }
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000").split(",")[0].trim();
  const proto = (h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https")).split(",")[0].trim();
  return { rpID: host.replace(/:\d+$/, ""), origin: `${proto}://${host}` };
}

export const listPasskeys = (userId: number) =>
  db.select({ id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt, backedUp: passkeys.backedUp, deviceType: passkeys.deviceType })
    .from(passkeys).where(eq(passkeys.userId, userId)).orderBy(asc(passkeys.createdAt));

export async function passkeyCount(userId: number) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(passkeys).where(eq(passkeys.userId, userId));
  return r?.n ?? 0;
}

/** Passkeys per user, for the users list. */
export async function passkeyCounts() {
  const rows = await db.select({ userId: passkeys.userId, n: sql<number>`count(*)::int` }).from(passkeys).groupBy(passkeys.userId);
  return new Map(rows.map((r) => [r.userId, r.n]));
}

export async function registrationOptions(u: { id: number; username: string; name: string }, rpName: string) {
  const { rpID } = await relyingParty();
  const existing = await db.select({ id: passkeys.id, transports: passkeys.transports }).from(passkeys).where(eq(passkeys.userId, u.id));
  return generateRegistrationOptions({
    rpName, rpID,
    userName: u.username, userDisplayName: u.name,
    userID: new TextEncoder().encode(`cano-${u.id}`),
    attestationType: "none",
    // The same device can't be added twice.
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: splitTransports(c.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "required", authenticatorAttachment: "platform" },
    timeout: 120_000,
  });
}

const splitTransports = (t: string | null) => (t ? (t.split(",").filter(Boolean) as AuthenticatorTransportFuture[]) : undefined);

export class PasskeyError extends Error {}

/** Checks the new passkey the device created and saves it. */
export async function saveRegistration(u: { id: number }, response: RegistrationResponseJSON, expectedChallenge: string, name: string) {
  const { rpID, origin } = await relyingParty();
  if ((await passkeyCount(u.id)) >= MAX_PASSKEYS) throw new PasskeyError(`Máximo ${MAX_PASSKEYS} dispositivos por persona. Quita uno que ya no uses.`);
  let v;
  try {
    v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  } catch { throw new PasskeyError("No pudimos verificar el dispositivo. Intenta de nuevo."); }
  if (!v.verified || !v.registrationInfo) throw new PasskeyError("No pudimos verificar el dispositivo. Intenta de nuevo.");
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  const [taken] = await db.select({ id: passkeys.id }).from(passkeys).where(eq(passkeys.id, credential.id));
  if (taken) throw new PasskeyError("Este dispositivo ya está registrado.");
  await db.insert(passkeys).values({
    id: credential.id, userId: u.id, publicKey: isoBase64URL.fromBuffer(credential.publicKey), counter: credential.counter,
    transports: credential.transports?.join(",") ?? null, deviceType: credentialDeviceType, backedUp: credentialBackedUp,
    name: name.slice(0, 60) || "Dispositivo",
  });
}

export async function authenticationOptions() {
  const { rpID } = await relyingParty();
  // No list of allowed keys: the device offers the passkeys it has for this site and the person picks one.
  return generateAuthenticationOptions({ rpID, userVerification: "required", timeout: 120_000 });
}

/**
 * Checks a sign-in signed by a device. Returns the user, or throws.
 * The signature counter must go up (when the device keeps one), which catches a cloned key.
 */
export async function verifySignIn(response: AuthenticationResponseJSON, expectedChallenge: string) {
  const { rpID, origin } = await relyingParty();
  const [pk] = await db.select().from(passkeys).where(eq(passkeys.id, String(response.id ?? "")));
  if (!pk) throw new PasskeyError("Este dispositivo no está registrado. Entra con tu contraseña y vuelve a activar la huella en Mi cuenta.");
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: pk.id, publicKey: isoBase64URL.toBuffer(pk.publicKey), counter: pk.counter, transports: splitTransports(pk.transports) },
    });
  } catch { throw new PasskeyError("No pudimos confirmar tu huella o Face ID. Intenta de nuevo."); }
  if (!v.verified) throw new PasskeyError("No pudimos confirmar tu huella o Face ID. Intenta de nuevo.");
  await db.update(passkeys).set({ counter: v.authenticationInfo.newCounter, lastUsedAt: new Date(), backedUp: v.authenticationInfo.credentialBackedUp }).where(eq(passkeys.id, pk.id));
  const [u] = await db.select().from(users).where(eq(users.id, pk.userId));
  return u;
}

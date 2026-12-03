// Signed-cookie sessions using Web Crypto, so they work in both the proxy and server code.
// The token carries the user id, name and role; server code re-checks that the user is still active.
import type { Role } from "@/db/schema";

export const COOKIE = "inv_session";
export const SESSION_DAYS = 30;

export interface Session { uid: number; name: string; role: Role; exp: number }

const enc = new TextEncoder();
const b64url = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

async function sign(value: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(value));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function makeSessionToken(s: Omit<Session, "exp">) {
  const body = b64url(JSON.stringify({ ...s, exp: Date.now() + SESSION_DAYS * 864e5 }));
  return `${body}.${await sign(body)}`;
}

/** Returns the session if the token is authentic and not expired. */
export async function readSession(token?: string): Promise<Session | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || sig !== (await sign(body))) return null;
  try {
    const s = JSON.parse(unb64url(body)) as Session;
    return typeof s.uid === "number" && s.exp > Date.now() && (s.role === "admin" || s.role === "bodega") ? s : null;
  } catch { return null; }
}

/** Sections with costs, margins, money reports or user management: administrators only. */
const ADMIN_ONLY = ["/users", "/receivables", "/payments", "/reconcile", "/reports", "/abc", "/pricing", "/data", "/products/import", "/api/export/products", "/api/export/movements", "/api/export/reorder"];
export const isAdminPath = (path: string) => ADMIN_ONLY.some((p) => path === p || path.startsWith(p + "/"));
export const ROLE_LABEL: Record<Role, string> = { admin: "Administrador", bodega: "Bodega" };

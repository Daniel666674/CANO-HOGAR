// Signed-cookie sessions using Web Crypto, so they work in both the proxy and server code.
// The token carries the user id, name, role and session version; server code re-checks all of it
// against the database on every request (deactivated users, role changes and "sign out everywhere"
// take effect immediately).
import type { Role } from "@/db/schema";

const PROD = process.env.NODE_ENV === "production";
// "__Host-" cookies are only accepted over HTTPS, for this exact host and path "/".
export const COOKIE = PROD ? "__Host-cano_session" : "cano_session";
export const PENDING_COOKIE = PROD ? "__Host-cano_2fa" : "cano_2fa";
export const SESSION_DAYS = 7;
export const PENDING_MINUTES = 5;

/** at = when the person proved who they are on this device (password or fingerprint), for sensitive changes. */
export interface Session { k: "s"; uid: number; name: string; role: Role; sv: number; mc: boolean; exp: number; at?: number }
/** Password was right, waiting for the two-step code. */
export interface Pending { k: "p"; uid: number; sv: number; exp: number }

const enc = new TextEncoder();
const b64url = (s: string) => btoa(String.fromCharCode(...enc.encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

async function sign(value: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) throw new Error("SESSION_SECRET is not set (at least 16 characters)");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(value));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Compares without leaking, through timing, how many characters matched. */
function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function makeToken(payload: object) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${await sign(body)}`;
}

async function readToken(token?: string): Promise<Record<string, unknown> | null> {
  if (!token || token.length > 2000) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig || !sameString(sig, await sign(body))) return null;
  try {
    const t = JSON.parse(unb64url(body));
    return t && typeof t.exp === "number" && t.exp > Date.now() ? t : null;
  } catch { return null; }
}

export function makeSessionToken(s: Omit<Session, "exp" | "k">, days = SESSION_DAYS) {
  return makeToken({ k: "s", ...s, exp: Date.now() + days * 864e5 });
}

/** Returns the session if the token is authentic and not expired. */
export async function readSession(token?: string): Promise<Session | null> {
  const t = await readToken(token);
  return t && t.k === "s" && typeof t.uid === "number" && typeof t.sv === "number" && (t.role === "admin" || t.role === "bodega" || t.role === "vendedor") ? (t as unknown as Session) : null;
}

export function makePendingToken(p: Omit<Pending, "exp" | "k">) {
  return makeToken({ k: "p", ...p, exp: Date.now() + PENDING_MINUTES * 60e3 });
}

export async function readPending(token?: string): Promise<Pending | null> {
  const t = await readToken(token);
  return t && t.k === "p" && typeof t.uid === "number" && typeof t.sv === "number" ? (t as unknown as Pending) : null;
}

/** A fingerprint / Face ID ceremony in progress: the random challenge the device must sign (5 minutes). */
export interface Challenge { k: "c"; ch: string; uid: number; purpose: "reg" | "auth"; exp: number }
export const CHALLENGE_COOKIE = PROD ? "__Host-cano_wa" : "cano_wa";
export function makeChallengeToken(c: Omit<Challenge, "exp" | "k">) {
  return makeToken({ k: "c", ...c, exp: Date.now() + 5 * 60e3 });
}
export async function readChallengeToken(token?: string): Promise<Challenge | null> {
  const t = await readToken(token);
  return t && t.k === "c" && typeof t.ch === "string" && typeof t.uid === "number" && (t.purpose === "reg" || t.purpose === "auth") ? (t as unknown as Challenge) : null;
}

/** A customer's link to the online store. The version lets an administrator revoke every link sent before. */
export interface StoreLink { k: "t"; cid: number; v: number; exp: number }
const STORE_EXP = 4102444800000; // fixed (year 2100): the same customer and version always give the same link
export function makeStoreToken(cid: number, v: number) {
  return makeToken({ k: "t", cid, v, exp: STORE_EXP });
}
export async function readStoreToken(token?: string): Promise<StoreLink | null> {
  const t = await readToken(token);
  return t && t.k === "t" && typeof t.cid === "number" && typeof t.v === "number" ? (t as unknown as StoreLink) : null;
}

/** A quote the customer opens without signing in (valid a year: the page itself says when the offer expires). */
export interface QuoteLink { k: "q"; id: number; exp: number }
export function makeQuoteToken(id: number) {
  return makeToken({ k: "q", id, exp: Date.now() + 365 * 864e5 });
}
export async function readQuoteToken(token?: string): Promise<QuoteLink | null> {
  const t = await readToken(token);
  return t && t.k === "q" && typeof t.id === "number" ? (t as unknown as QuoteLink) : null;
}

/** Sections with costs, margins, money reports or user management: administrators only. */
const ADMIN_ONLY = ["/sofia", "/camaras", "/api/camaras", "/price-lists", "/api/sofia", "/users", "/receivables", "/payments", "/reconcile", "/reports", "/abc", "/pricing", "/data", "/products/import", "/api/export/products", "/api/export/movements", "/api/export/reorder", "/api/export/report", "/payables", "/api/export/payables"];
export const isAdminPath = (path: string) => ADMIN_ONLY.some((p) => path === p || path.startsWith(p + "/"));
export const ROLE_LABEL: Record<Role, string> = { admin: "Administrador", bodega: "Bodega", vendedor: "Vendedor" };

/** What a salesperson can open: selling, customers, the catalog with availability. Nothing that moves stock. */
const SELLER = ["/quotes", "/crm", "/commissions", "/orders", "/customers", "/products", "/stock", "/categories", "/scan", "/help", "/account", "/settings", "/api/lookup", "/api/photos"];
const SALES_ONLY = ["/quotes", "/crm", "/commissions"];
const SELLER_NO = ["/products/new", "/products/import"];

/** Can this role open this path? (The first gate; pages and actions check again.) */
export function canAccess(role: Role, path: string) {
  if (role === "admin") return true;
  if (isAdminPath(path)) return false;
  if (role === "vendedor") {
    if (path === "/") return true;
    if (SELLER_NO.some((p) => path === p || path.startsWith(p + "/"))) return false;
    return SELLER.some((p) => path === p || path.startsWith(p + "/"));
  }
  // Warehouse staff do not see prices: no quotes, follow-up or commissions.
  if (SALES_ONLY.some((p) => path === p || path.startsWith(p + "/"))) return false;
  return true;
}

/** Where a user who must set a new password is sent (nothing else is reachable until they do). */
export const CHANGE_PASSWORD_PATH = "/account/password";

/** Link to a document a customer can open without signing in (remisión, order or account statement). */
export interface DocLink { k: "d"; t: "rem" | "ped" | "est" | "cot"; id: number; p: 0 | 1; exp: number }
export const DOC_DAYS = 90;

export function makeDocToken(d: Omit<DocLink, "exp" | "k">) {
  return makeToken({ k: "d", ...d, exp: Date.now() + DOC_DAYS * 864e5 });
}

export async function readDocToken(token?: string): Promise<DocLink | null> {
  const t = await readToken(token);
  return t && t.k === "d" && (t.t === "rem" || t.t === "ped" || t.t === "est" || t.t === "cot") && typeof t.id === "number" && (t.p === 0 || t.p === 1) ? (t as unknown as DocLink) : null;
}

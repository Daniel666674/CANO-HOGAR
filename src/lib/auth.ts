// Signed-cookie session using Web Crypto, so it works in both the proxy and server actions.
export const COOKIE = "inv_session";

async function sign(value: string) {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const makeSessionToken = () => sign("ok");
export async function isValidSession(token?: string) {
  return !!token && token === (await sign("ok"));
}

// Password hashing with scrypt (Node only). Format: scrypt$<salt hex>$<hash hex>
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 64).toString("hex")}`;
}

export function verifyPassword(pw: string, stored: string) {
  const [alg, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const got = scryptSync(pw, Buffer.from(salt, "hex"), expected.length);
  return timingSafeEqual(expected, got);
}

export const MIN_PASSWORD = 8;

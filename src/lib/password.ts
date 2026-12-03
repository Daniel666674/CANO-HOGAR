// Password hashing with scrypt (Node only). Format: scrypt$<salt hex>$<hash hex>
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 128; // hashing very long inputs on purpose is a way to slow the server down

export function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pw, salt, 64).toString("hex")}`;
}

export function verifyPassword(pw: string, stored: string) {
  const [alg, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash || pw.length > MAX_PASSWORD) return false;
  const expected = Buffer.from(hash, "hex");
  const got = scryptSync(pw, Buffer.from(salt, "hex"), expected.length);
  return timingSafeEqual(expected, got);
}

/** A real hash to check against when the user doesn't exist, so the answer takes the same time either way. */
export const DUMMY_HASH = hashPassword(randomBytes(12).toString("hex"));

const COMMON = new Set([
  "1234567890", "12345678910", "0123456789", "123456789a", "qwertyuiop", "asdfghjkl", "password", "password1", "password123",
  "contraseña", "contrasena", "contrasena1", "contrasena123", "colombia", "colombia123", "medellin", "medellin123", "bogota123",
  "canohogar", "cano hogar", "canohogar1", "canohogar123", "inventario", "inventario1", "bodega123", "bodegacano", "admin12345",
  "administrador", "1q2w3e4r5t", "abc1234567", "iloveyou12", "sunshine12", "princesa12", "123123123", "1111111111", "000000000",
  "lenceria", "lenceriahogar", "telas12345", "cobijas123",
]);

/** Why a new password is not acceptable, or null if it's fine. */
export function passwordProblem(pw: string, who: { username?: string; name?: string } = {}): string | null {
  if (pw.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres.`;
  if (pw.length > MAX_PASSWORD) return `La contraseña puede tener máximo ${MAX_PASSWORD} caracteres.`;
  const low = pw.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (COMMON.has(low) || COMMON.has(pw.toLowerCase())) return "Esa contraseña es muy común. Usa una frase o combinación más personal.";
  if (new Set(low).size < 5) return "La contraseña repite muy pocos caracteres distintos.";
  if (/^(?:0123456789|1234567890|abcdefghij)/.test(low)) return "Evita secuencias como 1234… o abcd….";
  const parts = [who.username ?? "", ...(who.name ?? "").split(/\s+/)].map((p) => p.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")).filter((p) => p.length >= 4);
  if (parts.some((p) => low.includes(p))) return "La contraseña no puede contener tu nombre ni tu usuario.";
  return null;
}

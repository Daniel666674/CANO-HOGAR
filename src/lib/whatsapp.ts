// WhatsApp links (wa.me) and the messages sent to customers.
import { headers } from "next/headers";
import { makeDocToken, type DocLink } from "@/lib/auth";

/** Colombian numbers: a 10-digit mobile (3xx…) gets the 57 country code. Returns digits only, or null. */
export function waPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 10 && d.startsWith("3")) return "57" + d;
  if (d.length === 12 && d.startsWith("573")) return d;
  if (d.length >= 11 && d.length <= 15 && !d.startsWith("0")) return d; // already has a country code
  return null; // landline or incomplete: let the user pick the contact in WhatsApp
}

/** Opens WhatsApp with the message ready; without a number, WhatsApp asks who to send it to. */
export const waLink = (phone: string | null, text: string) => `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}`;

/** This site's address, for links sent outside the app. */
export async function baseUrl() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

/** Public link to a document (valid 90 days). */
export async function docUrl(d: Omit<DocLink, "exp" | "k">) {
  return `${await baseUrl()}/d/${await makeDocToken(d)}`;
}

export const greeting = (c: { name: string; contact: string | null }, from = "Cano Hogar") => `Hola${c.contact ? ` ${c.contact.split(" ")[0]}` : ""}, le saludamos de ${from}.`;

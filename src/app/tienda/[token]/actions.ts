"use server";
import { after } from "next/server";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { InventoryError } from "@/lib/errors";
import { money } from "@/lib/format";
import { openStore, requestWatchers, submitRequest, type RequestLine } from "@/lib/portal";
import { deliver } from "@/lib/sofia/notices";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { baseUrl } from "@/lib/whatsapp";

/** The customer sends their cart from the online store. */
export async function sendStoreOrder(token: string, lines: RequestLine[], ref: string, note: string): Promise<{ ok: true; id: number } | { ok: false; error: string }> {
  const gate = await openStore(token);
  if (!gate.ok) return { ok: false, error: gate.why };
  let id = 0, total = 0;
  try {
    const r = await submitRequest(gate.customer.id, gate.settings, Array.isArray(lines) ? lines : [], ref, note);
    id = r.id; total = r.totalCents;
  } catch (e) {
    if (e instanceof InventoryError) return { ok: false, error: e.message };
    throw e;
  }
  const c = gate.customer, s = gate.settings;
  const link = `${await baseUrl()}/orders/tienda`;
  // Tell the salesperson (or the administrators) by WhatsApp, after answering the customer.
  after(async () => {
    if (!whatsappConfigured() || !s.sofia_notices) return;
    const ids = await requestWatchers(c.id);
    const people = ids.length ? await db.select().from(users).where(inArray(users.id, ids)) : [];
    for (const u of people) {
      if (!u.active || !u.phone || !u.sofiaEnabled) continue;
      try {
        await deliver({ id: u.id, name: u.name, role: u.role, phone: u.phone, locationId: u.locationId }, "manual",
          { body: `🛒 *Pedido nuevo de la tienda en línea*\n${c.name}${c.city ? ` (${c.city})` : ""} · ${money(total)}\nRevísalo y apruébalo: ${link}`, keys: [`tienda:${id}`], count: 1 }, s);
      } catch { /* a failed notice never blocks the customer's order */ }
    }
  });
  return { ok: true, id };
}

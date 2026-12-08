"use server";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { readQuoteToken } from "@/lib/auth";
import { acceptQuote, getQuote, quoteLabel } from "@/lib/quotes";
import { money } from "@/lib/format";
import { getAllSettings } from "@/lib/settings";
import { deliver } from "@/lib/sofia/notices";
import { whatsappConfigured } from "@/lib/sofia/whatsapp";
import { baseUrl } from "@/lib/whatsapp";

/** The customer taps «Aceptar cotización». */
export async function acceptQuoteAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const link = await readQuoteToken(token);
  if (!link) redirect(`/tienda/c/${token}?e=${encodeURIComponent("Este enlace no es válido.")}`);
  const ok = await acceptQuote(link.id);
  if (!ok) redirect(`/tienda/c/${token}?e=${encodeURIComponent("Esta cotización ya no se puede aceptar (venció o ya fue cerrada). Pide una actualizada a tu asesor.")}`);
  const q = await getQuote(link.id);
  const url = `${await baseUrl()}/quotes/${link.id}`;
  // Tell the salesperson (or the administrators) right away, after answering the customer.
  after(async () => {
    const s = await getAllSettings();
    if (!q || !whatsappConfigured() || !s.sofia_notices) return;
    const ids = q.sellerId ? [q.sellerId] : [];
    const people = ids.length ? await db.select().from(users).where(inArray(users.id, ids)) : await db.select().from(users).where(inArray(users.role, ["admin"]));
    for (const u of people) {
      if (!u.active || !u.phone || !u.sofiaEnabled) continue;
      try {
        await deliver({ id: u.id, name: u.name, role: u.role, phone: u.phone, locationId: u.locationId }, "manual",
          { body: `🎉 *${q.customer.name} aceptó la cotización ${quoteLabel(q.id)}* por ${money(q.totalCents)}.\nConviértela en pedido: ${url}`, keys: [`cot:${q.id}`], count: 1 }, s);
      } catch { /* a failed notice never blocks the customer */ }
    }
  });
  redirect(`/tienda/c/${token}?ok=1`);
}

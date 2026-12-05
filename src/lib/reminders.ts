// Payment reminders by WhatsApp: the message lists what the customer owes and links to their account statement.
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, reminders } from "@/db/schema";
import { openReceivables, remisionLabel } from "@/lib/sales";
import { money, shortDay } from "@/lib/format";
import { docUrl, greeting, waLink, waPhone } from "@/lib/whatsapp";
import { getAllSettings } from "@/lib/settings";

export async function reminderFor(customerId: number) {
  const [c] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!c) return null;
  const open = await openReceivables(customerId);
  const total = open.reduce((s, r) => s + r.balance, 0), overdue = open.filter((r) => r.days_overdue > 0).reduce((s, r) => s + r.balance, 0);
  const url = await docUrl({ t: "est", id: customerId, p: 1 });
  const list = open.slice(0, 10).map((r) => `• ${remisionLabel(r.remision_number)} · vence ${shortDay(r.due_date)} · ${money(r.balance)}${r.days_overdue > 0 ? ` (vencida hace ${r.days_overdue} días)` : ""}`);
  if (open.length > 10) list.push(`• … y ${open.length - 10} más`);
  const from = (await getAllSettings()).company_name;
  const message = total <= 0
    ? `${greeting(c, from)} Le compartimos su estado de cuenta: está al día. ¡Gracias! ${url}`
    : [
      `${greeting(c, from)} Le recordamos que tiene un saldo pendiente de ${money(total)}${overdue > 0 ? `, de los cuales ${money(overdue)} están vencidos` : ""}:`,
      "", ...list, "",
      `Puede ver su estado de cuenta aquí: ${url}`,
      "Si ya realizó el pago, por favor envíenos el comprobante. ¡Muchas gracias!",
    ].join("\n");
  const phone = waPhone(c.phone);
  return { customer: c, total, overdue, url, message, phone, wa: waLink(phone, message) };
}

export async function recordReminder(customerId: number, userId: number, amountCents: number) {
  await db.insert(reminders).values({ customerId, userId, amountCents: Math.round(amountCents) });
}

/** When each customer was last reminded. */
export async function lastReminders() {
  const rows = await db.select({ customerId: reminders.customerId, at: sql<Date>`max(${reminders.sentAt})` }).from(reminders).groupBy(reminders.customerId);
  // Raw max() comes back as the database text ("YYYY-MM-DD hh:mm:ss", UTC).
  return new Map(rows.map((r) => [r.customerId, r.at instanceof Date ? r.at : new Date(String(r.at).replace(" ", "T") + "Z")]));
}

export const remindersOf = (customerId: number, limit = 5) =>
  db.select().from(reminders).where(eq(reminders.customerId, customerId)).orderBy(desc(reminders.sentAt)).limit(limit);

/** "hoy", "ayer", "hace 5 días". */
export function ago(d: Date) {
  const days = Math.floor((Date.now() - d.getTime()) / 864e5);
  return days <= 0 ? "hoy" : days === 1 ? "ayer" : `hace ${days} días`;
}

// "Recordar por WhatsApp": records the reminder, then opens WhatsApp with the message ready.
import { currentUser, seesFinance } from "@/lib/session";
import { recordReminder, reminderFor } from "@/lib/reminders";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await currentUser();
  if (!me || me.mustChangePassword || !seesFinance(me)) return new Response("Solo administradores", { status: 403 });
  const id = Number((await params).id);
  const r = Number.isInteger(id) ? await reminderFor(id) : null;
  if (!r) return new Response("Cliente no encontrado", { status: 404 });
  await recordReminder(id, me.id, r.total);
  return Response.redirect(r.wa, 303);
}

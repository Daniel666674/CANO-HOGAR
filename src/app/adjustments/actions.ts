"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { SETTINGS, approveAdjustment, rejectAdjustment, setSetting, type SettingKey } from "@/lib/control";
import { msg } from "@/lib/params";

async function run(back: string, ok: string, fn: () => Promise<unknown>) {
  try { await fn(); } catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", ok));
}

export async function decideAdjustment(formData: FormData) {
  const me = await requireAdmin();
  const id = Number(formData.get("id"));
  if (formData.get("decision") === "approve") await run("/adjustments", "Ajuste aprobado y registrado.", () => approveAdjustment(id, me.id));
  else await run("/adjustments", "Ajuste rechazado: el stock no cambió.", () => rejectAdjustment(id, me.id, String(formData.get("note") ?? "").trim().slice(0, 200) || null));
}

export async function saveSettings(formData: FormData) {
  const me = await requireAdmin();
  const b = String(formData.get("back") ?? "");
  const back = ["/count", "/reorder"].includes(b) ? b : "/adjustments";
  await run(back, "Reglas guardadas.", async () => {
    for (const k of Object.keys(SETTINGS) as SettingKey[]) {
      const raw = formData.get(k);
      if (raw == null) continue;
      const txt = String(raw).trim();
      // Pesos are typed like 500.000; a percentage may have decimals (7,5).
      await setSetting(k, Number(k === "adjust_approval_pesos" ? txt.replace(/[.\s$]/g, "") : txt.replace(",", ".")), me.id);
    }
  });
}

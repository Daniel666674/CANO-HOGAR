"use server";
// Called from the counting sheet while people count (autosave) and when they send the count.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireWarehouse } from "@/lib/session";
import { InventoryError } from "@/lib/inventory";
import { saveCountLines, submitCount } from "@/lib/counts";
import { msg } from "@/lib/params";

export async function saveLines(countId: number, entries: { productId: number; counted: number | null }[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await requireWarehouse();
  if (!Number.isInteger(countId) || !Array.isArray(entries) || entries.length > 2000) return { ok: false, error: "Datos inválidos." };
  const clean = entries.map((e) => ({ productId: Number(e?.productId), counted: e?.counted == null ? null : Number(e.counted) }));
  if (clean.some((e) => !Number.isInteger(e.productId))) return { ok: false, error: "Datos inválidos." };
  try { await saveCountLines(countId, me.id, clean); return { ok: true }; }
  catch (e) { if (e instanceof InventoryError) return { ok: false, error: e.message }; throw e; }
}

export async function sendCount(countId: number) {
  const me = await requireWarehouse();
  const back = `/count/${countId}`;
  try { await submitCount(countId, me.id); }
  catch (e) { if (e instanceof InventoryError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", me.role === "admin" ? "Conteo enviado. Revisa las diferencias y apruébalo." : "Conteo enviado. Un administrador revisará las diferencias y lo aprobará."));
}

"use server";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { resetLayout, saveLayout } from "@/lib/twin";

/** Saves the floor plan drawn in the editor. Returns an error message instead of throwing, for the editor to show. */
export async function saveTwin(locationId: number, json: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const me = await requireAdmin();
  if (!Number.isInteger(locationId) || locationId <= 0) return { ok: false, error: "Bodega no válida." };
  if (json.length > 200_000) return { ok: false, error: "El plano es demasiado grande." };
  try {
    await saveLayout(locationId, JSON.parse(json), me.id);
  } catch (e) {
    return { ok: false, error: e instanceof Error && !(e instanceof SyntaxError) ? e.message : "No se pudo leer el plano." };
  }
  revalidatePath("/bodega-virtual");
  return { ok: true };
}

/** Throws away the saved plan: the next view draws a new one from the bins in use. */
export async function resetTwin(locationId: number) {
  await requireAdmin();
  await resetLayout(locationId);
  revalidatePath("/bodega-virtual");
}

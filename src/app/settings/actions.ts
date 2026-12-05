"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireUser } from "@/lib/session";
import { GROUPS, saveGroup, SettingError, type GroupKey } from "@/lib/settings";
import { THEME_COOKIE, themeOf } from "@/lib/theme";
import { msg } from "@/lib/params";

export async function saveSettingsGroup(formData: FormData) {
  const me = await requireAdmin();
  const g = String(formData.get("group") ?? "") as GroupKey;
  if (!(g in GROUPS)) redirect(msg("/settings", "error", "Sección desconocida."));
  const back = `/settings?tab=${g}`;
  let n = 0;
  try { n = await saveGroup(g, formData, me.id); }
  catch (e) { if (e instanceof SettingError) redirect(msg(back, "error", e.message)); throw e; }
  revalidatePath("/", "layout");
  redirect(msg(back, "ok", n === 0 ? "No había cambios para guardar." : `${GROUPS[g].title}: ${n} ${n === 1 ? "cambio guardado" : "cambios guardados"}.`));
}

export async function setTheme(formData: FormData) {
  await requireUser();
  const t = themeOf(String(formData.get("theme") ?? ""));
  (await cookies()).set(THEME_COOKIE, t, { path: "/", maxAge: 60 * 60 * 24 * 400, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
  redirect(msg("/settings?tab=apariencia", "ok", "Apariencia guardada en este dispositivo."));
}

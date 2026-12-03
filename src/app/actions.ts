"use server";
import { redirect } from "next/navigation";
import { COOKIE, PENDING_COOKIE } from "@/lib/auth";
import { currentUser } from "@/lib/session";
import { clearCookie, logEvent } from "@/lib/security";

export async function logout() {
  const me = await currentUser();
  if (me) await logEvent({ userId: me.id, username: me.username, event: "logout" });
  await clearCookie(COOKIE);
  await clearCookie(PENDING_COOKIE);
  redirect("/login");
}

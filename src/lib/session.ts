// Server-side helpers: who is signed in, and guards for pages and server actions.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { db } from "@/db";
import { users, type Role } from "@/db/schema";
import { COOKIE, readSession } from "@/lib/auth";

export interface CurrentUser { id: number; name: string; username: string; role: Role }

/** The signed-in user, or null. A deactivated user loses access right away. */
export const currentUser = cache(async (): Promise<CurrentUser | null> => {
  const s = await readSession((await cookies()).get(COOKIE)?.value);
  if (!s) return null;
  const [u] = await db.select({ id: users.id, name: users.name, username: users.username, role: users.role, active: users.active })
    .from(users).where(eq(users.id, s.uid));
  return u && u.active ? { id: u.id, name: u.name, username: u.username, role: u.role } : null;
});

export async function requireUser() {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}

export async function requireAdmin() {
  const u = await requireUser();
  if (u.role !== "admin") redirect("/?error=" + encodeURIComponent("Esa sección es solo para administradores."));
  return u;
}

/** Can this user see costs, margins and money totals? */
export const seesFinance = (u: Pick<CurrentUser, "role"> | null) => u?.role === "admin";

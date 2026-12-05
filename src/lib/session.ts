// Server-side helpers: who is signed in, and guards for pages and server actions.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { db } from "@/db";
import { users, type Role } from "@/db/schema";
import { CHANGE_PASSWORD_PATH, COOKIE, readSession } from "@/lib/auth";

export interface CurrentUser {
  id: number; name: string; username: string; role: Role; mustChangePassword: boolean; totpEnabled: boolean;
  /** The only warehouse this user works in (never set for administrators). */
  locationId: number | null;
}

/**
 * The signed-in user, or null. Checked against the database on every request: a deactivated user,
 * a role change or "sign out everywhere" (session version) ends the session right away.
 */
export const currentUser = cache(async (): Promise<CurrentUser | null> => {
  const s = await readSession((await cookies()).get(COOKIE)?.value);
  if (!s) return null;
  const [u] = await db.select().from(users).where(eq(users.id, s.uid));
  if (!u || !u.active || u.sessionVersion !== s.sv || u.role !== s.role) return null;
  return { id: u.id, name: u.name, username: u.username, role: u.role, mustChangePassword: u.mustChangePassword, totpEnabled: u.totpEnabled, locationId: u.role === "admin" ? null : u.locationId };
});

export async function requireUser() {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect(CHANGE_PASSWORD_PATH);
  return u;
}

export async function requireAdmin() {
  const u = await requireUser();
  if (u.role !== "admin") redirect("/?error=" + encodeURIComponent("Esa sección es solo para administradores."));
  return u;
}

/** For route handlers: true only for a signed-in, active administrator. */
export async function isAdmin() {
  const u = await currentUser();
  return !!u && u.role === "admin" && !u.mustChangePassword;
}

/** Warehouse work (stock movements, dispatch, counts, receipts): administrators and bodega, not salespeople. */
export async function requireWarehouse() {
  const u = await requireUser();
  if (u.role === "vendedor") redirect("/?error=" + encodeURIComponent("Esa acción es de bodega."));
  return u;
}
export const isWarehouse = (u: Pick<CurrentUser, "role"> | null) => u?.role === "admin" || u?.role === "bodega";

/** Can this user see costs, margins and money totals? */
export const seesFinance = (u: Pick<CurrentUser, "role"> | null) => u?.role === "admin";
/** Can this user see sale prices and order totals? (Salespeople do; they never see costs.) */
export const seesPrices = (u: Pick<CurrentUser, "role"> | null) => u?.role === "admin" || u?.role === "vendedor";

/** Warehouses a user may work in. */
export const myLocations = <T extends { id: number }>(u: Pick<CurrentUser, "locationId"> | null, locs: T[]) =>
  u?.locationId ? locs.filter((l) => l.id === u.locationId) : locs;

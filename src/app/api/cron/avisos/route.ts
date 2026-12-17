import { NextResponse } from "next/server";
import { runWatches } from "@/lib/sofia/watches";
import { prune } from "@/lib/cameras";
import { runGuardian } from "@/lib/sofia/guardian";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reminders and watches people asked Sofía for ("recuérdame…", "avísame cuando…"). Called by Vercel Cron every
 * hour from 6 a.m. to 10 p.m. Colombia time (see vercel.json) with "Authorization: Bearer CRON_SECRET".
 * Also deletes camera photos older than the days set in Configuración → Cámaras, and at 9 p.m. (?h=2, UTC) runs
 * the night review (guardián) for the owner.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("No autorizado", { status: 401 });
  const watches = await runWatches();
  const camaras = await prune().catch((e) => ({ error: (e as Error).message }));
  const noche = new URL(req.url).searchParams.get("h") === "2" ? await runGuardian().catch((e) => ({ error: (e as Error).message })) : undefined;
  return NextResponse.json({ ...watches, camaras, noche });
}

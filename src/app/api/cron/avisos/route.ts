import { NextResponse } from "next/server";
import { runWatches } from "@/lib/sofia/watches";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reminders and watches people asked Sofía for ("recuérdame…", "avísame cuando…"). Called by Vercel Cron every
 * hour from 6 a.m. to 10 p.m. Colombia time (see vercel.json) with "Authorization: Bearer CRON_SECRET".
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("No autorizado", { status: 401 });
  return NextResponse.json(await runWatches());
}

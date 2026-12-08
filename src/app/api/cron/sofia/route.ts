import { NextResponse } from "next/server";
import { runNotices } from "@/lib/sofia/notices";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Sofía's scheduled WhatsApp notices, called by Vercel Cron (see vercel.json) with "Authorization: Bearer CRON_SECRET".
 * ?slot=manana sends the morning summary; ?slot=tarde sends urgent alerts that appeared since.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("No autorizado", { status: 401 });
  const slot = new URL(req.url).searchParams.get("slot") === "tarde" ? "tarde" : "manana";
  const base = (process.env.APP_URL ?? `https://${req.headers.get("host")}`).replace(/\/$/, "");
  const res = await runNotices(slot, { base });
  return NextResponse.json({ ...res, people: res.people.length });
}

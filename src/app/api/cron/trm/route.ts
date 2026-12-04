import { NextResponse } from "next/server";
import { refreshTrm } from "@/lib/trm";

export const dynamic = "force-dynamic";

/**
 * Daily official TRM, called by Vercel Cron (see vercel.json). It only reads public data and stores it,
 * so it runs without CRON_SECRET; when CRON_SECRET is set, it is required.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return new NextResponse("No autorizado", { status: 401 });
  try {
    const r = await refreshTrm();
    return NextResponse.json({ ok: true, trm: r.today, saved: r.saved, containers: r.containers });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "error" }, { status: 502 });
  }
}

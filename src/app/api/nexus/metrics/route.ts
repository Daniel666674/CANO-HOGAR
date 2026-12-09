import { NextResponse } from "next/server";
import { nexusMetrics, tokenOk } from "@/lib/nexus";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * Figures for the client portal in Nexus. Read only, HTTPS only, bearer token from NEXUS_METRICS_TOKEN
 * (comma-separated to rotate). Without the variable the endpoint stays closed.
 */
export async function GET(req: Request) {
  if (req.headers.get("x-forwarded-proto") === "http") return new NextResponse("Solo HTTPS", { status: 403, headers });
  if (!tokenOk(req.headers.get("authorization"))) return new NextResponse("No autorizado", { status: 401, headers });
  return NextResponse.json(await nexusMetrics(), { headers });
}

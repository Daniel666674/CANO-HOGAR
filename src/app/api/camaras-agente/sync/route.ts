import { sync, type SyncInput } from "@/lib/cameras";
import { agentBody } from "../_auth";

export const dynamic = "force-dynamic";

/** The office computer checks in: it is alive, these are its cameras. Answers with the photos to take and when to call again. */
export async function POST(req: Request) {
  const r = await agentBody(req, 50_000);
  if ("res" in r) return r.res;
  return Response.json(await sync(r.body as SyncInput));
}

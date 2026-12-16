import { CameraError, recordEvent, type EventInput } from "@/lib/cameras";
import { agentBody } from "../_auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** A person or vehicle a camera saw, with a small photo. At night it becomes a WhatsApp alert. */
export async function POST(req: Request) {
  const r = await agentBody(req);
  if ("res" in r) return r.res;
  try {
    return Response.json(await recordEvent(r.body as unknown as EventInput));
  } catch (e) {
    if (e instanceof CameraError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

import { fulfill } from "@/lib/cameras";
import { agentBody } from "../_auth";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The photo someone asked for (or why it could not be taken). */
export async function POST(req: Request) {
  const r = await agentBody(req);
  if ("res" in r) return r.res;
  const id = Number(r.body.id);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Pedido inválido" }, { status: 400 });
  const out = await fulfill(id, { snapshot: typeof r.body.snapshot === "string" ? r.body.snapshot : null, error: typeof r.body.error === "string" ? r.body.error : null });
  return Response.json(out, { status: out.ok ? 200 : 409 });
}

import { agentAuth } from "@/lib/cameras";

/** The office computer's calls: a JSON body and the CAMARAS_TOKEN key. Returns the body or the error response. */
export async function agentBody(req: Request, maxBytes = 1_200_000): Promise<{ body: Record<string, unknown> } | { res: Response }> {
  const a = agentAuth(req.headers.get("authorization"));
  if (a === "off") return { res: Response.json({ error: "Las cámaras no están activadas en la app (falta CAMARAS_TOKEN)." }, { status: 503 }) };
  if (a === "bad") return { res: Response.json({ error: "Llave inválida" }, { status: 401 }) };
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > maxBytes) return { res: Response.json({ error: "Demasiado grande" }, { status: 413 }) };
  const text = await req.text();
  if (text.length > maxBytes) return { res: Response.json({ error: "Demasiado grande" }, { status: 413 }) };
  try {
    const body = JSON.parse(text || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return { body };
  } catch { return { res: Response.json({ error: "JSON inválido" }, { status: 400 }) }; }
}

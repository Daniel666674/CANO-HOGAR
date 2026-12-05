import { currentUser } from "@/lib/session";
import { getPhoto } from "@/lib/photos";

// Photos are private (the proxy already requires a session). A photo never changes: once seen, the browser keeps it.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return new Response("Sesión terminada", { status: 401 });
  const id = Number((await params).id);
  const p = Number.isInteger(id) && id > 0 ? await getPhoto(id) : null;
  if (!p) return new Response("No encontrada", { status: 404 });
  return new Response(new Uint8Array(p.data), {
    headers: { "Content-Type": p.mime, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}

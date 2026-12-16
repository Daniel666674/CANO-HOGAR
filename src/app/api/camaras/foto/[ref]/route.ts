import { isAdmin } from "@/lib/session";
import { cameraPhoto } from "@/lib/cameras";

export const dynamic = "force-dynamic";

/** A camera photo, for administrators only. */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string }> }) {
  if (!(await isAdmin())) return new Response("No autorizado", { status: 401 });
  const p = await cameraPhoto((await params).ref);
  if (!p) return new Response("No encontrada", { status: 404 });
  return new Response(Buffer.from(p.bytes), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
}

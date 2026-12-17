import { isAdmin } from "@/lib/session";
import { getProof } from "@/lib/supplier-payments";

export const dynamic = "force-dynamic";

/** The receipt of a payment (photo or PDF), for administrators only. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin())) return new Response("No autorizado", { status: 401 });
  const p = await getProof(Number((await params).id) || 0);
  if (!p) return new Response("No encontrado", { status: 404 });
  return new Response(new Uint8Array(p.data), {
    headers: {
      "Content-Type": p.mime, "Content-Disposition": `inline; filename="${encodeURIComponent(p.name)}"`,
      "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}

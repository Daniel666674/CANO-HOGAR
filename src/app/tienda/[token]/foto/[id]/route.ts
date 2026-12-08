import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { getPhoto } from "@/lib/photos";
import { openStore } from "@/lib/portal";

// Product photos for the online store: only with a valid store link, only of active products.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string; id: string }> }) {
  const { token, id: raw } = await params;
  const gate = await openStore(token);
  if (!gate.ok) return new Response("No disponible", { status: 404 });
  const id = Number(raw);
  const p = Number.isInteger(id) && id > 0 ? await getPhoto(id) : null;
  if (!p) return new Response("No encontrada", { status: 404 });
  const [prod] = await db.select({ active: products.active }).from(products).where(eq(products.id, p.productId));
  if (!prod?.active) return new Response("No encontrada", { status: 404 });
  return new Response(new Uint8Array(p.data), {
    headers: { "Content-Type": p.mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" },
  });
}

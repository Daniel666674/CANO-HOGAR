// A container document (PDF or photo). Private: only signed-in administrators and warehouse staff.
import { currentUser, isWarehouse } from "@/lib/session";
import { getShipmentFile } from "@/lib/shipment-files";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await currentUser();
  if (!me || me.mustChangePassword) return new Response("Sesión terminada", { status: 401 });
  if (!isWarehouse(me)) return new Response("Solo administradores y bodega", { status: 403 });
  const id = Number((await params).id);
  const f = Number.isInteger(id) && id > 0 ? await getShipmentFile(id) : null;
  if (!f) return new Response("No encontrado", { status: 404 });
  const download = new URL(req.url).searchParams.get("descargar") === "1";
  return new Response(new Uint8Array(f.data), {
    headers: {
      "Content-Type": f.mime,
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

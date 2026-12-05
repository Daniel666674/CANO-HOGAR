import { isAdmin } from "@/lib/session";
import { replenishment } from "@/lib/replenish";
import { toCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const rows = (await replenishment()).filter((p) => p.suggest > 0);
  const csv = toCsv([
    ["proveedor", "sku", "producto", "disponible", "en_camino", "venta_dia", "dias_para_agotarse", "dias_entrega", "punto_de_pedido", "pedir", "costo", "subtotal", "urgente"],
    ...rows.map((p) => [p.supplierName ?? "", p.sku, p.name, p.available, p.transit, p.daily, p.daysLeft ?? "", p.leadDays, p.reorderLevel, p.suggest, p.costCents / 100, (p.suggest * p.costCents) / 100, p.state === "urgent" ? "si" : "no"]),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="por-reponer.csv"' } });
}

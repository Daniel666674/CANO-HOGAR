import { isAdmin } from "@/lib/session";
import { listStock, stockStatus } from "@/lib/inventory";
import { toCsv } from "@/lib/csv";
import { rollMeters } from "@/lib/units";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const rows = await listStock();
  const csv = toCsv([
    ["sku", "nombre", "categoria", "unidad", "costo", "precio", "stock_minimo", "codigo_de_barras", "stock", "proveedor", "estado", "activo", "metros_por_rollo", "metros"],
    ...rows.map((p) => [p.sku, p.name, p.category, p.unit, p.costCents / 100, p.priceCents / 100, p.reorderPoint, p.barcode, p.qty, p.supplierName, stockStatus(p), p.active ? "si" : "no", p.unit === "rollo" ? p.metersPerRoll : null, rollMeters(p.qty, p.unit, p.metersPerRoll)]),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="productos.csv"' } });
}

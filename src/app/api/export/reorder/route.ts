import { isAdmin } from "@/lib/session";
import { listStock, stockStatus, suggestOrder } from "@/lib/inventory";
import { toCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const low = (await listStock()).filter((p) => p.active && stockStatus(p) !== "ok");
  const csv = toCsv([
    ["proveedor", "sku", "producto", "stock", "minimo", "pedir", "costo", "subtotal"],
    ...low.map((p) => { const n = suggestOrder(p); return [p.supplierName ?? "", p.sku, p.name, p.qty, p.reorderPoint, n, p.costCents / 100, (n * p.costCents) / 100]; }),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="por-reponer.csv"' } });
}

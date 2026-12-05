import { isAdmin } from "@/lib/session";
import type { NextRequest } from "next/server";
import { movementsPage, type MovementType } from "@/lib/inventory";
import { movementType } from "@/db/schema";
import { toCsv } from "@/lib/csv";
import { MOVEMENT_LABEL } from "@/lib/format";
import { REASON_LABEL } from "@/lib/reasons";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const sp = req.nextUrl.searchParams;
  const type = movementType.enumValues.find((t) => t === sp.get("type")) as MovementType | undefined;
  const types = (sp.get("types") ?? "").split(",").filter((t): t is MovementType => (movementType.enumValues as readonly string[]).includes(t));
  const num = (k: string) => { const n = Number(sp.get(k)); return Number.isFinite(n) && n > 0 ? n : undefined; };
  const { rows } = await movementsPage({ type, types, productId: num("product"), locationId: num("loc"), from: sp.get("from") || undefined, to: sp.get("to") || undefined, q: sp.get("q") || undefined, reason: sp.get("reason") || undefined, page: 1, pageSize: 50000 });
  const csv = toCsv([
    ["fecha_utc", "sku", "producto", "tipo", "cantidad", "costo_unitario", "precio_unitario", "bodega", "referencia", "nota", "motivo", "registro"],
    ...rows.map((m) => [m.createdAt.toISOString(), m.sku, m.product, MOVEMENT_LABEL[m.type], m.qtyChange, m.unitCostCents == null ? "" : m.unitCostCents / 100, m.unitPriceCents == null ? "" : m.unitPriceCents / 100, m.location, m.reference, m.note, m.reason ? REASON_LABEL[m.reason] ?? m.reason : "", m.userName ?? ""]),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="movimientos.csv"' } });
}

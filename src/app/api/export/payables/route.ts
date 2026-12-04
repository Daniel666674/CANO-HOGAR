import { isAdmin } from "@/lib/session";
import { payables } from "@/lib/import-finance";
import { AGING_LABEL, conceptLabel } from "@/lib/import-costing";
import { toCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const p = Number(new URL(req.url).searchParams.get("p")) || undefined;
  const { rows } = await payables({ supplierId: p });
  const csv = toCsv([
    ["beneficiario", "contenedor", "concepto", "detalle", "vence", "estado", "moneda", "valor", "abonado", "saldo", "trm_estimada", "saldo_en_pesos"],
    ...rows.map((r) => [
      r.supplier ?? "", r.container, conceptLabel(r.concept), r.description ?? "", r.dueOn ?? "", AGING_LABEL[r.bucket], r.currency,
      r.status.amount / 100, r.status.paid / 100, r.status.balance / 100, r.status.fxUsed ?? "", r.status.copPending != null ? r.status.copPending / 100 : "",
    ]),
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="cuentas-por-pagar.csv"' } });
}

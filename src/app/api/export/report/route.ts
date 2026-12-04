import { isAdmin } from "@/lib/session";
import { customerMonthly, lastMonths, productMargins } from "@/lib/reports";
import { toCsv } from "@/lib/csv";
import { daysAgoISO, todayISO } from "@/lib/format";

export const dynamic = "force-dynamic";
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  if (!(await isAdmin())) return new Response("Solo administradores", { status: 403 });
  const p = new URL(req.url).searchParams;
  let csv: string, name: string;
  if (p.get("kind") === "clientes") {
    const n = ["3", "6", "12"].includes(p.get("m") ?? "") ? Number(p.get("m")) : 6;
    const months = lastMonths(n);
    const rows = await customerMonthly(months);
    csv = toCsv([["cliente", "ciudad", ...months, "total", "margen", "despachos"],
      ...rows.map((r) => [r.name, r.city, ...months.map((m) => Math.round((r.months[m] ?? 0) / 100)), Math.round(r.total / 100), Math.round(r.margin / 100), r.orders])]);
    name = `ventas-por-cliente-${months[0]}-a-${months[months.length - 1]}.csv`;
  } else {
    const from = ISO.test(p.get("from") ?? "") ? p.get("from")! : daysAgoISO(29), to = ISO.test(p.get("to") ?? "") ? p.get("to")! : todayISO();
    const rows = await productMargins(from, to);
    csv = toCsv([["sku", "producto", "categoria", "unidad", "unidades", "ventas", "costo", "margen", "margen_pct"],
      ...rows.map((r) => [r.sku, r.name, r.category, r.unit, r.units, Math.round(r.revenue / 100), Math.round(r.cost / 100), Math.round(r.margin / 100), r.pct == null ? "" : Math.round(r.pct * 1000) / 10])]);
    name = `margen-por-producto-${from}-a-${to}.csv`;
  }
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } });
}

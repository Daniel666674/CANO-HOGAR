import { toCsv } from "@/lib/csv";
import { IMPORT_HEADERS } from "@/lib/inventory";

export const dynamic = "force-dynamic";

export function GET() {
  const csv = toCsv([IMPORT_HEADERS, ["ALM-010", "Almohada premium", "Dormitorio", "und", 25000, 49900, 5, "7701234567890", 12, "Textiles del Norte"]]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="plantilla-productos.csv"' } });
}

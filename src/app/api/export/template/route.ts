import { toCsv } from "@/lib/csv";
import { IMPORT_HEADERS } from "@/lib/inventory";

export const dynamic = "force-dynamic";

export function GET() {
  // One example of each way products arrive: by the unit, by the bale (bultos × unidades + sueltas), by the roll
  // with a fixed length, and by the roll with lengths that vary (metros totales → average per roll).
  // Columns: sku, nombre, categoria, presentacion, unidad, costo, precio, stock_minimo, codigo_de_barras, stock, bultos,
  // unidades_por_bulto, metros_por_rollo, metros_totales, proveedor
  const csv = toCsv([IMPORT_HEADERS,
    ["ALM-010", "Almohada premium", "Dormitorio", "unidad", "", 25000, 49900, 5, "7701234567890", 12, "", "", "", "", "Textiles del Norte"],
    ["COL-020", "Colcha estampada doble", "Colchas", "bulto", "", 40000, 65000, 30, "", 2, 4, 30, "", "", ""],
    ["TEL-030", "Tela embosada 1 cm (rollo 100 m)", "Telas", "rollo", "", 300000, 350000, 5, "", 20, "", "", 100, "", ""],
    ["JAC-040", "Jacquard gris", "Telas", "rollo", "", "", "", 10, "", 845, "", "", "", 61000, ""],
  ]);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="plantilla-productos.csv"' } });
}

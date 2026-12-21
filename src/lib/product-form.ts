import { z } from "zod";
import { UNITS } from "@/lib/units";

const units = UNITS.map((u) => u.code) as [string, ...string[]];
const pesos = z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().min(0).optional());

export const productSchema = z.object({
  sku: z.string().trim().min(1, "El SKU es obligatorio"),
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  category: z.string().trim().optional(),
  unit: z.string().trim().min(1).default("und"),
  // Missing for users who don't see money: the stored values are left as they are.
  cost: pesos, price: pesos,
  reorderPoint: z.coerce.number().min(0, "El mínimo no puede ser negativo"),
  barcode: z.string().transform((v) => v.replace(/\s+/g, "")).pipe(z.string().max(48, "Código de barras demasiado largo")).optional(),
  supplierId: z.string().optional(),
  weightKg: z.preprocess((v) => (v === "" || v == null ? undefined : String(v).replace(",", ".")), z.coerce.number().min(0, "El peso no puede ser negativo").max(100000).optional()),
  volumeM3: z.preprocess((v) => (v === "" || v == null ? undefined : String(v).replace(",", ".")), z.coerce.number().min(0, "El volumen no puede ser negativo").max(1000).optional()),
  metersPerRoll: z.preprocess((v) => (v === "" || v == null ? undefined : String(v).replace(",", ".")), z.coerce.number().positive("Los metros por rollo deben ser más de 0").max(100000, "Revisa los metros por rollo").optional()),
});

/** Fields to save. Cost and price are only included when they were sent and the user may change them. */
export function toRow(d: z.infer<typeof productSchema>, finance: boolean) {
  return {
    sku: d.sku, name: d.name, category: d.category || null,
    unit: units.includes(d.unit) ? d.unit : d.unit.slice(0, 20),
    reorderPoint: Math.round(d.reorderPoint * 1000) / 1000, barcode: d.barcode || null,
    supplierId: d.supplierId ? Number(d.supplierId) : null,
    weightKg: d.weightKg ?? null, volumeM3: d.volumeM3 ?? null,
    // Only rolls have meters per roll; any other unit clears it.
    metersPerRoll: d.unit === "rollo" ? (d.metersPerRoll != null ? Math.round(d.metersPerRoll * 1000) / 1000 : null) : null,
    ...(finance && d.cost != null ? { costCents: Math.round(d.cost * 100) } : {}),
    ...(finance && d.price != null ? { priceCents: Math.round(d.price * 100) } : {}),
  };
}

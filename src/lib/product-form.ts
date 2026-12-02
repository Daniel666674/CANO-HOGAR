import { z } from "zod";

export const productSchema = z.object({
  sku: z.string().trim().min(1, "El SKU es obligatorio"),
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  category: z.string().trim().optional(),
  unit: z.string().trim().min(1).default("und"),
  cost: z.coerce.number().min(0), price: z.coerce.number().min(0),
  reorderPoint: z.coerce.number().int().min(0),
  barcode: z.string().trim().optional(),
  supplierId: z.string().optional(),
});

export function toRow(d: z.infer<typeof productSchema>) {
  return {
    sku: d.sku, name: d.name, category: d.category || null, unit: d.unit,
    costCents: Math.round(d.cost * 100), priceCents: Math.round(d.price * 100),
    reorderPoint: d.reorderPoint, barcode: d.barcode || null,
    supplierId: d.supplierId ? Number(d.supplierId) : null,
  };
}

// Supplier form: one schema for creating and editing.
import { z } from "zod";
import { SUPPLIER_KINDS } from "@/lib/import-costing";

const optText = z.string().trim().optional();
export const supplierSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  kind: z.enum(Object.keys(SUPPLIER_KINDS) as [keyof typeof SUPPLIER_KINDS, ...(keyof typeof SUPPLIER_KINDS)[]]).default("fabricante"),
  phone: optText, email: optText, notes: optText, country: optText, taxId: optText, contactName: optText, paymentTerms: optText, bankInfo: optText,
  currency: z.enum(["USD", "COP"]).default("USD"),
  leadTimeDays: z.string().trim().optional().refine((v) => !v || (/^\d{1,3}$/.test(v) && Number(v) <= 365), "Los días de entrega van de 0 a 365"),
  depositPct: z.string().trim().optional().refine((v) => !v || (/^\d{1,3}$/.test(v) && Number(v) <= 100), "El anticipo debe ser un porcentaje entre 0 y 100"),
});

export function supplierRow(d: z.infer<typeof supplierSchema>) {
  const o = (v?: string) => (v ? v : null);
  return {
    name: d.name, kind: d.kind, phone: o(d.phone), email: o(d.email), notes: o(d.notes), country: o(d.country), taxId: o(d.taxId),
    contactName: o(d.contactName), paymentTerms: o(d.paymentTerms), bankInfo: o(d.bankInfo), currency: d.currency,
    depositPct: d.depositPct ? Number(d.depositPct) : null,
    leadTimeDays: d.leadTimeDays ? Number(d.leadTimeDays) : null,
  };
}

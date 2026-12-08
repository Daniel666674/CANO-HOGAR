import { z } from "zod";
import { parseAmount } from "@/lib/csv";

const opt = z.string().trim().optional();
export const customerSchema = z.object({
  name: z.string().trim().min(1, "Escribe la razón social"),
  nit: opt, contact: opt, phone: opt, email: opt, address: opt, city: opt, notes: opt,
  creditDays: z.preprocess((v) => (v === "" || v == null ? undefined : v), z.coerce.number().int("Los días de crédito deben ser un número entero").min(0).max(365).optional()),
  creditLimit: opt,
  priceListId: opt, sellerId: opt,
});

/** Fields to save. Credit terms are only changed by users who see finances. */
export function customerRow(d: z.infer<typeof customerSchema>, finance: boolean) {
  const limit = d.creditLimit ? parseAmount(d.creditLimit) : NaN;
  return {
    name: d.name, nit: d.nit?.replace(/\s+/g, "") || null, contact: d.contact || null, phone: d.phone || null,
    email: d.email || null, address: d.address || null, city: d.city || null, notes: d.notes || null,
    ...(finance ? {
      creditDays: d.creditDays ?? 30, creditLimitCents: Number.isFinite(limit) && limit > 0 ? Math.round(limit * 100) : null,
      ...(d.priceListId !== undefined ? { priceListId: Number(d.priceListId) > 0 ? Number(d.priceListId) : null } : {}),
      ...(d.sellerId !== undefined ? { sellerId: Number(d.sellerId) > 0 ? Number(d.sellerId) : null } : {}),
    } : {}),
  };
}

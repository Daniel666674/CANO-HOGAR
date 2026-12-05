// NIT / RUT can repeat (a company with several branches, a person who is customer and supplier…),
// but only after the person confirms it. Numbers are compared by their digits: 900.123.456-7 = 9001234567.
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, suppliers } from "@/db/schema";

export type TaxKind = "customer" | "supplier";
export const taxDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

/** Others with the same NIT / RUT (at most 5). */
export async function sameTaxId(kind: TaxKind, value: string | null | undefined, excludeId?: number) {
  const d = taxDigits(value);
  if (d.length < 5) return [];
  const t = kind === "customer" ? customers : suppliers;
  const col = kind === "customer" ? customers.nit : suppliers.taxId;
  return db.select({ id: t.id, name: t.name, value: col }).from(t)
    .where(and(sql`regexp_replace(coalesce(${col}, ''), '[^0-9]', '', 'g') = ${d}`, excludeId ? ne(t.id, excludeId) : undefined))
    .limit(5);
}

/** Server side: stop unless the form says the person accepted the repeated NIT / RUT. */
export async function taxIdProblem(kind: TaxKind, value: string | null | undefined, form: FormData, excludeId?: number) {
  if (form.get("dupTaxOk") === "1") return null;
  if (excludeId) {
    // Saving a record without changing its NIT / RUT never asks again.
    const [cur] = kind === "customer"
      ? await db.select({ v: customers.nit }).from(customers).where(eq(customers.id, excludeId))
      : await db.select({ v: suppliers.taxId }).from(suppliers).where(eq(suppliers.id, excludeId));
    if (cur && taxDigits(cur.v) === taxDigits(value)) return null;
  }
  const m = await sameTaxId(kind, value, excludeId);
  if (!m.length) return null;
  return `Ya existe ${m.map((x) => `«${x.name}»`).join(", ")} con el NIT / RUT ${value}. Confirma si quieres repetirlo.`;
}

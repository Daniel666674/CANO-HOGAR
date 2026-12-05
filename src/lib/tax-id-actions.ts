"use server";
import { currentUser } from "@/lib/session";
import { sameTaxId, type TaxKind } from "@/lib/tax-id";

/** Asked by the form before saving, so it can ask "¿repetir el NIT / RUT?". */
export async function checkTaxId(kind: TaxKind, value: string, excludeId?: number) {
  if (!(await currentUser())) return [];
  if (kind !== "customer" && kind !== "supplier") return [];
  return (await sameTaxId(kind, String(value).slice(0, 40), excludeId ? Number(excludeId) : undefined)).map((m) => ({ id: m.id, name: m.name, value: m.value }));
}

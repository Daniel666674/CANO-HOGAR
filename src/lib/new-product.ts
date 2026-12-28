// Creating a product the way it arrives: by the roll (with its meters), by the bale (bulto, with its units) or by the
// unit, together with the stock that is coming in. The quantities are always kept in one base unit:
//   · Rollo  → unit «rollo»; meters per roll fixed (all rolls the same) or an average (rolls vary).
//   · Bulto  → unit «und» plus a pack «Bulto» of N units with its own barcode: 4 bultos × 30 + 2 sueltas = 122 und.
//   · Unidad → unit «und».
//   · Otra   → metro, kilo, m² or paquete, as before.
// Cost and price can be typed per roll or per meter, per bale or per unit: they are stored per base unit.
// planNewProduct() is the pure part (checks and conversions); createProductWithStock() writes everything in one go.

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { productPacks, products } from "@/db/schema";
import { InventoryError, recordMovementTx } from "@/lib/inventory";
import { planNewProduct, type NewProductInput } from "@/lib/new-product-plan";
import { assertCodeFree } from "@/lib/codes";
import { nextInternalBarcode } from "@/lib/internal-barcode";
import { round3 } from "@/lib/units";

const bad = (m: string): never => { throw new InventoryError(m); };

export { OTHER_UNITS, planNewProduct, type NewProductInput, type Presentation, type ProductPlan } from "@/lib/new-product-plan";

/** "Cobija burbuja" → "COB-BUR-001": the first letters of the first words, then the next free number. */
export async function suggestSku(name: string) {
  const words = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
  const base = (words.slice(0, 3).map((w) => w.slice(0, 3)).join("-") || "PROD").slice(0, 14);
  const taken = new Set((await db.execute<{ sku: string }>(sql`select upper(sku) as sku from products where upper(sku) like ${base + "-%"}`)).map((r) => r.sku));
  for (let n = 1; n < 100000; n++) { const s = `${base}-${String(n).padStart(3, "0")}`; if (!taken.has(s)) return s; }
  return `${base}-${Date.now()}`;
}

export interface CreateResult { id: number; sku: string; barcode: string; packBarcode: string | null; summary: string }

/**
 * Creates the product, its «Bulto» pack, and the stock coming in (a purchase in the chosen warehouse, with its meters
 * for rolls that vary), all or nothing. Cost and price are only saved for users who see money (finance).
 */
export async function createProductWithStock(i: NewProductInput, opts: { locationId: number; userId: number | null; finance: boolean; reference?: string }): Promise<CreateResult> {
  const plan = planNewProduct(i);
  const name = i.name.trim().replace(/\s+/g, " ");
  const [dup] = await db.execute<{ id: number; name: string }>(sql`select id, name from products where active and merged_into is null and lower(name) = lower(${name}) limit 1`);
  if (dup) bad(`Ya existe «${dup.name}». Si llegó más, regístralo como compra en ese producto en lugar de crear otro.`);
  const sku = i.sku?.trim() || await suggestSku(name);
  const [skuTaken] = await db.execute<{ id: number }>(sql`select id from products where lower(sku) = lower(${sku}) limit 1`);
  if (skuTaken) bad(`El SKU ${sku} ya existe.`);
  const typed = (i.barcode ?? "").replace(/\s+/g, "");
  if (typed) await assertCodeFree(typed);

  return db.transaction(async (tx) => {
    const [p] = await tx.insert(products).values({
      sku, name, category: i.category?.trim() || null, unit: plan.unit, supplierId: i.supplierId ?? null,
      reorderPoint: round3(i.reorderPoint ?? 0), barcode: typed || await nextInternalBarcode(tx),
      metersPerRoll: plan.metersPerRoll, metersAvg: plan.metersAvg,
      ...(opts.finance && plan.costCents != null ? { costCents: plan.costCents } : {}),
      ...(opts.finance && plan.priceCents != null ? { priceCents: plan.priceCents } : {}),
    }).returning();
    let packBarcode: string | null = null;
    if (plan.packQty) {
      const [pack] = await tx.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: plan.packQty, barcode: await nextInternalBarcode(tx) }).returning();
      packBarcode = pack.barcode;
    }
    if (plan.qty > 0) {
      await recordMovementTx(tx, {
        productId: p.id, locationId: opts.locationId, type: "purchase", quantity: plan.qty,
        unitCostCents: opts.finance && plan.costCents ? plan.costCents : null,
        reference: opts.reference?.trim() || "Ingreso inicial", note: plan.summary, userId: opts.userId, meters: plan.meters,
      });
    }
    return { id: p.id, sku, barcode: p.barcode!, packBarcode, summary: plan.summary };
  });
}

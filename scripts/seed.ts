// Demo data for local development only. Never run against production.
import { db, sql } from "../src/db";
import { locations, products, stockMovements, suppliers } from "../src/db/schema";

async function main() {
  const [loc] = await db.insert(locations).values({ name: "Principal" }).onConflictDoNothing().returning();
  const locId = loc?.id ?? (await db.select().from(locations))[0].id;
  const sup = await db.insert(suppliers).values([
    { name: "Textiles del Norte", phone: "300 111 2233", email: "ventas@textilesnorte.co" },
    { name: "Hogar & Cocina SAS", phone: "310 444 5566" },
  ]).onConflictDoNothing().returning();
  const [s1, s2] = sup;

  const items = [
    ["ALM-001", "Almohada clásica", "Dormitorio", 18000, 35000, 5, 40, s1],
    ["SAB-002", "Juego de sábanas queen", "Dormitorio", 45000, 89000, 4, 9, s1],
    ["COB-003", "Cobija térmica", "Dormitorio", 52000, 99000, 3, 6, s1],
    ["OLL-004", "Olla a presión 6L", "Cocina", 60000, 119000, 2, 14, s2],
    ["SAR-005", "Sartén antiadherente 28cm", "Cocina", 28000, 59900, 4, 3, s2],
    ["CUB-006", "Set cubiertos 24 piezas", "Cocina", 32000, 69900, 3, 18, s2],
    ["TOA-007", "Toalla de baño", "Baño", 12000, 24900, 10, 60, s1],
    ["CES-008", "Cesta organizadora", "Organización", 9000, 19900, 6, 0, null],
    ["VAS-009", "Vaso de vidrio x6", "Cocina", 14000, 29900, 5, 33, s2],
    ["COR-010", "Cortina blackout", "Decoración", 38000, 79000, 3, 8, s1],
  ] as const;

  const now = Date.now();
  for (const [sku, name, category, cost, price, reorder, stock, s] of items) {
    const [p] = await db.insert(products).values({
      sku, name, category, costCents: cost * 100, priceCents: price * 100, reorderPoint: reorder, supplierId: s?.id ?? null,
    }).onConflictDoNothing().returning();
    if (!p || stock === 0) continue;
    const bought = stock + 25; // bought more, sold some over the last 2 weeks
    await db.insert(stockMovements).values({ productId: p.id, locationId: locId, type: "purchase", qtyChange: bought, unitCostCents: cost * 100, reference: "FC-1001", note: "Stock inicial", createdAt: new Date(now - 20 * 864e5) });
    let left = bought - stock, d = 13;
    while (left > 0 && d >= 0) {
      const q = Math.min(left, 1 + ((d * 7 + sku.length) % 4));
      await db.insert(stockMovements).values({ productId: p.id, locationId: locId, type: "sale", qtyChange: -q, unitCostCents: cost * 100, unitPriceCents: price * 100, createdAt: new Date(now - d * 864e5 - (d % 5) * 3.6e6) });
      left -= q; d -= 1 + (d % 3);
    }
  }
  console.log("Seed listo");
  await sql.end();
}
main();

import { db, sql } from "../src/db";
import { locations, products } from "../src/db/schema";
import { recordMovement } from "../src/lib/inventory";

async function main() {
  const [loc] = await db.insert(locations).values({ name: "Principal" }).onConflictDoNothing().returning();
  const locId = loc?.id ?? (await db.select().from(locations))[0].id;
  const items = [
    { sku: "ALM-001", name: "Almohada clásica", category: "Dormitorio", costCents: 1800000, priceCents: 3500000, reorderPoint: 5, qty: 20 },
    { sku: "SAB-002", name: "Juego de sábanas queen", category: "Dormitorio", costCents: 4500000, priceCents: 8900000, reorderPoint: 4, qty: 3 },
    { sku: "OLL-003", name: "Olla a presión 6L", category: "Cocina", costCents: 6000000, priceCents: 11900000, reorderPoint: 2, qty: 8 },
  ];
  for (const { qty, ...p } of items) {
    const [row] = await db.insert(products).values(p).onConflictDoNothing().returning();
    if (row) await recordMovement({ productId: row.id, locationId: locId, type: "purchase", quantity: qty, note: "Stock inicial" });
  }
  console.log("Seed listo");
  await sql.end();
}
main();

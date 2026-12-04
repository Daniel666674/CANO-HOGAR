// One-time data loads asked for by the business (real data, not demo data). Runs after the migrations on every
// deploy; each task runs once: its name is stored in data_tasks and it is skipped afterwards.
import { asc, eq, sql } from "drizzle-orm";
import { db, sql as pg } from "../src/db";
import { dataTasks, productPacks, products, users } from "../src/db/schema";
import { nextInternalBarcode } from "../src/lib/internal-barcode";
import { defaultLocationId, recordMovement } from "../src/lib/inventory";

type Task = { name: string; run: () => Promise<string> };

const TASKS: Task[] = [
  {
    // 225 bultos × 80 = 18.000 cobijas already in the warehouse, at the estimated landed cost of $23.300; sold at $26.000.
    name: "2026-12-cobija-burbuja-ingreso",
    async run() {
      const [exists] = await db.select({ id: products.id }).from(products).where(sql`lower(${products.name}) = 'cobija burbuja'`).limit(1);
      if (exists) return `ya existía (producto ${exists.id}): no se cargó nada`;
      const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).orderBy(asc(users.id)).limit(1);
      let sku = "COB-BURB-001";
      for (let i = 2; (await db.select({ id: products.id }).from(products).where(eq(products.sku, sku))).length; i++) sku = `COB-BURB-${String(i).padStart(3, "0")}`;
      const [p] = await db.insert(products).values({
        sku, name: "Cobija Burbuja", category: "Cobijas", unit: "und", barcode: await nextInternalBarcode(),
        costCents: 2_330_000, priceCents: 2_600_000, reorderPoint: 0,
      }).returning();
      const [pack] = await db.insert(productPacks).values({ productId: p.id, name: "Bulto", qty: 80, barcode: await nextInternalBarcode() }).returning();
      const locationId = await defaultLocationId();
      await recordMovement({
        productId: p.id, locationId, type: "purchase", quantity: 18_000, unitCostCents: 2_330_000,
        reference: "Ingreso inicial · 225 bultos × 80", note: "23.400 kg en total (104 kg por bulto, 1,3 kg por cobija)", userId: admin?.id ?? null,
      });
      return `producto ${p.id} ${sku} código ${p.barcode}, bulto ×80 código ${pack.barcode}, 18.000 und a $23.300 en bodega ${locationId}`;
    },
  },
];

async function main() {
  if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) { console.log("data tasks: no database, skipped"); return; }
  const done = new Set((await db.select({ name: dataTasks.name }).from(dataTasks)).map((r) => r.name));
  for (const t of TASKS) {
    if (done.has(t.name)) continue;
    const result = await t.run();
    await db.insert(dataTasks).values({ name: t.name, result });
    console.log(`data task ${t.name}: ${result}`);
  }
  await pg.end();
}

main().catch(async (e) => { console.error("data tasks failed:", e); await pg.end(); process.exit(1); });

import assert from "node:assert/strict";
import { db, sql } from "../src/db";
import { locations, products } from "../src/db/schema";
import { InventoryError, listStock, recordMovement, transferStock } from "../src/lib/inventory";

async function main() {
  const tag = Date.now().toString();
  const [a] = await db.insert(locations).values({ name: "A" + tag }).returning();
  const [b] = await db.insert(locations).values({ name: "B" + tag }).returning();
  const [p] = await db.insert(products).values({ sku: "T" + tag, name: "Test" }).returning();
  const qty = async (loc?: number) => (await listStock(loc)).find((r) => r.id === p.id)!.qty;

  await recordMovement({ productId: p.id, locationId: a.id, type: "purchase", quantity: 10 });
  assert.equal(await qty(a.id), 10);

  await recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 4 });
  assert.equal(await qty(a.id), 6);

  await assert.rejects(recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 7 }), InventoryError);
  assert.equal(await qty(a.id), 6);

  await transferStock({ productId: p.id, fromLocationId: a.id, toLocationId: b.id, quantity: 2 });
  assert.equal(await qty(a.id), 4);
  assert.equal(await qty(b.id), 2);
  assert.equal(await qty(), 6);

  await recordMovement({ productId: p.id, locationId: a.id, type: "adjustment", quantity: -1, note: "dañado" });
  assert.equal(await qty(a.id), 3);

  // Concurrency: 5 simultaneous sales of 1 against stock of 3 -> exactly 3 succeed.
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => recordMovement({ productId: p.id, locationId: a.id, type: "sale", quantity: 1 })),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(await qty(a.id), 0);

  console.log("OK: all ledger tests passed");
  await sql.end();
}
main().catch((e) => { console.error(e); process.exit(1); });

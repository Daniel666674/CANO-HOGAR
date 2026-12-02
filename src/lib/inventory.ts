import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { locations, products, stockMovements, movementType } from "@/db/schema";

export type MovementType = (typeof movementType.enumValues)[number];

const SIGN: Record<Exclude<MovementType, "adjustment">, 1 | -1> = {
  purchase: 1, return: 1, transfer_in: 1, sale: -1, transfer_out: -1,
};

export class InventoryError extends Error {}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function currentStock(tx: Tx, productId: number, locationId: number) {
  const [row] = await tx
    .select({ qty: sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::int` })
    .from(stockMovements)
    .where(and(eq(stockMovements.productId, productId), eq(stockMovements.locationId, locationId)));
  return row.qty;
}

export interface MovementInput {
  productId: number;
  locationId: number;
  type: MovementType;
  /** Positive quantity for every type except "adjustment", where it is signed. */
  quantity: number;
  unitCostCents?: number | null;
  reference?: string | null;
  note?: string | null;
}

async function insertMovement(tx: Tx, m: MovementInput, transferGroup?: string) {
  if (!Number.isInteger(m.quantity) || m.quantity === 0) {
    throw new InventoryError("La cantidad debe ser un número entero distinto de cero.");
  }
  let delta: number;
  if (m.type === "adjustment") {
    delta = m.quantity;
  } else {
    if (m.quantity < 0) throw new InventoryError("La cantidad debe ser positiva.");
    delta = m.quantity * SIGN[m.type];
  }

  // Lock the product row so concurrent movements for it are serialized.
  const locked = await tx.execute(sql`select id from ${products} where id = ${m.productId} for update`);
  if (locked.length === 0) throw new InventoryError("Producto no encontrado.");

  if (delta < 0) {
    const have = await currentStock(tx, m.productId, m.locationId);
    if (have + delta < 0) {
      throw new InventoryError(`Stock insuficiente: hay ${have} y se intentó sacar ${-delta}.`);
    }
  }
  await tx.insert(stockMovements).values({
    productId: m.productId,
    locationId: m.locationId,
    type: m.type,
    qtyChange: delta,
    unitCostCents: m.unitCostCents ?? null,
    reference: m.reference || null,
    note: m.note || null,
    transferGroup: transferGroup ?? null,
  });
}

export function recordMovement(m: MovementInput) {
  return db.transaction((tx) => insertMovement(tx, m));
}

export function transferStock(args: {
  productId: number; fromLocationId: number; toLocationId: number; quantity: number; note?: string | null;
}) {
  if (args.fromLocationId === args.toLocationId) {
    throw new InventoryError("El origen y el destino deben ser distintos.");
  }
  const group = crypto.randomUUID();
  return db.transaction(async (tx) => {
    await insertMovement(tx, { productId: args.productId, locationId: args.fromLocationId, type: "transfer_out", quantity: args.quantity, note: args.note }, group);
    await insertMovement(tx, { productId: args.productId, locationId: args.toLocationId, type: "transfer_in", quantity: args.quantity, note: args.note }, group);
  });
}

/** Stock per product (summed over all locations, or one location). */
export async function listStock(locationId?: number) {
  const qty = sql<number>`coalesce(sum(${stockMovements.qtyChange}), 0)::int`;
  const join = locationId
    ? and(eq(stockMovements.productId, products.id), eq(stockMovements.locationId, locationId))
    : eq(stockMovements.productId, products.id);
  return db
    .select({
      id: products.id, sku: products.sku, name: products.name, category: products.category,
      unit: products.unit, costCents: products.costCents, priceCents: products.priceCents,
      reorderPoint: products.reorderPoint, active: products.active, qty,
    })
    .from(products)
    .leftJoin(stockMovements, join)
    .groupBy(products.id)
    .orderBy(products.name);
}

export async function recentMovements(limit = 100) {
  return db
    .select({
      id: stockMovements.id, createdAt: stockMovements.createdAt, type: stockMovements.type,
      qtyChange: stockMovements.qtyChange, reference: stockMovements.reference, note: stockMovements.note,
      sku: products.sku, product: products.name, location: locations.name,
    })
    .from(stockMovements)
    .innerJoin(products, eq(products.id, stockMovements.productId))
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(limit);
}

export const listLocations = () => db.select().from(locations).where(eq(locations.active, true)).orderBy(locations.id);

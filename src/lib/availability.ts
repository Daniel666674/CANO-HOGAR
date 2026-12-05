// What can really be promised: stock − reserved (confirmed orders not dispatched yet) = available,
// plus what is on its way (containers on the water or in port, and what open purchase orders still have to bring).
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { shipmentLines, shipments } from "@/db/schema";
import { reservedByProduct } from "@/lib/sales";
import { poPendingByProduct } from "@/lib/purchase-orders";
import { round3 } from "@/lib/units";

export async function inTransitByProduct(locationId?: number) {
  const rows = await db.select({ productId: shipmentLines.productId, qty: sql<number>`sum(${shipmentLines.qtyExpected})::float8` })
    .from(shipmentLines).innerJoin(shipments, eq(shipments.id, shipmentLines.shipmentId))
    .where(and(inArray(shipments.status, ["transit", "port"]), locationId ? eq(shipments.locationId, locationId) : undefined))
    .groupBy(shipmentLines.productId);
  return new Map(rows.map((r) => [r.productId, r.qty]));
}

export type Availability = { reserved: number; available: number; transit: number; transitShip: number; transitPo: number };

/** Reserved / available / in transit for every product (all warehouses, or one). */
export async function availability(locationId?: number) {
  const [reserved, ships, pos] = await Promise.all([reservedByProduct(locationId), inTransitByProduct(locationId), poPendingByProduct(locationId)]);
  return (p: { id: number; qty: number }): Availability => {
    const r = reserved.get(p.id) ?? 0, s = ships.get(p.id) ?? 0, o = pos.get(p.id) ?? 0;
    return { reserved: r, available: round3(p.qty - r), transit: round3(s + o), transitShip: s, transitPo: o };
  };
}

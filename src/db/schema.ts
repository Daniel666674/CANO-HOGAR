import {
  pgTable, serial, text, integer, boolean, timestamp, pgEnum, index, check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const movementType = pgEnum("movement_type", [
  "purchase",      // stock received from a supplier (+)
  "sale",          // stock sold (-)
  "return",        // customer return (+)
  "adjustment",    // count correction or damage/loss (+/-)
  "transfer_in",   // arrived from another location (+)
  "transfer_out",  // sent to another location (-)
]);

export const locations = pgTable("locations", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  active: boolean("active").notNull().default(true),
});

export const suppliers = pgTable("suppliers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  phone: text("phone"),
  email: text("email"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
});

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  sku: text("sku").notNull().unique(),
  name: text("name").notNull(),
  // Reserved for the barcode scanner; nullable until the equipment is chosen.
  barcode: text("barcode").unique(),
  category: text("category"),
  unit: text("unit").notNull().default("und"),
  costCents: integer("cost_cents").notNull().default(0),
  priceCents: integer("price_cents").notNull().default(0),
  reorderPoint: integer("reorder_point").notNull().default(0),
  supplierId: integer("supplier_id").references(() => suppliers.id),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Append-only ledger. Current stock = SUM(qty_change). Never update or delete rows;
// fix mistakes with a new "adjustment" movement.
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id").notNull().references(() => products.id),
    locationId: integer("location_id").notNull().references(() => locations.id),
    type: movementType("type").notNull(),
    qtyChange: integer("qty_change").notNull(), // signed
    unitCostCents: integer("unit_cost_cents"),   // cost at the time (for margin and valuation)
    unitPriceCents: integer("unit_price_cents"), // sale price at the time (sales only)
    reference: text("reference"), // invoice / PO / order number
    note: text("note"),
    transferGroup: text("transfer_group"), // links the two rows of a transfer
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("movements_product_location_idx").on(t.productId, t.locationId),
    index("movements_created_idx").on(t.createdAt),
    check("qty_nonzero", sql`${t.qtyChange} <> 0`),
  ],
);

export type Product = typeof products.$inferSelect;
export type Supplier = typeof suppliers.$inferSelect;
export type Location = typeof locations.$inferSelect;
export type StockMovement = typeof stockMovements.$inferSelect;

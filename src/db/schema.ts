import {
  customType, pgTable, type AnyPgColumn, serial, text, integer, boolean, timestamp, pgEnum, index, uniqueIndex, check, numeric, bigint, date, pgSequence, jsonb,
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

// admin: everything. bodega: warehouse work, no costs, margins or financial reports.
// vendedor: sells (orders, customers, list prices and availability); no inventory operations and no costs.
export const userRole = pgEnum("user_role", ["admin", "bodega", "vendedor"]);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  username: text("username").notNull().unique(), // stored lowercase
  passwordHash: text("password_hash").notNull(),
  role: userRole("role").notNull().default("bodega"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  // Security
  mustChangePassword: boolean("must_change_password").notNull().default(false), // set when an admin sets the password
  sessionVersion: integer("session_version").notNull().default(1), // bump to sign the user out everywhere
  lastLoginAt: timestamp("last_login_at"),
  totpSecret: text("totp_secret"), // two-step verification secret, encrypted (AES-GCM)
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  totpLastStep: bigint("totp_last_step", { mode: "number" }), // last code used, so a code works only once
  locationId: integer("location_id").references((): AnyPgColumn => locations.id), // works only in this warehouse (null = all)
  phone: text("phone"),
  sofiaEnabled: boolean("sofia_enabled").notNull().default(true), // can write to Sofía by WhatsApp // WhatsApp number (digits with country code, e.g. 573001234567): lets Sofía recognize the person
  sofiaDigest: boolean("sofia_digest").notNull().default(false), // gets Sofía's morning summary by WhatsApp
  sofiaAlerts: boolean("sofia_alerts").notNull().default(false), // gets urgent alerts by WhatsApp during the day
  sofiaAutopilot: boolean("sofia_autopilot").notNull().default(false), // the owner: gets the autopilot list, the night review and cash warnings
  /** Salesperson's commission % (null = the company default in Configuración). */
  commissionPct: numeric("commission_pct", { precision: 5, scale: 2, mode: "number" }),
}, (t) => [uniqueIndex("users_phone_unique").on(t.phone)]);

/**
 * Fingerprint / Face ID sign-in (WebAuthn passkeys). The phone or computer keeps the private key and only
 * unlocks it with the person's fingerprint, face or screen lock; we store the public key.
 */
export const passkeys = pgTable("passkeys", {
  id: text("id").primaryKey(), // credential id (base64url), unique per device
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull(), // COSE public key, base64url
  counter: bigint("counter", { mode: "number" }).notNull().default(0),
  transports: text("transports"), // comma separated (internal, hybrid, usb…)
  deviceType: text("device_type"), // singleDevice | multiDevice (synced, e.g. iCloud Keychain)
  backedUp: boolean("backed_up").notNull().default(false),
  name: text("name").notNull(), // "iPhone · Safari", editable
  createdAt: timestamp("created_at").notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at"),
}, (t) => [index("passkeys_user").on(t.userId)]);
export type Passkey = typeof passkeys.$inferSelect;

/** Sign-in history and security changes, for the access log and lockouts. */
export const loginEvents = pgTable("login_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  username: text("username").notNull(), // as typed, lowercase
  event: text("event").notNull(), // ok, bad_password, bad_code, blocked, inactive, logout, password_changed, password_reset, totp_on, totp_off, sessions_revoked, unlocked
  ip: text("ip"),
  userAgent: text("user_agent"),
  at: timestamp("at").notNull().defaultNow(),
}, (t) => [index("login_events_username_at").on(t.username, t.at), index("login_events_ip_at").on(t.ip, t.at), index("login_events_user_at").on(t.userId, t.at)]);
export type LoginEvent = typeof loginEvents.$inferSelect;

// Quantities allow decimals: fabric is sold by meters and kilos.
const qty = (name: string) => numeric(name, { precision: 14, scale: 3, mode: "number" });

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
  // fabricante | agente_carga (naviera / freight forwarder) | agencia_aduanas | transportador | otro
  kind: text("kind").notNull().default("fabricante"),
  country: text("country"),
  taxId: text("tax_id"),            // NIT, RUC, GST…
  contactName: text("contact_name"),
  currency: text("currency").notNull().default("USD"), // USD | COP: the currency it bills in
  paymentTerms: text("payment_terms"), // "30% anticipo, 70% contra copia del BL"
  depositPct: integer("deposit_pct"),  // usual deposit, used to plan the payments of a new container
  bankInfo: text("bank_info"),
  leadTimeDays: integer("lead_time_days"), // days from ordering to having the goods in the warehouse (null = estimate)
});

export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  sku: text("sku").notNull().unique(),
  name: text("name").notNull(),
  // Code printed on the roll or package label, read by the USB scanner. Optional and unique.
  barcode: text("barcode").unique(),
  category: text("category"),
  unit: text("unit").notNull().default("und"),
  costCents: integer("cost_cents").notNull().default(0),
  priceCents: integer("price_cents").notNull().default(0),
  reorderPoint: qty("reorder_point").notNull().default(0),
  supplierId: integer("supplier_id").references(() => suppliers.id),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  weightKg: numeric("weight_kg", { precision: 10, scale: 3, mode: "number" }),   // per unit
  volumeM3: numeric("volume_m3", { precision: 12, scale: 5, mode: "number" }),   // per unit
  // Fabric sold by the roll: every roll of this product has this many meters, so stock is also shown in meters.
  metersPerRoll: numeric("meters_per_roll", { precision: 10, scale: 3, mode: "number" }),
  // The rolls vary in length: metersPerRoll is then a weighted average, blended with the meters of each entry
  // (like the average cost) and recalibrated when the warehouse measures the real total. Meters are shown as «≈».
  metersAvg: boolean("meters_avg").notNull().default(false),
  // Unified into another product (e.g. the colors of one fabric): inactive, and its old codes lead to that product.
  mergedInto: integer("merged_into").references((): AnyPgColumn => products.id),
  mergedAt: timestamp("merged_at"),
}, (t) => [check("meters_per_roll_positive", sql`${t.metersPerRoll} > 0`)]);

/** Where a product sits inside each warehouse (aisle, shelf, level): "A-03-2". */
export const productBins = pgTable("product_bins", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  bin: text("bin").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("product_bins_unique").on(t.productId, t.locationId)]);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Product photos, resized in the browser before upload (kept small: a few hundred KB each). */
export const productPhotos = pgTable("product_photos", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  data: bytea("data").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  sortOrder: integer("sort_order").notNull().default(0), // the lowest is the main photo
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("product_photos_product_idx").on(t.productId, t.sortOrder)]);

/** Every change of a product's cost (filled by a database trigger, so no path can skip it). */
export const productCostHistory = pgTable("product_cost_history", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  oldCents: integer("old_cents").notNull(),
  newCents: integer("new_cents").notNull(),
  ref: text("ref"),     // what changed it: "Compra OC-00003", "Costo final MSKU…", "Edición manual"
  userId: integer("user_id").references(() => users.id),
  changedAt: timestamp("changed_at").notNull().defaultNow(),
}, (t) => [index("product_cost_history_product_idx").on(t.productId, t.changedAt)]);

/** Every change of the meters per roll of a fabric with average meters: by an entry, a measured total or by hand. */
export const productMeterHistory = pgTable("product_meter_history", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  oldMeters: numeric("old_meters", { precision: 10, scale: 3, mode: "number" }),
  newMeters: numeric("new_meters", { precision: 10, scale: 3, mode: "number" }).notNull(),
  rolls: qty("rolls"),                      // rolls in stock at the time
  ref: text("ref"),                         // «Entrada CONT-123: 200 rollos, 15.000 m», «Medición: 61.000 m»
  userId: integer("user_id").references(() => users.id),
  changedAt: timestamp("changed_at").notNull().defaultNow(),
}, (t) => [index("product_meter_history_product_idx").on(t.productId, t.changedAt)]);

/**
 * Packaging with its own barcode: a box of 24 towels, a bale of 30 comforters, a 100 m roll.
 * Scanning the pack's code counts the whole pack (qty units of the product) in one go.
 */
export const productPacks = pgTable("product_packs", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  name: text("name").notNull(), // Caja, Bulto, Rollo, Paquete
  qty: qty("qty").notNull(),    // product units per pack
  barcode: text("barcode").notNull().unique(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("product_packs_product_idx").on(t.productId), check("pack_qty_positive", sql`${t.qty} > 0`)]);
export type ProductPack = typeof productPacks.$inferSelect;

// Append-only ledger. Current stock = SUM(qty_change). Never update or delete rows;
// fix mistakes with a new "adjustment" movement.
/**
 * Each unification of products, so it can be undone exactly: what the product that stays was before, and every row
 * that moved to it (product_merge_moves) with the product it came from.
 */
export const productMerges = pgTable("product_merges", {
  id: serial("id").primaryKey(),
  targetId: integer("target_id").notNull().references((): AnyPgColumn => products.id),
  createdTarget: boolean("created_target").notNull().default(false), // the unified product was made by this unification
  sourceIds: integer("source_ids").array().notNull(),
  before: jsonb("before").notNull(), // the target's name, cost and reorder point before
  userId: integer("user_id").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  undoneAt: timestamp("undone_at"),
  undoneBy: integer("undone_by").references(() => users.id),
});

export const productMergeMoves = pgTable("product_merge_moves", {
  id: serial("id").primaryKey(),
  mergeId: integer("merge_id").notNull().references(() => productMerges.id),
  tbl: text("tbl").notNull(),         // table, or a special action: po_sum, deleted
  rowId: integer("row_id").notNull(), // the row (price lists: the list id)
  fromProductId: integer("from_product_id").notNull(),
  data: jsonb("data"),                // what is needed to put it back (a summed or deleted row)
}, (t) => [index("product_merge_moves_merge_idx").on(t.mergeId)]);

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: serial("id").primaryKey(),
    productId: integer("product_id").notNull().references(() => products.id),
    locationId: integer("location_id").notNull().references(() => locations.id),
    type: movementType("type").notNull(),
    qtyChange: qty("qty_change").notNull(), // signed
    unitCostCents: integer("unit_cost_cents"),   // cost at the time (for margin and valuation)
    unitPriceCents: integer("unit_price_cents"), // sale price at the time (sales only)
    reference: text("reference"), // invoice / PO / order number
    note: text("note"),
    transferGroup: text("transfer_group"), // links the two rows of a transfer
    userId: integer("user_id").references(() => users.id), // who recorded it
    createdAt: timestamp("created_at").notNull().defaultNow(),
    reason: text("reason"), // adjustments: dano, perdida, conteo, muestra, uso_interno, sobrante, registro · reversals: anulacion
    // manual (forms and scanner) · order (dispatches and their voids) · import (container receipt) · count (approved counts) · reversal
    source: text("source").notNull().default("manual"),
    reversesId: integer("reverses_id").references((): AnyPgColumn => stockMovements.id), // the movement this one undoes
    meters: numeric("meters", { precision: 14, scale: 3, mode: "number" }), // entries of fabric with average meters: total meters that came in
  },
  (t) => [
    index("movements_product_location_idx").on(t.productId, t.locationId),
    index("movements_created_idx").on(t.createdAt),
    uniqueIndex("movements_reverses_unique").on(t.reversesId),
    check("qty_nonzero", sql`${t.qtyChange} <> 0`),
  ],
);

/* ───────────── Sales: customers, orders, dispatch, receivables, payments ───────────── */

// Amounts that can exceed 21 million pesos are stored as bigint cents.
const cents = (name: string) => bigint(name, { mode: "number" });

export const customers = pgTable("customers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),            // razón social
  nit: text("nit"), // NIT o RUT; can repeat (branches of one company) after the user confirms
  contact: text("contact"),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  city: text("city"),
  creditDays: integer("credit_days").notNull().default(30), // 0 = contado
  creditLimitCents: cents("credit_limit_cents"),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  /** Price list for this customer (null = list prices). */
  priceListId: integer("price_list_id").references((): AnyPgColumn => priceLists.id),
  /** Salesperson in charge of this customer. */
  sellerId: integer("seller_id").references(() => users.id),
  /** Online store link: bump to revoke every link sent before. Null = no link made yet. */
  portalVersion: integer("portal_version"),
  portalLastSeenAt: timestamp("portal_last_seen_at"),
}, (t) => [index("customers_nit").on(t.nit)]);

/** Price lists ("Distribuidor", "Mayorista"…): a % over list prices plus fixed prices for some products. */
export const priceLists = pgTable("price_lists", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  /** -12 = 12% below the list price; 5 = 5% above. */
  adjustPct: numeric("adjust_pct", { precision: 6, scale: 2, mode: "number" }).notNull().default(0),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const priceListItems = pgTable("price_list_items", {
  listId: integer("list_id").notNull().references(() => priceLists.id, { onDelete: "cascade" }),
  productId: integer("product_id").notNull().references(() => products.id),
  priceCents: integer("price_cents").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("price_list_items_pk").on(t.listId, t.productId), check("price_list_item_positive", sql`${t.priceCents} >= 0`)]);

/** An order a customer sent from the online store: the team reviews it and turns it into a real order. */
export const portalRequests = pgTable("portal_requests", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  /** [{ productId, qty, unitPriceCents }] as the customer saw it. */
  lines: jsonb("lines").notNull(),
  totalCents: cents("total_cents").notNull().default(0),
  customerRef: text("customer_ref"),
  note: text("note"),
  status: text("status").notNull().default("nueva"), // nueva | aprobada | rechazada
  orderId: integer("order_id").references(() => orders.id),
  decidedBy: integer("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at"),
  reason: text("reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("portal_requests_status").on(t.status, t.createdAt), index("portal_requests_customer").on(t.customerId)]);

// confirmed: stock is reserved. dispatched: goods left, a receivable exists. cancelled: nothing pending.
export const orderStatus = pgEnum("order_status", ["confirmed", "dispatched", "cancelled"]);
export const docType = pgEnum("doc_type", ["remision", "factura"]);
export const remisionSeq = pgSequence("remision_number_seq", { startWith: 1 });
/** Internal barcodes (EAN-13 "29" + 10 digits + check digit) for products without a factory barcode. */
export const internalBarcodeSeq = pgSequence("internal_barcode_seq", { startWith: 1 });

export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  status: orderStatus("status").notNull().default("confirmed"),
  customerRef: text("customer_ref"), // the customer's purchase order number
  notes: text("notes"),
  totalCents: cents("total_cents").notNull().default(0),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  remisionNumber: integer("remision_number").unique(),
  docType: docType("doc_type").notNull().default("remision"),
  invoiceNumber: text("invoice_number"), // electronic invoice number from the billing provider
  dispatchedAt: timestamp("dispatched_at"),
  dispatchedBy: integer("dispatched_by").references(() => users.id),
  vehicle: text("vehicle"),
  driver: text("driver"),
  freightCents: cents("freight_cents"), // what the rented truck cost (our expense)
  dueDate: date("due_date", { mode: "string" }),
  cancelledAt: timestamp("cancelled_at"),
  cancelledBy: integer("cancelled_by").references(() => users.id),
  cancelReason: text("cancel_reason"),
  parentOrderId: integer("parent_order_id").references((): AnyPgColumn => orders.id), // backorder: what was left of this order
  verifiedAt: timestamp("verified_at"), // every product was checked with the scanner before dispatch
  verifiedBy: integer("verified_by").references(() => users.id),
  /** Salesperson credited with this sale (commissions): the customer's salesperson, or the salesperson who took it. */
  sellerId: integer("seller_id").references(() => users.id),
  quoteId: integer("quote_id").references((): AnyPgColumn => quotes.id),
}, (t) => [index("orders_customer_idx").on(t.customerId), index("orders_status_idx").on(t.status), index("orders_seller_idx").on(t.sellerId)]);

/** A quote (cotización): prices offered to a customer, valid until a date; it can become an order. */
export const quotes = pgTable("quotes", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  sellerId: integer("seller_id").references(() => users.id),
  createdBy: integer("created_by").references(() => users.id),
  /** abierta (sent, waiting) | aceptada (the customer accepted online) | ganada (became an order) | perdida */
  status: text("status").notNull().default("abierta"),
  validUntil: date("valid_until", { mode: "string" }).notNull(),
  notes: text("notes"),
  totalCents: cents("total_cents").notNull().default(0),
  orderId: integer("order_id").references((): AnyPgColumn => orders.id),
  viewedAt: timestamp("viewed_at"),
  acceptedAt: timestamp("accepted_at"),
  decidedAt: timestamp("decided_at"),
  decidedBy: integer("decided_by").references(() => users.id),
  lostReason: text("lost_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("quotes_status").on(t.status, t.createdAt), index("quotes_customer").on(t.customerId), index("quotes_seller").on(t.sellerId)]);

export const quoteLines = pgTable("quote_lines", {
  id: serial("id").primaryKey(),
  quoteId: integer("quote_id").notNull().references(() => quotes.id, { onDelete: "cascade" }),
  productId: integer("product_id").notNull().references(() => products.id),
  qty: qty("qty").notNull(),
  unitPriceCents: integer("unit_price_cents").notNull(),
  /** The product's list price when quoted, to show the discount. */
  listPriceCents: integer("list_price_cents").notNull().default(0),
}, (t) => [index("quote_lines_quote").on(t.quoteId), check("quote_line_qty_positive", sql`${t.qty} > 0`)]);

/** Salesperson follow-up with a customer: a call, a visit, a note, and optionally the next thing to do and when. */
export const customerActivities = pgTable("customer_activities", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  userId: integer("user_id").references(() => users.id),
  kind: text("kind").notNull().default("nota"), // llamada | visita | whatsapp | correo | nota
  note: text("note").notNull(),
  /** Next step ("llamar para cerrar cotización") and the day it is due. */
  nextStep: text("next_step"),
  dueOn: date("due_on", { mode: "string" }),
  doneAt: timestamp("done_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("activities_customer").on(t.customerId, t.createdAt), index("activities_due").on(t.userId, t.dueOn)]);

export const orderLines = pgTable("order_lines", {
  id: serial("id").primaryKey(),
  orderId: integer("order_id").notNull().references(() => orders.id),
  productId: integer("product_id").notNull().references(() => products.id),
  qty: qty("qty").notNull(),
  unitPriceCents: integer("unit_price_cents").notNull(),
}, (t) => [index("order_lines_order_idx").on(t.orderId), check("order_line_qty_positive", sql`${t.qty} > 0`)]);

export const moneyAccounts = pgTable("money_accounts", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(), // "Bancolombia ahorros 1234", "Caja"
  kind: text("kind").notNull().default("banco"), // banco | caja
  active: boolean("active").notNull().default(true),
});

export const paymentMethod = pgEnum("payment_method", ["transferencia", "efectivo", "consignacion", "cheque", "otro"]);

export const payments = pgTable("payments", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  accountId: integer("account_id").references(() => moneyAccounts.id),
  amountCents: cents("amount_cents").notNull(),
  method: paymentMethod("method").notNull().default("transferencia"),
  receivedOn: date("received_on", { mode: "string" }).notNull(),
  reference: text("reference"),
  note: text("note"),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  voidedAt: timestamp("voided_at"),
  voidedBy: integer("voided_by").references(() => users.id),
  proofId: integer("proof_id").references((): AnyPgColumn => paymentProofs.id), // the transfer receipt (photo or PDF)
}, (t) => [index("payments_customer_idx").on(t.customerId), check("payment_positive", sql`${t.amountCents} > 0`)]);

// Which order each payment pays. A payment's unallocated remainder is the customer's credit.
export const paymentAllocations = pgTable("payment_allocations", {
  id: serial("id").primaryKey(),
  paymentId: integer("payment_id").notNull().references(() => payments.id),
  orderId: integer("order_id").notNull().references(() => orders.id),
  amountCents: cents("amount_cents").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("alloc_payment_idx").on(t.paymentId), index("alloc_order_idx").on(t.orderId), check("alloc_positive", sql`${t.amountCents} > 0`)]);

/* ───────────── Imports (step 3) ───────────── */

// transit: on the water · port: arrived in Buenaventura (15-day document clock runs) · received: in the warehouse
export const shipmentStatus = pgEnum("shipment_status", ["transit", "port", "received", "cancelled"]);

export const shipments = pgTable("shipments", {
  id: serial("id").primaryKey(),
  container: text("container").notNull(), // e.g. MSKU 220781-4, or "POR ASIGNAR n" until known; can repeat (reused by shipping lines)
  supplierId: integer("supplier_id").references(() => suppliers.id),
  origin: text("origin"), // China, India
  port: text("port").notNull().default("Buenaventura"),
  blNumber: text("bl_number"),
  eta: date("eta", { mode: "string" }),
  arrivedOn: date("arrived_on", { mode: "string" }), // starts the document deadline
  docDays: integer("doc_days").notNull().default(15),
  status: shipmentStatus("status").notNull().default("transit"),
  locationId: integer("location_id").notNull().references(() => locations.id), // destination warehouse
  notes: text("notes"),
  incoterm: text("incoterm").notNull().default("FOB"),
  orderedOn: date("ordered_on", { mode: "string" }),   // purchase order / proforma
  etd: date("etd", { mode: "string" }),                // sailing date
  releasedOn: date("released_on", { mode: "string" }), // customs release (levante)
  nationalized: boolean("nationalized").notNull().default(false), // customs cleared (nacionalizado), with or without a levante date
  fxRate: numeric("fx_rate", { precision: 10, scale: 2, mode: "number" }), // estimated TRM (COP per USD) for what is not paid yet
  fxAuto: boolean("fx_auto").notNull().default(false), // fxRate follows the official TRM every day
  costClosedAt: timestamp("cost_closed_at"),           // last time the final cost was applied to inventory
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  receivedAt: timestamp("received_at"),
  receivedBy: integer("received_by").references(() => users.id),
}, (t) => [index("shipments_status_idx").on(t.status), index("shipments_container_idx").on(t.container)]);

export const shipmentDocs = pgTable("shipment_docs", {
  id: serial("id").primaryKey(),
  shipmentId: integer("shipment_id").notNull().references(() => shipments.id),
  kind: text("kind").notNull(), // bl | packing | invoice | other
  label: text("label").notNull(),
  required: boolean("required").notNull().default(true),
  receivedOn: date("received_on", { mode: "string" }),
  number: text("number"),
  note: text("note"),
}, (t) => [index("shipment_docs_shipment_idx").on(t.shipmentId)]);

/**
 * Files of a container: the scanned or PDF documents (BL, factura, lista de empaque, declaración de importación…).
 * Uploaded in the app or forwarded to Sofía by WhatsApp; Sofía sends them back when asked.
 */
export const shipmentFiles = pgTable("shipment_files", {
  id: serial("id").primaryKey(),
  shipmentId: integer("shipment_id").notNull().references(() => shipments.id),
  docId: integer("doc_id").references(() => shipmentDocs.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  data: bytea("data").notNull(),
  source: text("source").notNull().default("app"), // app | whatsapp
  waMediaId: text("wa_media_id"), // WhatsApp media id when Sofía saved it (so the same file is not offered twice)
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("shipment_files_shipment_idx").on(t.shipmentId), index("shipment_files_doc_idx").on(t.docId)]);

export const shipmentLines = pgTable("shipment_lines", {
  id: serial("id").primaryKey(),
  shipmentId: integer("shipment_id").notNull().references(() => shipments.id),
  productId: integer("product_id").notNull().references(() => products.id),
  qtyExpected: qty("qty_expected").notNull(),
  qtyReceived: qty("qty_received"),
  unitCostCents: integer("unit_cost_cents").notNull().default(0), // supplier cost per unit in COP, before freight and duties
  unitPriceUsd: numeric("unit_price_usd", { precision: 12, scale: 4, mode: "number" }), // supplier price per unit (FOB) in USD
  landedCents: integer("landed_cents"), // landed unit cost applied to inventory (at receipt, then at each cost close)
  metersReceived: numeric("meters_received", { precision: 14, scale: 3, mode: "number" }), // fabric with average meters: total meters received
}, (t) => [index("shipment_lines_shipment_idx").on(t.shipmentId), check("shipment_line_qty_positive", sql`${t.qtyExpected} > 0`)]);

/* ───────────── Import costs and supplier payables ───────────── */

// What a container costs: the supplier invoice (often split into deposit and balance), freight, insurance, duties,
// VAT, customs agency, port and trucking. Each is an amount owed to someone, in USD or COP, with a due date.
export const importCosts = pgTable("import_costs", {
  id: serial("id").primaryKey(),
  shipmentId: integer("shipment_id").notNull().references(() => shipments.id),
  supplierId: integer("supplier_id").references(() => suppliers.id), // who is paid
  concept: text("concept").notNull(), // see COST_CONCEPTS in src/lib/import-costing.ts
  description: text("description"),
  currency: text("currency").notNull().default("COP"), // USD | COP
  amountCents: cents("amount_cents").notNull(),        // in the currency's cents
  fxRate: numeric("fx_rate", { precision: 10, scale: 2, mode: "number" }), // estimated TRM for this item (else the container's)
  dueOn: date("due_on", { mode: "string" }),
  inCost: boolean("in_cost").notNull().default(true), // part of the product cost (import VAT is recoverable: no)
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  voidedAt: timestamp("voided_at"),
  voidedBy: integer("voided_by").references(() => users.id),
}, (t) => [index("import_costs_shipment_idx").on(t.shipmentId), index("import_costs_supplier_idx").on(t.supplierId),
  check("import_cost_positive", sql`${t.amountCents} > 0`), check("import_cost_currency", sql`${t.currency} in ('USD','COP')`)]);

// Abonos: each payment of an import cost, at the TRM actually paid.
export const importPayments = pgTable("import_payments", {
  id: serial("id").primaryKey(),
  costId: integer("cost_id").notNull().references(() => importCosts.id),
  paidOn: date("paid_on", { mode: "string" }).notNull(),
  amountCents: cents("amount_cents").notNull(), // in the cost's currency
  fxRate: numeric("fx_rate", { precision: 10, scale: 2, mode: "number" }), // TRM paid (USD only)
  copCents: cents("cop_cents").notNull(),       // what it cost in pesos
  accountId: integer("account_id").references(() => moneyAccounts.id),
  reference: text("reference"),
  note: text("note"),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  voidedAt: timestamp("voided_at"),
  voidedBy: integer("voided_by").references(() => users.id),
  supplierPaymentId: integer("supplier_payment_id").references((): AnyPgColumn => supplierPayments.id), // the transfer it came from, when one transfer paid several items
}, (t) => [index("import_payments_cost_idx").on(t.costId), index("import_payments_sp_idx").on(t.supplierPaymentId), check("import_payment_positive", sql`${t.amountCents} > 0`)]);

// The proof of a payment (bank transfer screenshot, consignment slip, SWIFT PDF), for customer and supplier payments.
export const paymentProofs = pgTable("payment_proofs", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  data: bytea("data").notNull(),
  source: text("source").notNull().default("app"), // app | whatsapp
  waMediaId: text("wa_media_id"), // so Sofía does not offer the same file again
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("payment_proofs_media_idx").on(t.waMediaId)]);

// One transfer to a supplier. It pays its open items (import_payments point here); what is left over is an
// advance (anticipo) that pays the supplier's next items in the same currency as they are registered.
export const supplierPayments = pgTable("supplier_payments", {
  id: serial("id").primaryKey(),
  supplierId: integer("supplier_id").notNull().references(() => suppliers.id),
  currency: text("currency").notNull(), // USD | COP
  amountCents: cents("amount_cents").notNull(),
  fxRate: numeric("fx_rate", { precision: 10, scale: 2, mode: "number" }), // TRM paid (USD only)
  paidOn: date("paid_on", { mode: "string" }).notNull(),
  accountId: integer("account_id").references(() => moneyAccounts.id),
  reference: text("reference"),
  note: text("note"),
  proofId: integer("proof_id").references(() => paymentProofs.id),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  voidedAt: timestamp("voided_at"),
  voidedBy: integer("voided_by").references(() => users.id),
}, (t) => [index("supplier_payments_supplier_idx").on(t.supplierId), check("supplier_payment_positive", sql`${t.amountCents} > 0`),
  check("supplier_payment_currency", sql`${t.currency} in ('USD','COP')`)]);

/* ───────────── Bank reconciliation (step 3) ───────────── */

export const bankLineStatus = pgEnum("bank_line_status", ["pending", "matched", "ignored"]);

// Credits imported from a bank statement, to be matched with recorded payments.
export const bankLines = pgTable("bank_lines", {
  id: serial("id").primaryKey(),
  accountId: integer("account_id").notNull().references(() => moneyAccounts.id),
  postedOn: date("posted_on", { mode: "string" }).notNull(),
  description: text("description").notNull().default(""),
  reference: text("reference").notNull().default(""),
  amountCents: cents("amount_cents").notNull(),
  status: bankLineStatus("status").notNull().default("pending"),
  paymentId: integer("payment_id").references(() => payments.id),
  importedBy: integer("imported_by").references(() => users.id),
  importedAt: timestamp("imported_at").notNull().defaultNow(),
}, (t) => [
  index("bank_lines_account_idx").on(t.accountId, t.status),
  uniqueIndex("bank_lines_dedupe").on(t.accountId, t.postedOn, t.amountCents, t.description, t.reference),
  uniqueIndex("bank_lines_payment").on(t.paymentId),
  check("bank_line_positive", sql`${t.amountCents} > 0`),
]);

/* ───────────── Physical counts with approval ───────────── */

// open: counting · submitted: waiting for an administrator · approved: adjustments made · cancelled: discarded
export const countStatus = pgEnum("count_status", ["open", "submitted", "approved", "cancelled"]);

export const counts = pgTable("counts", {
  id: serial("id").primaryKey(),
  locationId: integer("location_id").notNull().references(() => locations.id),
  status: countStatus("status").notNull().default("open"),
  note: text("note"),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  submittedBy: integer("submitted_by").references(() => users.id),
  submittedAt: timestamp("submitted_at"),
  reviewedBy: integer("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"), // why it was sent back or discarded
  adjusted: integer("adjusted"), // products adjusted on approval
  category: text("category"), // cycle count of one category; null = the whole warehouse
  accuracy: numeric("accuracy", { precision: 5, scale: 2, mode: "number" }), // % of counted products with no difference (set on approval)
}, (t) => [index("counts_status_idx").on(t.status)]);

// One row per product counted. countedAt is when the quantity was written: stock that moved after that
// moment (sales, receipts) is kept when the count is approved.
export const countLines = pgTable("count_lines", {
  id: serial("id").primaryKey(),
  countId: integer("count_id").notNull().references(() => counts.id),
  productId: integer("product_id").notNull().references(() => products.id),
  counted: qty("counted").notNull(),
  countedAt: timestamp("counted_at").notNull().defaultNow(),
  countedBy: integer("counted_by").references(() => users.id),
  applied: qty("applied"), // the adjustment made on approval (signed), null when nothing changed
}, (t) => [uniqueIndex("count_lines_unique").on(t.countId, t.productId), check("count_line_nonneg", sql`${t.counted} >= 0`)]);

/** Payment reminders sent to customers by WhatsApp (to show "reminded 3 days ago"). */
export const reminders = pgTable("reminders", {
  id: serial("id").primaryKey(),
  customerId: integer("customer_id").notNull().references(() => customers.id),
  userId: integer("user_id").references(() => users.id),
  amountCents: cents("amount_cents").notNull(),
  sentAt: timestamp("sent_at").notNull().defaultNow(),
}, (t) => [index("reminders_customer_idx").on(t.customerId, t.sentAt)]);

export type Count = typeof counts.$inferSelect;
export type Shipment = typeof shipments.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type MoneyAccount = typeof moneyAccounts.$inferSelect;

export type User = typeof users.$inferSelect;
/** Official TRM (Superintendencia Financiera, via datos.gov.co), one row per day it applies to. */
export const fxRates = pgTable("fx_rates", {
  day: date("day", { mode: "string" }).primaryKey(),
  rate: numeric("rate", { precision: 10, scale: 2, mode: "number" }).notNull(),
  fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
}, (t) => [check("fx_rates_rate_ok", sql`${t.rate} > 0`)]);

/** One-time data loads already applied (see scripts/data-tasks.ts). */
export const dataTasks = pgTable("data_tasks", {
  name: text("name").primaryKey(),
  result: text("result"),
  ranAt: timestamp("ran_at").notNull().defaultNow(),
});

/** Business rules an administrator can change (key → value as text). */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** Every change to a setting: who changed what, from what to what. */
export const settingChanges = pgTable("setting_changes", {
  id: serial("id").primaryKey(),
  key: text("key").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  userId: integer("user_id").references(() => users.id),
  at: timestamp("at").notNull().defaultNow(),
}, (t) => [index("setting_changes_at").on(t.at)]);

// An adjustment from the warehouse worth more than the approval limit waits here until an administrator decides.
export const adjustmentStatus = pgEnum("adjustment_status", ["pending", "approved", "rejected"]);
export const adjustmentRequests = pgTable("adjustment_requests", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  qty: qty("qty").notNull(), // signed
  reason: text("reason").notNull(),
  reference: text("reference"),
  note: text("note"),
  valueCents: cents("value_cents").notNull(), // at cost when requested
  status: adjustmentStatus("status").notNull().default("pending"),
  requestedBy: integer("requested_by").references(() => users.id),
  requestedAt: timestamp("requested_at").notNull().defaultNow(),
  reviewedBy: integer("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at"),
  reviewNote: text("review_note"),
  movementId: integer("movement_id").references(() => stockMovements.id),
}, (t) => [index("adjustment_requests_status_idx").on(t.status), check("adjustment_request_qty_nonzero", sql`${t.qty} <> 0`)]);

/* ───────────── National purchase orders ───────────── */

// open: nothing received yet · partial: some received · closed: done (all received, or closed with a shortfall) · cancelled
export const poStatus = pgEnum("po_status", ["open", "partial", "closed", "cancelled"]);
export const purchaseOrders = pgTable("purchase_orders", {
  id: serial("id").primaryKey(),
  supplierId: integer("supplier_id").notNull().references(() => suppliers.id),
  locationId: integer("location_id").notNull().references(() => locations.id), // where it is delivered
  status: poStatus("status").notNull().default("open"),
  expectedOn: date("expected_on", { mode: "string" }),
  supplierRef: text("supplier_ref"), // their quote / invoice number
  notes: text("notes"),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  firstReceivedAt: timestamp("first_received_at"),
  closedAt: timestamp("closed_at"),
  closeNote: text("close_note"),
}, (t) => [index("purchase_orders_status_idx").on(t.status)]);

export const purchaseOrderLines = pgTable("purchase_order_lines", {
  id: serial("id").primaryKey(),
  poId: integer("po_id").notNull().references(() => purchaseOrders.id),
  productId: integer("product_id").notNull().references(() => products.id),
  qtyOrdered: qty("qty_ordered").notNull(),
  qtyReceived: qty("qty_received").notNull().default(0),
  unitCostCents: integer("unit_cost_cents"), // agreed cost per unit (null = the product's current cost)
}, (t) => [
  index("po_lines_po_idx").on(t.poId), uniqueIndex("po_lines_unique").on(t.poId, t.productId),
  check("po_line_qty_positive", sql`${t.qtyOrdered} > 0`), check("po_line_received_ok", sql`${t.qtyReceived} >= 0`),
]);
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;

/* ───────────── Customer returns under inspection ───────────── */

// pending: received, being checked, not in stock yet · done: split into good (back to stock) and damaged
export const returnStatus = pgEnum("return_status", ["pending", "done"]);
export const customerReturns = pgTable("customer_returns", {
  id: serial("id").primaryKey(),
  productId: integer("product_id").notNull().references(() => products.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  qty: qty("qty").notNull(),
  customerId: integer("customer_id").references(() => customers.id),
  orderId: integer("order_id").references(() => orders.id),
  reference: text("reference"),
  note: text("note"),
  status: returnStatus("status").notNull().default("pending"),
  goodQty: qty("good_qty"),
  damagedQty: qty("damaged_qty"),
  decisionNote: text("decision_note"),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedBy: integer("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at"),
}, (t) => [index("customer_returns_status_idx").on(t.status), check("customer_return_qty_positive", sql`${t.qty} > 0`)]);

/** End-of-day close: who checked the day and a snapshot of what happened. */
export const dailyCloses = pgTable("daily_closes", {
  id: serial("id").primaryKey(),
  day: date("day", { mode: "string" }).notNull(),
  locationId: integer("location_id").references(() => locations.id), // null = all warehouses
  summary: text("summary").notNull(), // JSON snapshot
  note: text("note"),
  closedBy: integer("closed_by").references(() => users.id),
  closedAt: timestamp("closed_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("daily_closes_unique").on(t.day, t.locationId)]);

/**
 * Sofía (WhatsApp assistant): everything she receives, thinks with (tool calls), proposes and answers.
 * conv = the WhatsApp number, or "sim:<userId>" for the simulator. One run = one incoming message handled.
 */
export const assistantEvents = pgTable("assistant_events", {
  id: serial("id").primaryKey(),
  runId: text("run_id").notNull(),
  conv: text("conv").notNull(),
  userId: integer("user_id").references(() => users.id),
  channel: text("channel").notNull().default("whatsapp"), // whatsapp | simulador
  type: text("type").notNull(), // in, out, tool, proposal, confirmed, cancelled, error, rejected, done
  text: text("text"),
  data: jsonb("data"),
  waId: text("wa_id"), // WhatsApp message id: the same message is never handled twice
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
  /** An administrator's grade of a reply: 1 = good, -1 = bad. */
  rating: integer("rating"),
  ratingNote: text("rating_note"),
  ratedBy: integer("rated_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("assistant_events_created").on(t.createdAt), uniqueIndex("assistant_events_wa_id").on(t.waId), index("assistant_events_conv").on(t.conv, t.id), index("assistant_events_run").on(t.runId)]);

/** A change Sofía prepared and is waiting for the person to confirm ("¿Confirmo?"). Nothing is saved before. */
export const assistantPending = pgTable("assistant_pending", {
  id: serial("id").primaryKey(),
  conv: text("conv").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
  runId: text("run_id").notNull(),
  kind: text("kind").notNull(), // entrada | ajuste | traslado | deshacer
  payload: jsonb("payload").notNull(),
  summary: text("summary").notNull(),
  status: text("status").notNull().default("pending"), // pending | done | cancelled | expired | failed
  result: text("result"),
  dryRun: boolean("dry_run").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedAt: timestamp("decided_at"),
}, (t) => [index("assistant_pending_conv").on(t.conv, t.status)]);

/** Per conversation: an administrator can take it over (Sofía stays quiet and the person is answered by hand). */
export const assistantConvs = pgTable("assistant_convs", {
  conv: text("conv").primaryKey(),
  human: boolean("human").notNull().default(false),
  takenBy: integer("taken_by").references(() => users.id),
  takenAt: timestamp("taken_at"),
  note: text("note"),
});

/**
 * Messages Sofía sends on her own: the morning summary and urgent alerts. One row per person and message.
 * Outside WhatsApp's 24-hour window she can only send an approved template; the full text waits here
 * (status "queued") until the person answers, and then goes out.
 */
/**
 * What someone asked Sofía to tell them later: a reminder at a time, when a container reaches port, or when a
 * product's stock drops below a number. Checked every hour; each one fires once.
 */
export const sofiaWatches = pgTable("sofia_watches", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(), // recordatorio | contenedor | stock
  text: text("text").notNull(), // what to say (reminder) or what it watches, in words
  dueAt: timestamp("due_at"), // recordatorio
  shipmentId: integer("shipment_id").references(() => shipments.id), // contenedor
  productId: integer("product_id").references(() => products.id), // stock
  locationId: integer("location_id").references(() => locations.id), // stock: one warehouse, or all when null
  below: qty("below"), // stock: fire when it goes under this
  status: text("status").notNull().default("active"), // active | done | cancelled
  createdAt: timestamp("created_at").notNull().defaultNow(),
  firedAt: timestamp("fired_at"),
}, (t) => [index("sofia_watches_active").on(t.status, t.kind), index("sofia_watches_user").on(t.userId)]);

/**
 * Security cameras. The video stays on the office computer (Frigate); its agent reports each camera, the people and
 * vehicles it detects (with a small photo when it matters) and answers requests for a photo. Only admins see them.
 */
export const cameras = pgTable("cameras", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(), // the camera's name on the office computer
  name: text("name").notNull(), // how the team calls it
  zone: text("zone").notNull().default("otra"), // muelle | bodega | entrada | oficina | parqueadero | otra
  alerts: boolean("alerts").notNull().default(true), // night alerts with photo
  dayPhotos: boolean("day_photos").notNull().default(false), // keep photos of daytime detections too
  active: boolean("active").notNull().default(true),
  lastSeenAt: timestamp("last_seen_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const cameraEvents = pgTable("camera_events", {
  id: serial("id").primaryKey(),
  cameraId: integer("camera_id").notNull().references(() => cameras.id, { onDelete: "cascade" }),
  frigateId: text("frigate_id").notNull().unique(),
  label: text("label").notNull(), // person | car | truck | motorcycle | bicycle | dog | …
  score: integer("score"), // 0–100
  startedAt: timestamp("started_at").notNull(),
  endedAt: timestamp("ended_at"),
  afterHours: boolean("after_hours").notNull().default(false),
  snapshot: bytea("snapshot"), // a small JPEG, only for night events or cameras that keep daytime photos
  hasClip: boolean("has_clip").notNull().default(false), // the video is on the office computer
  alertedAt: timestamp("alerted_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("camera_events_started").on(t.startedAt), index("camera_events_camera").on(t.cameraId, t.startedAt)]);

/** "Send me a photo of the dock": waits until the office computer takes it. Also used as evidence for dispatches. */
export const cameraRequests = pgTable("camera_requests", {
  id: serial("id").primaryKey(),
  cameraId: integer("camera_id").notNull().references(() => cameras.id, { onDelete: "cascade" }),
  reason: text("reason").notNull(), // app | sofia | despacho
  userId: integer("user_id").references(() => users.id),
  orderId: integer("order_id").references(() => orders.id),
  status: text("status").notNull().default("pending"), // pending | taken | done | failed | expired
  error: text("error"),
  snapshot: bytea("snapshot"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  takenAt: timestamp("taken_at"),
  doneAt: timestamp("done_at"),
}, (t) => [index("camera_requests_status").on(t.status, t.createdAt), index("camera_requests_order").on(t.orderId)]);

/** The office computer: one row, updated by every heartbeat. */
export const cameraHub = pgTable("camera_hub", {
  id: integer("id").primaryKey(),
  lastSeenAt: timestamp("last_seen_at"),
  version: text("version"),
  info: jsonb("info").$type<{ frigate?: boolean; diskFreeGb?: number | null; diskTotalGb?: number | null; note?: string | null }>(),
});

// Sofía's autopilot: each morning she looks at the business and PREPARES concrete actions (purchase orders, collection
// messages, follow-ups for sellers, nudges to the warehouse). The person answers "1 y 3", "todas" or "ninguna".
export const sofiaActions = pgTable("sofia_actions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  batch: text("batch").notNull(),           // one list (a morning, or "¿qué hay para hacer?")
  n: integer("n").notNull(),                // its number in the list
  kind: text("kind").notNull(),             // orden_compra | cobros | seguimiento_cotizacion | reactivar_clientes | despacho_atrasado | pagar_proveedor
  key: text("key").notNull(),               // what it is about, so the same thing is not proposed every day
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  payload: jsonb("payload").notNull(),
  auto: boolean("auto").notNull().default(false), // low-risk: done by itself when the setting allows
  status: text("status").notNull().default("open"), // open | done | failed | skipped | expired
  result: text("result"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  decidedAt: timestamp("decided_at"),
}, (t) => [index("sofia_actions_user_idx").on(t.userId, t.status), index("sofia_actions_key_idx").on(t.key, t.createdAt)]);

export const assistantNotices = pgTable("assistant_notices", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  kind: text("kind").notNull(), // resumen | alerta | manual | aviso (asked for: reminders and watches)
  keys: jsonb("keys").$type<string[]>().notNull().default([]), // which alerts it carried (no repeats for a week)
  body: text("body").notNull(),
  status: text("status").notNull(), // sent | queued | delivered | failed
  via: text("via"), // texto | plantilla
  error: text("error"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  deliveredAt: timestamp("delivered_at"),
}, (t) => [index("assistant_notices_user").on(t.userId, t.createdAt)]);

/** "Lo que Sofía sabe": business rules written by an administrator, added to what Sofía reads before answering. */
export const assistantRules = pgTable("assistant_rules", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  topic: text("topic").notNull().default("otro"),
  audience: text("audience").notNull().default("todos"), // todos | admin | bodega | vendedor
  active: boolean("active").notNull().default(true),
  createdBy: integer("created_by").references(() => users.id),
  updatedBy: integer("updated_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * Bodega virtual: the floor plan of a warehouse at real scale (meters) — racks with their modules and levels,
 * and work zones — so products (by their bin) and the people working appear where they really are.
 */
export const warehouseLayouts = pgTable("warehouse_layouts", {
  locationId: integer("location_id").primaryKey().references(() => locations.id),
  widthM: numeric("width_m", { precision: 7, scale: 2, mode: "number" }).notNull().default(30),
  depthM: numeric("depth_m", { precision: 7, scale: 2, mode: "number" }).notNull().default(20),
  elements: jsonb("elements").notNull().default([]),
  updatedBy: integer("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Role = (typeof userRole.enumValues)[number];
export type Product = typeof products.$inferSelect;
export type Supplier = typeof suppliers.$inferSelect;
export type Location = typeof locations.$inferSelect;
export type StockMovement = typeof stockMovements.$inferSelect;

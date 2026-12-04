CREATE TABLE "import_costs" (
	"id" serial PRIMARY KEY NOT NULL,
	"shipment_id" integer NOT NULL,
	"supplier_id" integer,
	"concept" text NOT NULL,
	"description" text,
	"currency" text DEFAULT 'COP' NOT NULL,
	"amount_cents" bigint NOT NULL,
	"fx_rate" numeric(10, 2),
	"due_on" date,
	"in_cost" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"voided_at" timestamp,
	"voided_by" integer,
	CONSTRAINT "import_cost_positive" CHECK ("import_costs"."amount_cents" > 0),
	CONSTRAINT "import_cost_currency" CHECK ("import_costs"."currency" in ('USD','COP'))
);
--> statement-breakpoint
CREATE TABLE "import_payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"cost_id" integer NOT NULL,
	"paid_on" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"fx_rate" numeric(10, 2),
	"cop_cents" bigint NOT NULL,
	"account_id" integer,
	"reference" text,
	"note" text,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"voided_at" timestamp,
	"voided_by" integer,
	CONSTRAINT "import_payment_positive" CHECK ("import_payments"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD COLUMN "unit_price_usd" numeric(12, 4);--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD COLUMN "landed_cents" integer;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "incoterm" text DEFAULT 'FOB' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "ordered_on" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "etd" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "released_on" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "fx_rate" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "cost_closed_at" timestamp;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "kind" text DEFAULT 'fabricante' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "tax_id" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "currency" text DEFAULT 'USD' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "payment_terms" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "deposit_pct" integer;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "bank_info" text;--> statement-breakpoint
ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_costs" ADD CONSTRAINT "import_costs_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_payments" ADD CONSTRAINT "import_payments_cost_id_import_costs_id_fk" FOREIGN KEY ("cost_id") REFERENCES "public"."import_costs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_payments" ADD CONSTRAINT "import_payments_account_id_money_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."money_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_payments" ADD CONSTRAINT "import_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_payments" ADD CONSTRAINT "import_payments_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_costs_shipment_idx" ON "import_costs" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "import_costs_supplier_idx" ON "import_costs" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "import_payments_cost_idx" ON "import_payments" USING btree ("cost_id");--> statement-breakpoint
-- Freight and duties typed as one COP figure on older containers become cost items (already paid if received).
INSERT INTO "import_costs" ("shipment_id", "concept", "description", "currency", "amount_cents", "in_cost", "created_at")
SELECT "id", 'flete', 'Flete (dato anterior)', 'COP', "freight_cents", true, now() FROM "shipments" WHERE "freight_cents" > 0;--> statement-breakpoint
INSERT INTO "import_costs" ("shipment_id", "concept", "description", "currency", "amount_cents", "in_cost", "created_at")
SELECT "id", 'nacionalizacion', 'Nacionalización y transporte (dato anterior)', 'COP', "duties_cents", true, now() FROM "shipments" WHERE "duties_cents" > 0;--> statement-breakpoint
-- Received containers: remember the unit cost each line entered the inventory with.
UPDATE "shipment_lines" l SET "landed_cents" = m."unit_cost_cents"
FROM "shipments" s, "stock_movements" m
WHERE s."id" = l."shipment_id" AND s."status" = 'received' AND m."reference" = s."container" AND m."type" = 'purchase' AND m."product_id" = l."product_id";

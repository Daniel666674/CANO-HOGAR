CREATE TYPE "public"."bank_line_status" AS ENUM('pending', 'matched', 'ignored');--> statement-breakpoint
CREATE TYPE "public"."shipment_status" AS ENUM('transit', 'port', 'received', 'cancelled');--> statement-breakpoint
CREATE TABLE "bank_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_id" integer NOT NULL,
	"posted_on" date NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"amount_cents" bigint NOT NULL,
	"status" "bank_line_status" DEFAULT 'pending' NOT NULL,
	"payment_id" integer,
	"imported_by" integer,
	"imported_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "bank_line_positive" CHECK ("bank_lines"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "shipment_docs" (
	"id" serial PRIMARY KEY NOT NULL,
	"shipment_id" integer NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"received_on" date,
	"number" text,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "shipment_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"shipment_id" integer NOT NULL,
	"product_id" integer NOT NULL,
	"qty_expected" numeric(14, 3) NOT NULL,
	"qty_received" numeric(14, 3),
	"unit_cost_cents" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "shipment_line_qty_positive" CHECK ("shipment_lines"."qty_expected" > 0)
);
--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" serial PRIMARY KEY NOT NULL,
	"container" text NOT NULL,
	"supplier_id" integer,
	"origin" text,
	"port" text DEFAULT 'Buenaventura' NOT NULL,
	"bl_number" text,
	"eta" date,
	"arrived_on" date,
	"doc_days" integer DEFAULT 15 NOT NULL,
	"status" "shipment_status" DEFAULT 'transit' NOT NULL,
	"location_id" integer NOT NULL,
	"freight_cents" bigint,
	"duties_cents" bigint,
	"notes" text,
	"created_by" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"received_at" timestamp,
	"received_by" integer,
	CONSTRAINT "shipments_container_unique" UNIQUE("container")
);
--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_account_id_money_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."money_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_lines" ADD CONSTRAINT "bank_lines_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_docs" ADD CONSTRAINT "shipment_docs_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD CONSTRAINT "shipment_lines_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD CONSTRAINT "shipment_lines_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_lines_account_idx" ON "bank_lines" USING btree ("account_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_dedupe" ON "bank_lines" USING btree ("account_id","posted_on","amount_cents","description","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_payment" ON "bank_lines" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "shipment_docs_shipment_idx" ON "shipment_docs" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "shipment_lines_shipment_idx" ON "shipment_lines" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "shipments_status_idx" ON "shipments" USING btree ("status");
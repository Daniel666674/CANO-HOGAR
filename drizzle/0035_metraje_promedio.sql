CREATE TABLE "product_meter_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"product_id" integer NOT NULL,
	"old_meters" numeric(10, 3),
	"new_meters" numeric(10, 3) NOT NULL,
	"rolls" numeric(14, 3),
	"ref" text,
	"user_id" integer,
	"changed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "meters_avg" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_lines" ADD COLUMN "meters_received" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "meters" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "product_meter_history" ADD CONSTRAINT "product_meter_history_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_meter_history" ADD CONSTRAINT "product_meter_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_meter_history_product_idx" ON "product_meter_history" USING btree ("product_id","changed_at");
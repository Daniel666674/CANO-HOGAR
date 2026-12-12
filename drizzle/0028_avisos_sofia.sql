CREATE TABLE "sofia_watches" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"due_at" timestamp,
	"shipment_id" integer,
	"product_id" integer,
	"location_id" integer,
	"below" numeric(14, 3),
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"fired_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "sofia_watches" ADD CONSTRAINT "sofia_watches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sofia_watches" ADD CONSTRAINT "sofia_watches_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sofia_watches" ADD CONSTRAINT "sofia_watches_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sofia_watches" ADD CONSTRAINT "sofia_watches_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sofia_watches_active" ON "sofia_watches" USING btree ("status","kind");--> statement-breakpoint
CREATE INDEX "sofia_watches_user" ON "sofia_watches" USING btree ("user_id");
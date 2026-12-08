CREATE TABLE "warehouse_layouts" (
	"location_id" integer PRIMARY KEY NOT NULL,
	"width_m" numeric(7, 2) DEFAULT 30 NOT NULL,
	"depth_m" numeric(7, 2) DEFAULT 20 NOT NULL,
	"elements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "warehouse_layouts" ADD CONSTRAINT "warehouse_layouts_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouse_layouts" ADD CONSTRAINT "warehouse_layouts_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
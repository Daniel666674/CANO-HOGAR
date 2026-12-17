ALTER TABLE "products" ADD COLUMN "merged_into" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "merged_at" timestamp;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_merged_into_products_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;
CREATE TABLE "product_merge_moves" (
	"id" serial PRIMARY KEY NOT NULL,
	"merge_id" integer NOT NULL,
	"tbl" text NOT NULL,
	"row_id" integer NOT NULL,
	"from_product_id" integer NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "product_merges" (
	"id" serial PRIMARY KEY NOT NULL,
	"target_id" integer NOT NULL,
	"created_target" boolean DEFAULT false NOT NULL,
	"source_ids" integer[] NOT NULL,
	"before" jsonb NOT NULL,
	"user_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"undone_at" timestamp,
	"undone_by" integer
);
--> statement-breakpoint
ALTER TABLE "product_merge_moves" ADD CONSTRAINT "product_merge_moves_merge_id_product_merges_id_fk" FOREIGN KEY ("merge_id") REFERENCES "public"."product_merges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_merges" ADD CONSTRAINT "product_merges_target_id_products_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_merges" ADD CONSTRAINT "product_merges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_merges" ADD CONSTRAINT "product_merges_undone_by_users_id_fk" FOREIGN KEY ("undone_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_merge_moves_merge_idx" ON "product_merge_moves" USING btree ("merge_id");
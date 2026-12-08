CREATE TABLE "assistant_convs" (
	"conv" text PRIMARY KEY NOT NULL,
	"human" boolean DEFAULT false NOT NULL,
	"taken_by" integer,
	"taken_at" timestamp,
	"note" text
);
--> statement-breakpoint
ALTER TABLE "assistant_events" ADD COLUMN "rating" integer;--> statement-breakpoint
ALTER TABLE "assistant_events" ADD COLUMN "rating_note" text;--> statement-breakpoint
ALTER TABLE "assistant_events" ADD COLUMN "rated_by" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sofia_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "assistant_convs" ADD CONSTRAINT "assistant_convs_taken_by_users_id_fk" FOREIGN KEY ("taken_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_events" ADD CONSTRAINT "assistant_events_rated_by_users_id_fk" FOREIGN KEY ("rated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_events_created" ON "assistant_events" USING btree ("created_at");
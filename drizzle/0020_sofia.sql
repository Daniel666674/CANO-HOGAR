CREATE TABLE "assistant_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"conv" text NOT NULL,
	"user_id" integer,
	"channel" text DEFAULT 'whatsapp' NOT NULL,
	"type" text NOT NULL,
	"text" text,
	"data" jsonb,
	"wa_id" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_pending" (
	"id" serial PRIMARY KEY NOT NULL,
	"conv" text NOT NULL,
	"user_id" integer NOT NULL,
	"run_id" text NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"summary" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result" text,
	"dry_run" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "assistant_events" ADD CONSTRAINT "assistant_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_pending" ADD CONSTRAINT "assistant_pending_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assistant_events_wa_id" ON "assistant_events" USING btree ("wa_id");--> statement-breakpoint
CREATE INDEX "assistant_events_conv" ON "assistant_events" USING btree ("conv","id");--> statement-breakpoint
CREATE INDEX "assistant_events_run" ON "assistant_events" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "assistant_pending_conv" ON "assistant_pending" USING btree ("conv","status");--> statement-breakpoint
CREATE UNIQUE INDEX "users_phone_unique" ON "users" USING btree ("phone");
CREATE TABLE "sofia_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"batch" text NOT NULL,
	"n" integer NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"detail" text DEFAULT '' NOT NULL,
	"payload" jsonb NOT NULL,
	"auto" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"result" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"decided_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "sofia_autopilot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sofia_actions" ADD CONSTRAINT "sofia_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sofia_actions_user_idx" ON "sofia_actions" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "sofia_actions_key_idx" ON "sofia_actions" USING btree ("key","created_at");
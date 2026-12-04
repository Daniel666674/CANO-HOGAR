CREATE TABLE "fx_rates" (
	"day" date PRIMARY KEY NOT NULL,
	"rate" numeric(10, 2) NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rates_rate_ok" CHECK ("fx_rates"."rate" > 0)
);
--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "fx_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Containers without an estimated TRM follow the official one from now on.
UPDATE "shipments" SET "fx_auto" = true WHERE "fx_rate" IS NULL AND "status" <> 'cancelled';

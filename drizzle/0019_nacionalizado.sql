ALTER TABLE "shipments" ADD COLUMN "nationalized" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Already in the warehouse or with a levante: it was nationalized.
UPDATE "shipments" SET "nationalized" = true WHERE "released_on" IS NOT NULL OR "status" = 'received';

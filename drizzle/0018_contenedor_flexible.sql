ALTER TABLE "shipments" DROP CONSTRAINT "shipments_container_unique";--> statement-breakpoint
CREATE INDEX "shipments_container_idx" ON "shipments" USING btree ("container");
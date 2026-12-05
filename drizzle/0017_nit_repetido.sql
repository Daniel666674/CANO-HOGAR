ALTER TABLE "customers" DROP CONSTRAINT "customers_nit_unique";--> statement-breakpoint
CREATE INDEX "customers_nit" ON "customers" USING btree ("nit");
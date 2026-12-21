ALTER TABLE "products" ADD COLUMN "meters_per_roll" numeric(10, 3);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "meters_per_roll_positive" CHECK ("products"."meters_per_roll" > 0);
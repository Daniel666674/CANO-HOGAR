CREATE TABLE "camera_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"camera_id" integer NOT NULL,
	"frigate_id" text NOT NULL,
	"label" text NOT NULL,
	"score" integer,
	"started_at" timestamp NOT NULL,
	"ended_at" timestamp,
	"after_hours" boolean DEFAULT false NOT NULL,
	"snapshot" "bytea",
	"has_clip" boolean DEFAULT false NOT NULL,
	"alerted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "camera_events_frigate_id_unique" UNIQUE("frigate_id")
);
--> statement-breakpoint
CREATE TABLE "camera_hub" (
	"id" integer PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp,
	"version" text,
	"info" jsonb
);
--> statement-breakpoint
CREATE TABLE "camera_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"camera_id" integer NOT NULL,
	"reason" text NOT NULL,
	"user_id" integer,
	"order_id" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"snapshot" "bytea",
	"created_at" timestamp DEFAULT now() NOT NULL,
	"taken_at" timestamp,
	"done_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "cameras" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"zone" text DEFAULT 'otra' NOT NULL,
	"alerts" boolean DEFAULT true NOT NULL,
	"day_photos" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cameras_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "camera_events" ADD CONSTRAINT "camera_events_camera_id_cameras_id_fk" FOREIGN KEY ("camera_id") REFERENCES "public"."cameras"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_requests" ADD CONSTRAINT "camera_requests_camera_id_cameras_id_fk" FOREIGN KEY ("camera_id") REFERENCES "public"."cameras"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_requests" ADD CONSTRAINT "camera_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_requests" ADD CONSTRAINT "camera_requests_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "camera_events_started" ON "camera_events" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "camera_events_camera" ON "camera_events" USING btree ("camera_id","started_at");--> statement-breakpoint
CREATE INDEX "camera_requests_status" ON "camera_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "camera_requests_order" ON "camera_requests" USING btree ("order_id");
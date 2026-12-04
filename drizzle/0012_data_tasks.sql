CREATE TABLE "data_tasks" (
	"name" text PRIMARY KEY NOT NULL,
	"result" text,
	"ran_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "relay_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"competition_id" integer NOT NULL,
	"unit_code" varchar(64) NOT NULL,
	"version" integer NOT NULL,
	"status" varchar(20) NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relay_snapshots" ADD CONSTRAINT "relay_snapshots_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "relay_snapshots_unit_unique" ON "relay_snapshots" USING btree ("competition_id","unit_code");
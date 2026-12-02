CREATE TABLE "relay_issues" (
	"id" serial PRIMARY KEY NOT NULL,
	"competition_id" integer NOT NULL,
	"key" varchar(300) NOT NULL,
	"message" text NOT NULL,
	"shooter_id" integer,
	"suggested_shooter_id" integer,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relay_issues" ADD CONSTRAINT "relay_issues_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_issues" ADD CONSTRAINT "relay_issues_shooter_id_shooters_id_fk" FOREIGN KEY ("shooter_id") REFERENCES "public"."shooters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relay_issues" ADD CONSTRAINT "relay_issues_suggested_shooter_id_shooters_id_fk" FOREIGN KEY ("suggested_shooter_id") REFERENCES "public"."shooters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "relay_issues_key_unique" ON "relay_issues" USING btree ("competition_id","key");
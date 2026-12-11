CREATE TABLE "result_corrections" (
	"id" serial PRIMARY KEY NOT NULL,
	"competition_id" integer NOT NULL,
	"competition_event_id" integer,
	"discipline_id" integer NOT NULL,
	"shooter_id" integer NOT NULL,
	"category" "age_category" NOT NULL,
	"to_shooter_id" integer NOT NULL,
	"to_category" "age_category" NOT NULL,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"before" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "result_corrections_source_unique" UNIQUE NULLS NOT DISTINCT("competition_id","competition_event_id","discipline_id","shooter_id","category")
);
--> statement-breakpoint
ALTER TABLE "result_corrections" ADD CONSTRAINT "result_corrections_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_corrections" ADD CONSTRAINT "result_corrections_competition_event_id_competition_events_id_fk" FOREIGN KEY ("competition_event_id") REFERENCES "public"."competition_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_corrections" ADD CONSTRAINT "result_corrections_discipline_id_disciplines_id_fk" FOREIGN KEY ("discipline_id") REFERENCES "public"."disciplines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_corrections" ADD CONSTRAINT "result_corrections_shooter_id_shooters_id_fk" FOREIGN KEY ("shooter_id") REFERENCES "public"."shooters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_corrections" ADD CONSTRAINT "result_corrections_to_shooter_id_shooters_id_fk" FOREIGN KEY ("to_shooter_id") REFERENCES "public"."shooters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "result_corrections_shooter_id_idx" ON "result_corrections" USING btree ("shooter_id");--> statement-breakpoint
CREATE INDEX "result_corrections_to_shooter_id_idx" ON "result_corrections" USING btree ("to_shooter_id");--> statement-breakpoint
ALTER TABLE "result_corrections" ENABLE ROW LEVEL SECURITY;

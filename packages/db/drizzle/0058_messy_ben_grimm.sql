CREATE TABLE "competition_awards" (
	"id" serial PRIMARY KEY NOT NULL,
	"competition_id" integer NOT NULL,
	"award_type" varchar(24) NOT NULL,
	"result_id" integer NOT NULL,
	"approved_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "competition_awards_type_check" CHECK ("competition_awards"."award_type" IN ('rifle_main', 'rifle_second', 'pistol_main', 'pistol_second'))
);
--> statement-breakpoint
ALTER TABLE "competitions" ADD COLUMN "logo_url" text;--> statement-breakpoint
ALTER TABLE "competitions" ADD COLUMN "award_scheme" varchar(50);--> statement-breakpoint
ALTER TABLE "competitions" ADD COLUMN "awards_date" varchar(10);--> statement-breakpoint
ALTER TABLE "competition_awards" ADD CONSTRAINT "competition_awards_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competition_awards" ADD CONSTRAINT "competition_awards_result_id_results_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."results"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "competition_awards_comp_type_unique" ON "competition_awards" USING btree ("competition_id","award_type");--> statement-breakpoint
CREATE INDEX "competition_awards_result_idx" ON "competition_awards" USING btree ("result_id");--> statement-breakpoint
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'competition-logos',
  'competition-logos',
  true,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
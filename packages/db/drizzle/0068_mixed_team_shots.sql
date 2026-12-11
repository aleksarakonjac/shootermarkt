CREATE TABLE "mixed_team_shots" (
	"team_id" integer NOT NULL,
	"member" smallint NOT NULL,
	"stage" varchar(10) NOT NULL,
	"shots" jsonb NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	"live_key" varchar(120),
	"complete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "mixed_team_shots_team_id_member_stage_pk" PRIMARY KEY("team_id","member","stage")
);
--> statement-breakpoint
ALTER TABLE "mixed_team_shots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mixed_team_shots" ADD CONSTRAINT "mixed_team_shots_team_id_mixed_team_results_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."mixed_team_results"("id") ON DELETE cascade ON UPDATE no action;
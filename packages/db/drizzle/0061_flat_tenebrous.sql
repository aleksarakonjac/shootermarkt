CREATE TABLE "result_shots" (
	"result_id" integer NOT NULL,
	"stage" varchar(10) NOT NULL,
	"shots" jsonb NOT NULL,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	"refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"live_key" varchar(120),
	"shots_key" varchar(120),
	"complete" boolean DEFAULT false NOT NULL,
	CONSTRAINT "result_shots_result_id_stage_pk" PRIMARY KEY("result_id","stage")
);
--> statement-breakpoint
ALTER TABLE "result_shots" ADD CONSTRAINT "result_shots_result_id_results_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."results"("id") ON DELETE cascade ON UPDATE no action;
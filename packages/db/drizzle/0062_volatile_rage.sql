ALTER TABLE "competitions" ADD COLUMN "honors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "competitions" ADD COLUMN "honors_homepage_until" varchar(10);
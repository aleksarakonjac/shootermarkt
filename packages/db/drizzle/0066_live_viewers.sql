CREATE TABLE "live_usage" (
	"month" varchar(7) PRIMARY KEY NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "live_viewers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"competition_id" integer NOT NULL,
	"discipline" varchar(16) NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "relay_live" (
	"competition_id" integer PRIMARY KEY NOT NULL,
	"bibs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "relay_live" ADD CONSTRAINT "relay_live_competition_id_competitions_id_fk" FOREIGN KEY ("competition_id") REFERENCES "public"."competitions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "live_viewers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "relay_live" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Hici uživo idu kroz privatne Realtime kanale: posetioci smeju samo da slušaju. Bez INSERT politike niko
-- sa javnim ključem ne može da pošalje lažan rezultat. (Lokalni Postgres nema realtime šemu.)
DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NOT NULL THEN
    DROP POLICY IF EXISTS "live results read" ON realtime.messages;
    EXECUTE $p$CREATE POLICY "live results read" ON realtime.messages FOR SELECT TO anon, authenticated
      USING (extension = 'broadcast' AND (SELECT realtime.topic()) LIKE 'live:%')$p$;
  END IF;
END $$;

import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { resultShots, type Shot, type ShotStage } from "@shootermarkt/db/schema";

const STAGE_ORDER: ShotStage[] = ["elim", "qual", "final"];

/** Pogoci jednog rezultata, po fazi; samo faze sa pogocima. Učitava se tek kad korisnik otvori detalje. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const rows = await db.select({ stage: resultShots.stage, shots: resultShots.shots }).from(resultShots).where(eq(resultShots.resultId, id));
  const stages: { stage: ShotStage; shots: Shot[] }[] = rows
    .filter((r) => r.shots.length > 0)
    .sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage));

  // Bez pogodaka kratko keširaj — backfill/cron ih mogu dopuniti uskoro.
  const cache = stages.length ? "public, s-maxage=86400, stale-while-revalidate=604800" : "public, s-maxage=300";
  return NextResponse.json({ stages }, { headers: { "Cache-Control": cache } });
}

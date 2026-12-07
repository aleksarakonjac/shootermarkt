import { NextRequest, NextResponse } from "next/server";
import { db } from "@shootermarkt/db";
import { competitions, competitionSchedule, disciplines } from "@shootermarkt/db/schema";
import { and, asc, eq, gt, gte, isNotNull, isNull, lte, or } from "drizzle-orm";
import { loadShooterRoster } from "@/lib/live-shooter-roster";
import { revalidateCompetitionPages } from "@/lib/revalidate-public";
import { processCompetition } from "@/lib/live-process";

export const maxDuration = 30;

// Van takmičenja cron (svakog minuta, 24/7) ne pita bazu sve do sledećeg termina iz satnice.
// ponytail: memorija po instanci; plafon IDLE_MAX da se novi termin koji admin unese uhvati najkasnije za 10 min.
const IDLE_MAX_MS = 10 * 60_000;
let idleUntil = 0;

export async function GET(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? req.nextUrl.searchParams.get("secret");
  if (!secret || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const now = new Date();
  if (now.getTime() < idleUntil) return NextResponse.json({ ok: true, active: 0, upserted: 0, idle: true });
  const windowStart = new Date(now.getTime() - 4 * 60 * 60 * 1000);

  const allActiveSlots = await db
    .select({
      competitionId: competitionSchedule.competitionId,
      disciplineId: competitionSchedule.disciplineId,
      stage: competitionSchedule.stage,
      category: competitionSchedule.category,
      issfId: competitions.issfId,
      siusId: competitions.siusId,
      disciplineCode: disciplines.code,
      startTime: competitionSchedule.startTime,
      endTime: competitionSchedule.endTime,
    })
    .from(competitionSchedule)
    .innerJoin(competitions, eq(competitionSchedule.competitionId, competitions.id))
    .innerJoin(disciplines, eq(competitionSchedule.disciplineId, disciplines.id))
    .where(
      and(
        or(isNotNull(competitions.issfId), isNotNull(competitions.siusId)),
        lte(competitionSchedule.startTime, now),
        or(
          gte(competitionSchedule.endTime, windowStart),
          and(
            isNull(competitionSchedule.endTime),
            gte(competitionSchedule.startTime, windowStart)
          )
        )
      )
    );

  // RFPM finale (ISSF 6.17.4) čitamo samo iz ISSF rezultata; SIUS putanja za RFPM još nije podržana.
  const activeSlots = allActiveSlots.filter((s) => s.disciplineCode !== "RFPM" || s.issfId != null);

  console.log("[cron] active slots:", JSON.stringify(activeSlots.map((s) => ({ compId: s.competitionId, code: s.disciplineCode, stage: s.stage, siusId: s.siusId?.slice(0, 8), issfId: s.issfId }))));
  if (activeSlots.length === 0) {
    const [next] = await db
      .select({ startTime: competitionSchedule.startTime })
      .from(competitionSchedule)
      .innerJoin(competitions, eq(competitionSchedule.competitionId, competitions.id))
      .where(and(or(isNotNull(competitions.issfId), isNotNull(competitions.siusId)), gt(competitionSchedule.startTime, now)))
      .orderBy(asc(competitionSchedule.startTime))
      .limit(1);
    idleUntil = Math.min(next?.startTime.getTime() ?? Infinity, now.getTime() + IDLE_MAX_MS);
    return NextResponse.json({ ok: true, active: 0, upserted: 0 });
  }

  const roster = await loadShooterRoster([...new Set(activeSlots.map((s) => s.competitionId))]);

  let totalUpserted = 0;

  // Group slots by competition
  const byComp = new Map<number, typeof activeSlots>();
  for (const slot of activeSlots) {
    const list = byComp.get(slot.competitionId) ?? [];
    list.push(slot);
    byComp.set(slot.competitionId, list);
  }

  const counts = await Promise.all(
    [...byComp.entries()].map(async ([competitionId, slots]) => {
      try {
        return await processCompetition(competitionId, slots, roster);
      } catch (e) {
        console.error(`[cron] comp ${competitionId} failed:`, e);
        return 0;
      }
    })
  );

  totalUpserted = counts.reduce((a, b) => a + b, 0);
  // Samo takmičenja koja su dobila redove: cron radi svakog minuta, pa ceo sajt ostaje u kešu.
  const touched = [...byComp.keys()].filter((_, i) => counts[i] > 0);
  if (touched.length) revalidateCompetitionPages(touched);

  return NextResponse.json({ ok: true, active: activeSlots.length, upserted: totalUpserted });
}

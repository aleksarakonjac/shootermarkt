import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitionEvents } from "@shootermarkt/db/schema";

export { matchEventName } from "@/lib/match-name";

/** Pronađi ili kreiraj zaseban meč istog takmičenja (competition_events) po nazivu. */
export async function ensureCompetitionEvent(competitionId: number, name: string, date: string): Promise<number> {
  const [row] = await db.insert(competitionEvents)
    .values({ competitionId, name, date })
    .onConflictDoUpdate({ target: [competitionEvents.competitionId, competitionEvents.name], set: { name: sql`excluded.name` } })
    .returning({ id: competitionEvents.id });
  return row.id;
}

/**
 * Meč višednevnog takmičenja za jedan dan (sius-relay): traži se po datumu, ne po nazivu, pa admin sme da ga
 * preimenuje (npr. „Trofej Beograda"). Nov meč dobija `name`.
 */
export async function ensureMatchOnDate(competitionId: number, date: string, name: string): Promise<number> {
  const [found] = await db.select({ id: competitionEvents.id }).from(competitionEvents)
    .where(and(eq(competitionEvents.competitionId, competitionId), eq(competitionEvents.date, date)))
    .orderBy(asc(competitionEvents.id)).limit(1);
  return found?.id ?? ensureCompetitionEvent(competitionId, name, date);
}

import { eq, inArray } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitionEvents, competitions, disciplines, results, resultShots, shooters, type ShotStage } from "@shootermarkt/db/schema";
import { matchAthlete } from "@shootermarkt/db/name-match";
import { fetchLiveSiusResults, parseSiusMatchKey, type SiusLiveData, type SiusLiveResult } from "@shootermarkt/adapters/sius/public-adapter";
import { fetchSiusShots, mergeShotGroups, type ShotRef } from "@shootermarkt/adapters/sius/shots";
import { matchEventName } from "@/lib/match-name";
import { siusEventCodes } from "@/lib/sius-event-code";

/** Postojeći rezultat takmičenja na koji mogu pasti SIUS pogoci. */
export interface ResultCandidate {
  resultId: number;
  shooterId: number;
  disciplineCode: string;
  category: string;
  competitionEventName: string | null;
  firstName: string;
  lastName: string;
  nationality: string | null;
  issfId: string | null;
  previousLastNames?: string[] | null;
  previousFirstNames?: string[] | null;
}

export interface ShotTarget { resultId: number; stage: ShotStage; refs: ShotRef[] }

/**
 * SIUS podaci + rezultati takmičenja u bazi → koje pogotke povući i gde ih upisati.
 * Strelac se traži samo među rezultatima iste discipline, kategorije i meča; prihvata se samo
 * `exact` poklapanje koje vodi do tačno jednog rezultata — inače se red preskače.
 */
export function planShotTargets(
  siusData: Map<string, SiusLiveData>,
  candidates: ResultCandidate[],
  opts: { onlyFinished?: boolean } = {},
): ShotTarget[] {
  const out: ShotTarget[] = [];
  // Kao cron: rezultat čita prvi svoj SIUS kod koji postoji (U18 može biti i pod 10ARU18W i pod ARWJ).
  const present = new Set([...siusData.keys()].map((k) => parseSiusMatchKey(k).eventCode));
  const codeFor = (c: ResultCandidate) => siusEventCodes(c.disciplineCode, c.category).find((code) => present.has(code));
  for (const [key, data] of siusData) {
    const { eventCode, match } = parseSiusMatchKey(key);
    const eventName = (data.matchCount ?? 1) > 1 && data.date ? matchEventName(match, data.date) : null;
    const pool = candidates.filter((c) => c.competitionEventName === eventName && codeFor(c) === eventCode);
    if (pool.length === 0) continue;
    const matchPool = pool.map((c) => ({ ...c, id: c.shooterId }));

    const add = (r: SiusLiveResult, stage: ShotStage) => {
      const refs = (r.shotRefs ?? []).filter((ref) => !opts.onlyFinished || ref.state === "Finished");
      if (refs.length === 0 || refs.length !== (r.shotRefs ?? []).length) return;
      const m = matchAthlete(r.siusAthleteId, r.firstName, r.lastName, r.nation, matchPool);
      if (m.kind !== "exact") return;
      // Imenjak u istoj listi: ako bi i bez izabranog strelca bilo exact poklapanje, ne znamo čiji su pogoci.
      if (matchAthlete(r.siusAthleteId, r.firstName, r.lastName, r.nation, matchPool.filter((c) => c.id !== m.id)).kind === "exact") return;
      const hits = pool.filter((c) => c.shooterId === m.id);
      if (hits.length !== 1) return;
      out.push({ resultId: hits[0].resultId, stage, refs });
    };

    // Podeljena kvalifikacija (25 m precizna + brza): bez pogodaka dok svi delovi nisu gotovi.
    if (!opts.onlyFinished || data.qualComplete !== false) for (const r of data.qual) add(r, "qual");
    for (const round of data.elim) for (const r of round.results) add(r, "elim");
    for (const r of data.final) add(r, "final");
  }
  return out;
}

async function loadCandidates(competitionId: number): Promise<ResultCandidate[]> {
  return db
    .select({
      resultId: results.id,
      shooterId: results.shooterId,
      disciplineCode: disciplines.code,
      category: results.category,
      competitionEventName: competitionEvents.name,
      firstName: shooters.firstName,
      lastName: shooters.lastName,
      nationality: shooters.nationality,
      issfId: shooters.issfId,
      previousLastNames: shooters.previousLastNames,
      previousFirstNames: shooters.previousFirstNames,
    })
    .from(results)
    .innerJoin(shooters, eq(shooters.id, results.shooterId))
    .innerJoin(disciplines, eq(disciplines.id, results.disciplineId))
    .leftJoin(competitionEvents, eq(competitionEvents.id, results.competitionEventId))
    .where(eq(results.competitionId, competitionId));
}

/** Najviše `concurrency` paralelno; posle `deadlineAt` (ms epoch) ne počinje nove stavke. */
export async function runUntil<T>(items: T[], concurrency: number, deadlineAt: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length && Date.now() < deadlineAt) await fn(items[next++]);
  }));
}

export interface ShotSyncResult { planned: number; fetched: number; empty: number; skipped: number; errors: number }

/**
 * Povlači SIUS pogotke za rezultate takmičenja i upisuje ih u result_shots.
 * Preskače rezultate koji već imaju red za tu fazu (osim uz force), radi najviše `limit` po pozivu —
 * sledeći poziv nastavlja. Prazan odgovor se upisuje kao [] da se ne pokušava stalno.
 */
export async function syncCompetitionShots(
  competitionId: number,
  opts: { siusData?: Map<string, SiusLiveData>; limit?: number; force?: boolean; onlyFinished?: boolean; dryRun?: boolean; /** Ukupan budžet u ms; posle njega se ne počinju novi strelci. */ budgetMs?: number } = {},
): Promise<ShotSyncResult> {
  const stats: ShotSyncResult = { planned: 0, fetched: 0, empty: 0, skipped: 0, errors: 0 };
  const deadlineAt = opts.budgetMs != null ? Date.now() + opts.budgetMs : Infinity;
  const [comp] = await db.select({ siusId: competitions.siusId }).from(competitions).where(eq(competitions.id, competitionId));
  if (!comp?.siusId) return stats;

  const candidates = await loadCandidates(competitionId);
  if (candidates.length === 0) return stats;

  const siusData = opts.siusData ?? await fetchLiveSiusResults(
    comp.siusId,
    [...new Set(candidates.flatMap((c) => siusEventCodes(c.disciplineCode, c.category)))],
  );

  let targets = planShotTargets(siusData, candidates, { onlyFinished: opts.onlyFinished });
  stats.planned = targets.length;
  if (!opts.force && targets.length > 0) {
    const have = await db
      .select({ resultId: resultShots.resultId, stage: resultShots.stage })
      .from(resultShots)
      .where(inArray(resultShots.resultId, [...new Set(targets.map((t) => t.resultId))]));
    const done = new Set(have.map((h) => `${h.resultId}|${h.stage}`));
    targets = targets.filter((t) => !done.has(`${t.resultId}|${t.stage}`));
  }
  stats.skipped = stats.planned - targets.length;
  if (opts.limit !== undefined) targets = targets.slice(0, opts.limit);
  if (opts.dryRun) return stats;

  await runUntil(targets, 4, deadlineAt, async (t) => {
    try {
      const shots = mergeShotGroups(await Promise.all(t.refs.map((ref) => fetchSiusShots(comp.siusId!, ref))));
      await db.insert(resultShots)
        .values({ resultId: t.resultId, stage: t.stage, shots })
        .onConflictDoUpdate({ target: [resultShots.resultId, resultShots.stage], set: { shots, fetchedAt: new Date() } });
      if (shots.length) stats.fetched++;
      else stats.empty++;
    } catch (e) {
      stats.errors++;
      console.error(`[shots] result ${t.resultId}/${t.stage}:`, e);
    }
  });
  return stats;
}

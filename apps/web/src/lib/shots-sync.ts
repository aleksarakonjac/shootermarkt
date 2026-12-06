import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitionEvents, competitions, disciplines, results, resultShots, shooters, type ShotStage } from "@shootermarkt/db/schema";
import { matchAthlete } from "@shootermarkt/db/name-match";
import { fetchLiveSiusResults, parseSiusMatchKey, type SiusLiveData, type SiusLiveResult } from "@shootermarkt/adapters/sius/public-adapter";
import { purgeShotsCache } from "@/lib/shots-cache";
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

export interface ShotTarget {
  resultId: number;
  stage: ShotStage;
  refs: ShotRef[];
  /** Otisak strelca sa rang liste — menja se sa svakim pogotkom koji live-fetch vidi. */
  liveKey: string;
  /** Sve pod-faze gotove (za kvalifikaciju i svi delovi) — pogoci se mogu povući konačno. */
  finished: boolean;
}

/**
 * Otisak strelca sa SIUS rang liste: zbir | serije | unutrašnje desetke.
 * ponytail: promašaj (0) ga ne menja — taj pogodak se vidi tek sa sledećim ili na kraju faze.
 */
export function liveKey(r: SiusLiveResult): string {
  return `${r.total}|${r.series.join(",")}|${r.inners ?? ""}`.slice(0, 120);
}

/**
 * SIUS podaci + rezultati takmičenja u bazi → koje pogotke povući i gde ih upisati.
 * Strelac se traži samo među rezultatima iste discipline, kategorije i meča; prihvata se samo
 * `exact` poklapanje koje vodi do tačno jednog rezultata — inače se red preskače.
 */
export function planShotTargets(
  siusData: Map<string, SiusLiveData>,
  candidates: ResultCandidate[],
): ShotTarget[] {
  const out: ShotTarget[] = [];
  // Kao cron: rezultat čita prvi svoj SIUS kod koji postoji (U18 može biti i pod 10ARU18W i pod ARWJ).
  const present = new Set([...siusData.keys()].map((k) => parseSiusMatchKey(k).eventCode));
  const codeFor = (c: ResultCandidate) => shotEventCodes(c.disciplineCode, c.category).find((code) => present.has(code));
  for (const [key, data] of siusData) {
    const { eventCode, match } = parseSiusMatchKey(key);
    const eventName = (data.matchCount ?? 1) > 1 && data.date ? matchEventName(match, data.date) : null;
    const pool = candidates.filter((c) => c.competitionEventName === eventName && codeFor(c) === eventCode);
    if (pool.length === 0) continue;
    const matchPool = pool.map((c) => ({ ...c, id: c.shooterId }));

    const taken = new Set<string>();
    // Pogoci idu strelcu iz baze; država je samo provera, pa se, kad SIUS navodi drugu (promena reprezentacije),
    // traži i bez nje — ali samo kad je ime jedinstveno u listi (imenjak iz druge države bi bio "exact" bez nje).
    const exactIn = (r: SiusLiveResult, list: typeof matchPool) => {
      for (const noc of [r.nation, null]) {
        const m = matchAthlete(r.siusAthleteId, r.firstName, r.lastName, noc, list);
        if (m.kind === "exact") return { m, noc };
      }
      return null;
    };
    const add = (r: SiusLiveResult, stage: ShotStage) => {
      const refs = r.shotRefs ?? [];
      if (refs.length === 0) return;
      const found = exactIn(r, matchPool);
      if (!found) return;
      const { m, noc } = found;
      // Imenjak u istoj listi: ako bi i bez izabranog strelca bilo exact poklapanje, ne znamo čiji su pogoci.
      if (matchAthlete(r.siusAthleteId, r.firstName, r.lastName, noc, matchPool.filter((c) => c.id !== m.id)).kind === "exact") return;
      const hits = pool.filter((c) => c.shooterId === m.id);
      if (hits.length !== 1) return;
      // SIUS ume da navede strelca i rangiranog i bez ranga (DNS kopija): prvi (rangirani) dobija pogotke.
      const key = `${hits[0].resultId}|${stage}`;
      if (taken.has(key)) return;
      taken.add(key);
      // Podeljena kvalifikacija (25 m precizna + brza): nije gotova dok svi delovi nisu gotovi.
      const finished = refs.every((ref) => ref.state === "Finished") && (stage !== "qual" || data.qualComplete !== false);
      out.push({ resultId: hits[0].resultId, stage, refs, liveKey: liveKey(r), finished });
    };

    const rankedFirst = (rows: SiusLiveResult[]) => [...rows].sort((a, b) => Number(a.rank == null) - Number(b.rank == null));
    for (const r of rankedFirst(data.qual)) add(r, "qual");
    for (const round of data.elim) for (const r of round.results) add(r, "elim");
    for (const r of rankedFirst(data.final)) add(r, "final");
  }
  return out;
}

/** SIUS kodovi za pogotke: kao siusEventCodes, plus ESC Solo (SOLOARM → ARM-ECH-SOLO, junior ARMJ-ECH-SOLO). */
export function shotEventCodes(disciplineCode: string, category: string): string[] {
  const solo = disciplineCode.match(/^SOLO(A[RP][MW])$/);
  if (solo) return category === "senior" || category === "junior" ? [`${solo[1]}${category === "junior" ? "J" : ""}-ECH-SOLO`] : [];
  return siusEventCodes(disciplineCode, category);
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

/**
 * Faze za povlačenje pogodaka: završene a još ne `complete`, i `complete` čiji se otisak sa rang liste promenio
 * (SIUS ispravka posle kraja). `force` povlači sve završene.
 */
export function stagesToFetch<T extends Pick<ShotTarget, "resultId" | "stage" | "finished" | "liveKey">>(
  targets: T[], existing: Map<string, { liveKey: string | null; complete: boolean }>, force: boolean,
): T[] {
  return targets.filter((t) => {
    if (!t.finished) return false;
    const row = existing.get(`${t.resultId}|${t.stage}`);
    return force || !row?.complete || row.liveKey !== t.liveKey;
  });
}

export interface ShotSyncResult { planned: number; refsUpdated: number; fetched: number; empty: number; skipped: number; errors: number; /** Keš obrisan na CDN-u (false van Vercel-a). */ purged?: boolean }

/** Povuci pogotke sa SIUS-a za sve refove jednog rezultata i spoji ih (precizna + brza, bez duplikata). */
export async function fetchShotsForRefs(siusId: string, refs: ShotRef[]) {
  return mergeShotGroups(await Promise.all(refs.map((ref) => fetchSiusShots(siusId, ref))));
}

/**
 * Za rezultate takmičenja:
 * 1. upisuje refs + live_key (otisak sa rang liste) gde su se promenili — bez SIUS poziva; route ih
 *    koristi da live pogotke povuče tek kad neko otvori strelca;
 * 2. za završene faze koje još nisu `complete` povlači pogotke i označava ih gotovim — najviše
 *    `limit` po pozivu i u okviru `budgetMs`, sledeći poziv nastavlja. Prazan odgovor je takođe gotov.
 */
export async function syncCompetitionShots(
  competitionId: number,
  opts: { siusData?: Map<string, SiusLiveData>; limit?: number; force?: boolean; dryRun?: boolean; /** Ukupan budžet u ms; posle njega se ne počinju novi strelci. */ budgetMs?: number } = {},
): Promise<ShotSyncResult> {
  const stats: ShotSyncResult = { planned: 0, refsUpdated: 0, fetched: 0, empty: 0, skipped: 0, errors: 0 };
  const deadlineAt = opts.budgetMs != null ? Date.now() + opts.budgetMs : Infinity;
  const [comp] = await db.select({ siusId: competitions.siusId }).from(competitions).where(eq(competitions.id, competitionId));
  if (!comp?.siusId) return stats;
  const siusId = comp.siusId;

  const candidates = await loadCandidates(competitionId);
  if (candidates.length === 0) return stats;

  const siusData = opts.siusData ?? await fetchLiveSiusResults(
    siusId,
    [...new Set(candidates.flatMap((c) => shotEventCodes(c.disciplineCode, c.category)))],
    // I strelci koje SIUS ne rangira (status bez ranga), pa im pogoci ipak postoje.
    { includeUnranked: true },
  );

  const targets = planShotTargets(siusData, candidates);
  stats.planned = targets.length;
  if (targets.length === 0) return stats;

  const have = await db
    .select({ resultId: resultShots.resultId, stage: resultShots.stage, liveKey: resultShots.liveKey, complete: resultShots.complete })
    .from(resultShots)
    .where(inArray(resultShots.resultId, [...new Set(targets.map((t) => t.resultId))]));
  const existing = new Map(have.map((h) => [`${h.resultId}|${h.stage}`, h]));
  const keyOf = (t: ShotTarget) => `${t.resultId}|${t.stage}`;

  const changed = targets.filter((t) => existing.get(keyOf(t))?.liveKey !== t.liveKey);
  let toFetch = stagesToFetch(targets, existing, !!opts.force);
  stats.skipped = targets.filter((t) => t.finished).length - toFetch.length;
  stats.refsUpdated = changed.length;
  if (opts.limit !== undefined) toFetch = toFetch.slice(0, opts.limit);
  if (opts.dryRun) return stats;

  if (changed.length > 0) {
    await db.insert(resultShots)
      .values(changed.map((t) => ({ resultId: t.resultId, stage: t.stage, shots: [], refs: t.refs, liveKey: t.liveKey })))
      .onConflictDoUpdate({
        target: [resultShots.resultId, resultShots.stage],
        set: { refs: sql`excluded.refs`, liveKey: sql`excluded.live_key` },
      });
  }

  const written: number[] = [];
  await runUntil(toFetch, 4, deadlineAt, async (t) => {
    try {
      const shots = await fetchShotsForRefs(siusId, t.refs);
      await db.update(resultShots)
        .set({ shots, shotsKey: t.liveKey, complete: true, fetchedAt: new Date() })
        .where(and(eq(resultShots.resultId, t.resultId), eq(resultShots.stage, t.stage)));
      written.push(t.resultId);
      if (shots.length) stats.fetched++;
      else stats.empty++;
    } catch (e) {
      stats.errors++;
      console.error(`[shots] result ${t.resultId}/${t.stage}:`, e);
    }
  });
  // Upisani pogoci → brišu se keširani odgovori (CDN, godinu dana) samo tih rezultata.
  if (written.length) stats.purged = await purgeShotsCache(written).catch((e) => { console.error("[shots] purge failed", e); return false; });
  return stats;
}

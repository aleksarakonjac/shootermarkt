import { and, eq } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions, results, resultShots, type Shot, type ShotRef, type ShotStage } from "@shootermarkt/db/schema";
import { fetchShotsForRefs } from "@/lib/shots-sync";

const STAGE_ORDER: ShotStage[] = ["elim", "qual", "final"];

/** Faza u toku čiji otisak sa rang liste (live-fetch) pokazuje pogotke koje još nismo povukli. */
export function needsLiveFetch(row: { complete: boolean; refs: ShotRef[]; liveKey: string | null; shotsKey: string | null }): boolean {
  return !row.complete && row.refs.length > 0 && row.liveKey != null && row.shotsKey !== row.liveKey;
}

/** Relay (bez refs): ako zvanična lista nikad ne stigne, faza posle 12 h bez hica više nije uživo. */
export function isStaleRelay(row: { refs: ShotRef[]; fetchedAt: Date }): boolean {
  return row.refs.length === 0 && Date.now() - row.fetchedAt.getTime() > 12 * 3600_000;
}

export interface ResultShotsStage { stage: ShotStage; shots: Shot[]; /** Faza još traje — klijent osvežava. */ live: boolean }

/**
 * Pogoci jednog rezultata po fazi. Završene faze iz baze; faza u toku se povlači sa SIUS-a samo kad
 * se otisak promenio od poslednjeg povlačenja, i rezultat se upisuje da ga sledeći gledaoci čitaju iz baze.
 */
export async function loadResultShots(resultId: number): Promise<{ competitionId: number | null; stages: ResultShotsStage[] }> {
  const rows = await db
    .select({
      stage: resultShots.stage, shots: resultShots.shots, refs: resultShots.refs,
      liveKey: resultShots.liveKey, shotsKey: resultShots.shotsKey, complete: resultShots.complete,
      fetchedAt: resultShots.fetchedAt,
      siusId: competitions.siusId, competitionId: competitions.id,
    })
    .from(resultShots)
    .innerJoin(results, eq(results.id, resultShots.resultId))
    .innerJoin(competitions, eq(competitions.id, results.competitionId))
    .where(eq(resultShots.resultId, resultId));

  const stages = await Promise.all(rows.map(async (row): Promise<ResultShotsStage> => {
    let shots = row.shots;
    if (row.siusId && needsLiveFetch(row)) {
      try {
        shots = await fetchShotsForRefs(row.siusId, row.refs);
        await db.update(resultShots)
          .set({ shots, shotsKey: row.liveKey, fetchedAt: new Date() })
          .where(and(eq(resultShots.resultId, resultId), eq(resultShots.stage, row.stage), eq(resultShots.complete, false)));
      } catch (e) {
        // SIUS nedostupan: pokaži poslednje sačuvane pogotke, pokušaj ponovo na sledeći zahtev.
        console.error(`[shots] live fetch ${resultId}/${row.stage}:`, e);
      }
    }
    return { stage: row.stage, shots, live: !row.complete && !isStaleRelay(row) };
  }));

  return {
    competitionId: rows[0]?.competitionId ?? null,
    stages: stages
      .filter((s) => s.shots.length > 0 || s.live)
      .sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage)),
  };
}

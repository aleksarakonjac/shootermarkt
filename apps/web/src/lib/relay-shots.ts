import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { results, type AgeCategory, type Shot, type ShotStage } from "@shootermarkt/db/schema";
import type { LiveShot } from "@shootermarkt/sius-relay/odf";
import { purgeShotsCache } from "@/lib/shots-cache";
import { targetSpecFor } from "@/lib/target";

/** Pogoci jednog strelca iz relay-a, za upis u result_shots. */
export type RelayShots = {
  shooterId: number; disciplineId: number; disciplineCode: string; category: AgeCategory; stage: ShotStage;
  shots: LiveShot[]; total: number; done: boolean;
};

/** Relay pogodak → Shot: serija po rednom broju, unutrašnja desetka iz položaja rupe kad je SiusRank ne označi. */
export function toShots(disciplineCode: string, stage: ShotStage, shots: LiveShot[]): Shot[] {
  const spec = targetSpecFor(disciplineCode);
  // Finale 10 m: dve serije po 5, pa pojedinačni hici do kraja; kvalifikacije: serije po 10.
  const group = (n: number) => (stage !== "final" ? Math.floor((n - 1) / 10) : n <= 10 ? Math.floor((n - 1) / 5) : n - 9);
  return shots.map((s) => ({
    n: s.n, g: group(s.n), s: s.s, w: s.w, x: s.x, y: s.y, t: s.t,
    i: s.i || (spec?.innerTenMm != null && s.x != null && s.y != null && Math.hypot(s.x, s.y) - spec.caliberMm / 2 <= spec.innerTenMm / 2),
  }));
}

/**
 * Upisuje pogotke uz već upisane rezultate. MQTT šalje samo poslednje hice, pa se novi spajaju sa sačuvanim po
 * rednom broju (u samoj bazi, bez čitanja koordinata). Nepromenjen otisak (hitaca | zbir | gotovo) se ne upisuje.
 */
export async function writeRelayShots(competitionId: number, list: RelayShots[]): Promise<void> {
  const withShots = list.filter((s) => s.shots.length > 0);
  if (withShots.length === 0) return;
  const ids = await db
    .select({ id: results.id, shooterId: results.shooterId, disciplineId: results.disciplineId, category: results.category })
    .from(results)
    .where(and(eq(results.competitionId, competitionId), inArray(results.shooterId, [...new Set(withShots.map((s) => s.shooterId))])));
  const idOf = new Map(ids.map((r) => [`${r.shooterId}|${r.disciplineId}|${r.category}`, r.id]));

  // Jedan red po rezultatu i fazi (isti INSERT ne sme dvaput isti ključ).
  const rows = new Map<string, { r: number; stage: ShotStage; shots: Shot[]; key: string; done: boolean }>();
  for (const s of withShots) {
    const r = idOf.get(`${s.shooterId}|${s.disciplineId}|${s.category}`);
    if (r == null) continue;
    rows.set(`${r}|${s.stage}`, {
      r, stage: s.stage, done: s.done, shots: toShots(s.disciplineCode, s.stage, s.shots),
      key: `${s.shots[s.shots.length - 1].n}|${s.total}|${s.done ? 1 : 0}`,
    });
  }
  if (rows.size === 0) return;

  const written = await db.execute<{ result_id: number; complete: boolean }>(sql`
    insert into result_shots (result_id, stage, shots, live_key, shots_key, complete, fetched_at)
    select v.r, v.stage, v.shots, v.key, v.key, v.done, now()
    from jsonb_to_recordset(${JSON.stringify([...rows.values()])}::jsonb) as v(r int, stage varchar, shots jsonb, key varchar, done boolean)
    on conflict (result_id, stage) do update set
      -- potpun niz (1..n) menja sačuvani, pa i ispravke; delimičan (poslednji hici) se spaja sa njim
      shots = case when jsonb_array_length(excluded.shots) = (excluded.shots->-1->>'n')::int then excluded.shots else (
        select jsonb_agg(m.v order by m.n) from (
          select distinct on (u.n) u.n, u.v from (
            select (e->>'n')::int n, e v, 0 p from jsonb_array_elements(excluded.shots) e
            union all
            select (e->>'n')::int n, e v, 1 p from jsonb_array_elements(result_shots.shots) e
          ) u order by u.n, u.p
        ) m
      ) end,
      live_key = excluded.live_key, shots_key = excluded.shots_key, complete = excluded.complete, fetched_at = now()
    where result_shots.live_key is distinct from excluded.live_key
    returning result_id, complete
  `);
  // Završena faza stoji na CDN-u godinu dana: obriši keš kad se upiše (ili ispravi).
  const done = [...written].filter((w) => w.complete).map((w) => w.result_id);
  if (done.length) await purgeShotsCache(done).catch((e) => console.error("[shots] purge failed", e));
}

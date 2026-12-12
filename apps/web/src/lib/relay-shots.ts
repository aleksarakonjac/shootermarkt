import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { relayIssues, results, type AgeCategory, type Shot, type ShotStage } from "@shootermarkt/db/schema";
import type { LiveShot } from "@shootermarkt/sius-relay/odf";
import { purgeShotsCache, purgeTeamShotsCache } from "@/lib/shots-cache";
import { targetSpecFor } from "@/lib/target";

/** Pogoci jednog strelca iz relay-a, za upis u result_shots. */
export type RelayShots = {
  shooterId: number; disciplineId: number; disciplineCode: string; category: AgeCategory; stage: ShotStage;
  shots: LiveShot[]; total: number; done: boolean;
  /** meč višednevnog takmičenja (competition_events); null = takmičenje bez mečeva */
  competitionEventId: number | null;
};

/** Relay pogodak → Shot: serija po rednom broju, unutrašnja desetka iz položaja rupe kad je SiusRank ne označi. */
export function toShots(disciplineCode: string, stage: ShotStage, shots: LiveShot[]): Shot[] {
  const spec = targetSpecFor(disciplineCode);
  // Finale 10 m: dve serije po 5, pa pojedinačni hici do kraja; kvalifikacije: serije po 10.
  // Miks finale: tri serije po 5, pa po 3 hica (eliminacije).
  const mixedFinal = stage === "final" && disciplineCode.endsWith("MT");
  const group = (n: number) => mixedFinal ? (n <= 15 ? Math.floor((n - 1) / 5) : 3 + Math.floor((n - 16) / 3)) : (stage !== "final" ? Math.floor((n - 1) / 10) : n <= 10 ? Math.floor((n - 1) / 5) : n - 9);
  return shots.map((s) => ({
    n: s.n, g: group(s.n), s: s.s, w: s.w, x: s.x, y: s.y, t: s.t,
    i: s.i || (spec?.innerTenMm != null && s.x != null && s.y != null && Math.hypot(s.x, s.y) - spec.caliberMm / 2 <= spec.innerTenMm / 2),
  }));
}

/**
 * Upisuje pogotke uz već upisane rezultate. MQTT šalje samo poslednje hice, pa se novi spajaju sa sačuvanim po
 * rednom broju (u samoj bazi, bez čitanja koordinata). Nepromenjen otisak (hitaca | zbir | gotovo) se ne upisuje.
 */
export const LIVE_MARK = "live:";

export async function writeRelayShots(competitionId: number, list: RelayShots[]): Promise<void> {
  const withShots = list.filter((s) => s.shots.length > 0);
  if (withShots.length === 0) return;
  const ids = await db
    .select({ id: results.id, shooterId: results.shooterId, disciplineId: results.disciplineId, category: results.category, eventId: results.competitionEventId })
    .from(results)
    .where(and(eq(results.competitionId, competitionId), inArray(results.shooterId, [...new Set(withShots.map((s) => s.shooterId))])));
  const idOf = new Map(ids.map((r) => [`${r.shooterId}|${r.disciplineId}|${r.category}|${r.eventId ?? ""}`, r.id]));

  // Jedan red po rezultatu i fazi (isti INSERT ne sme dvaput isti ključ).
  const rows = new Map<string, ShotRow>();
  for (const s of withShots) {
    const r = idOf.get(`${s.shooterId}|${s.disciplineId}|${s.category}|${s.competitionEventId ?? ""}`);
    if (r != null) rows.set(`${r}|${s.stage}`, { ...shotRow(s.disciplineCode, s.stage, s.shots, s.total, s.done), r, m: 0 });
  }
  // Hici faze (disciplina, kategorija, meč) → oznaka UŽIVO na stranici takmičenja još 15 min od poslednjeg hica
  // (resolved_at; druga partija iste faze je produžava). Upis najviše jednom u minutu po fazi.
  // ponytail: beleška u relay_issues (rešena, admin je ne prikazuje) umesto nove tabele; nova tabela ako zatreba više od vremena.
  const marks = [...new Set(withShots.filter((s) => !s.done).map((s) => `${LIVE_MARK}${s.disciplineId}|${s.category}|${s.competitionEventId ?? ""}|${s.stage}`))];
  if (marks.length) {
    await db.insert(relayIssues).values(marks.map((key) => ({ competitionId, key, message: "Hici faze (oznaka UŽIVO)", resolvedAt: new Date() })))
      .onConflictDoUpdate({
        target: [relayIssues.competitionId, relayIssues.key],
        set: { resolvedAt: sql`now()` },
        setWhere: sql`${relayIssues.resolvedAt} < now() - interval '1 minute'`,
      });
  }
  // Završena faza stoji na CDN-u godinu dana: obriši keš kad se upiše (ili ispravi).
  const done = await upsertShots({ table: sql`result_shots`, id: sql`result_id`, key: sql`result_id`, values: sql`v.r` }, [...rows.values()]);
  if (done.length) await purgeShotsCache(done).catch((e) => console.error("[shots] purge failed", e));
}

export type TeamShots = { teamId: number; member: 1 | 2; disciplineCode: string; stage: ShotStage; shots: LiveShot[]; total: number; done: boolean };

/** Pogoci članova miks timova, uz već upisane redove timova. */
export async function writeTeamShots(list: TeamShots[]): Promise<void> {
  const rows = new Map(list.filter((s) => s.shots.length > 0).map((s): [string, ShotRow] => [`${s.teamId}|${s.member}|${s.stage}`,
    { ...shotRow(s.disciplineCode, s.stage, s.shots, s.total, s.done), r: s.teamId, m: s.member }]));
  const done = await upsertShots({ table: sql`mixed_team_shots`, id: sql`team_id`, key: sql`team_id, member`, values: sql`v.r, v.m` }, [...rows.values()]);
  if (done.length) await purgeTeamShotsCache(done).catch((e) => console.error("[shots] purge failed", e));
}

type ShotRow = { r: number; m: number; stage: ShotStage; shots: Shot[]; key: string; done: boolean };

const shotRow = (disciplineCode: string, stage: ShotStage, shots: LiveShot[], total: number, done: boolean) =>
  ({ stage, done, shots: toShots(disciplineCode, stage, shots), key: `${shots[shots.length - 1].n}|${total}|${done ? 1 : 0}` });

/** Upis u result_shots / mixed_team_shots; vraća id-jeve upisanih završenih faza. */
async function upsertShots({ table, id, key, values }: Record<"table" | "id" | "key" | "values", SQL>, rows: ShotRow[]): Promise<number[]> {
  if (rows.length === 0) return [];
  const written = await db.execute<{ id: number; complete: boolean }>(sql`
    insert into ${table} as t (${key}, stage, shots, live_key, complete, fetched_at)
    select ${values}, v.stage, v.shots, v.key, v.done, now()
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as v(r int, m smallint, stage varchar, shots jsonb, key varchar, done boolean)
    on conflict (${key}, stage) do update set
      -- potpun niz (1..n) menja sačuvani, pa i ispravke; delimičan (poslednji hici) se spaja sa njim
      shots = case when jsonb_array_length(excluded.shots) = (excluded.shots->-1->>'n')::int then excluded.shots else (
        select jsonb_agg(m.v order by m.n) from (
          select distinct on (u.n) u.n, u.v from (
            select (e->>'n')::int n, e v, 0 p from jsonb_array_elements(excluded.shots) e
            union all
            select (e->>'n')::int n, e v, 1 p from jsonb_array_elements(t.shots) e
          ) u order by u.n, u.p
        ) m
      ) end,
      live_key = excluded.live_key, complete = excluded.complete, fetched_at = now()
    where t.live_key is distinct from excluded.live_key
      or jsonb_array_length(excluded.shots) > jsonb_array_length(t.shots) -- isti rezultat, ali stižu i raniji hici
    returning t.${id} as id, complete
  `);
  return [...written].filter((w) => w.complete).map((w) => w.id);
}

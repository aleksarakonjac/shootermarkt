import { sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";

// Hici uživo preko Supabase Realtime, unutar besplatnog tier-a (200 veza, 100 poruka/s, 2M poruka mesečno;
// jedna poruka se računa jednom za slanje i po jednom za svakog gledaoca).
// Ko ne dobije mesto, gleda isto, samo se stranica osvežava na minut.
export const MAX_VIEWERS = 150;
export const MONTHLY_MESSAGES = 1_500_000;
/** Gledalac se javlja na 2 min (hooks/use-live-results); posle ovoga mu mesto pripada drugom. */
const VIEWER_TTL = sql.raw("interval '270 seconds'");
const RELAY_TTL = sql.raw("interval '2 minutes'");
/** Razmak slanja kad niko ne gleda: relay samo pita ima li nekog. */
export const IDLE_MS = 10_000;

/** Koliko često relay šalje hice: najviše ~40 poruka/s ka gledaocima, najbrže na 2 s. */
export function liveInterval(viewers: number): number {
  return viewers === 0 ? IDLE_MS : Math.min(5_000, Math.max(2_000, viewers * 25));
}

export const liveTopic = (competitionId: number, discipline: string) => `live:${competitionId}:${discipline}`;

const month = () => new Date().toISOString().slice(0, 7);

/**
 * Mesto za gledaoca (ili produženje). `active` = relay trenutno šalje ovo takmičenje.
 * Bez discipline (pregled takmičenja) mesto se ne daje.
 */
export async function joinLive(id: string, competitionId: number, discipline: string): Promise<{ active: boolean; ok: boolean }> {
  const [row] = await db.execute<{ active: boolean; ok: boolean }>(sql`
    with a as (select exists(select 1 from relay_live where competition_id = ${competitionId} and seen_at > now() - ${RELAY_TTL}) as active),
    ins as (
      insert into live_viewers (id, competition_id, discipline)
      select ${id}::uuid, ${competitionId}, ${discipline} from a
      where a.active and ${discipline} <> ''
        and (select count(*) from live_viewers where seen_at > now() - ${VIEWER_TTL} and id <> ${id}::uuid) < ${MAX_VIEWERS}
        and coalesce((select messages from live_usage where month = ${month()}), 0) < ${MONTHLY_MESSAGES}
      on conflict (id) do update set seen_at = now(), competition_id = excluded.competition_id, discipline = excluded.discipline
      returning 1
    )
    select a.active, exists(select 1 from ins) as ok from a
  `);
  return { active: row.active, ok: row.ok };
}

export async function leaveLive(id: string): Promise<void> {
  await db.execute(sql`delete from live_viewers where id = ${id}::uuid or seen_at < now() - interval '1 hour'`);
}

export type LiveState = { bibs: Record<string, number>; viewers: Record<string, number>; total: number; overBudget: boolean };

/** Sve što slanje hitaca traži, jednim upitom. null = relay nije skoro poslao rezultate ovog takmičenja. */
export async function liveState(competitionId: number): Promise<LiveState | null> {
  const [row] = await db.execute<{ bibs: Record<string, number>; viewers: Record<string, number> | null; messages: number | null }>(sql`
    select bibs,
      (select jsonb_object_agg(discipline, n) from (
        select discipline, count(*)::int n from live_viewers
        where competition_id = ${competitionId} and seen_at > now() - ${VIEWER_TTL} group by 1) v) as viewers,
      (select messages from live_usage where month = ${month()}) as messages
    from relay_live where competition_id = ${competitionId} and seen_at > now() - ${RELAY_TTL}
  `);
  if (!row) return null;
  const viewers = row.viewers ?? {};
  return {
    bibs: row.bibs, viewers, total: Object.values(viewers).reduce((a, n) => a + n, 0),
    overBudget: (row.messages ?? 0) >= MONTHLY_MESSAGES,
  };
}

/** Relay se javio: pamti ga i dopunjuje startne brojeve. */
export async function touchRelay(competitionId: number, bibs: Map<string, number>): Promise<void> {
  await db.execute(sql`
    insert into relay_live (competition_id, bibs) values (${competitionId}, ${JSON.stringify(Object.fromEntries(bibs))}::jsonb)
    on conflict (competition_id) do update set bibs = relay_live.bibs || excluded.bibs, seen_at = now()
  `);
}

/** Šalje poruku disciplini koju neko gleda i upisuje potrošnju. Nikad ne baca: rezultati u bazi ne zavise od ovoga. */
export async function broadcastLive(competitionId: number, state: LiveState, messages: Array<{ discipline: string; event: "shots" | "refresh"; payload: object }>): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const watched = messages.filter((m) => state.viewers[m.discipline] > 0);
  if (watched.length === 0 || state.overBudget || !url || !key) return;
  try {
    const res = await fetch(`${url}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      // private: pregledači smeju samo da slušaju (RLS politika), pa niko ne može da podmetne rezultat.
      body: JSON.stringify({ messages: watched.map((m) => ({ topic: liveTopic(competitionId, m.discipline), event: m.event, payload: m.payload, private: true })) }),
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const sent = watched.reduce((a, m) => a + 1 + state.viewers[m.discipline], 0);
    await db.execute(sql`
      insert into live_usage (month, messages) values (${month()}, ${sent})
      on conflict (month) do update set messages = live_usage.messages + excluded.messages
    `);
  } catch (e) {
    console.error(`[live] comp ${competitionId} broadcast:`, e);
  }
}

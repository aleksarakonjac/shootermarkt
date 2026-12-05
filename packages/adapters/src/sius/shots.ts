import type { Shot } from "@shootermarkt/db/schema";

const SIUS_API = "https://shootingsportscloud.com:8594/api/v1";

/** Sve što treba za `POST /Athletes/shotgroups` za jednog strelca u jednoj pod-fazi. */
export interface ShotRef {
  eventId: string;
  subEventId: string;
  /** AthletesSeries[0].AthleteIdentifier.RunningId (ne .Identifier). */
  runningId: string;
  shooterGroup: string;
  /** SIUS state pod-faze u trenutku čitanja rang liste ("Finished", "InCompetition"…). */
  state: string;
}

interface RawShot {
  shotId?: string | null;
  shotNumber?: number;
  coordinates?: string | null;
  timeStamp?: string | null;
  score?: string | null;
  scores?: (string | null)[] | null;
  innerTen?: boolean;
}

type RawGroup = { shots?: RawShot[] | null };

export interface SiusShotsResponse {
  type?: string;
  competitionGroups?: RawGroup[] | null;
  stageResults?: { stageName?: string; competitionGroups?: RawGroup[] | null }[] | null;
}

export type ParsedShot = Shot & { id: string | null };

function parseCoords(c: string | null | undefined): { x: number | null; y: number | null } {
  const [xs, ys] = (c ?? "").split("/").map((p) => p?.trim() ?? "");
  const x = Number(xs), y = Number(ys);
  return xs && ys && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : { x: null, y: null };
}

/** "10.6" je decimalni skor, "10" / "10x" ceo prsten (x = inner ten). */
function parseScore(s: RawShot): { s: number; w: number | null; i: boolean } {
  const parts = (s.scores?.length ? s.scores : [s.score ?? "0"]).map((p) => (p ?? "").trim()).filter(Boolean);
  const decText = parts.find((p) => p.includes("."));
  const wholeText = parts.find((p) => !p.includes("."));
  const wholeNum = wholeText !== undefined ? Number(wholeText.replace(/x$/i, "")) : NaN;
  const decimal = decText !== undefined ? Number(decText) : Number.isFinite(wholeNum) ? wholeNum : 0;
  const w = Number.isFinite(wholeNum) ? wholeNum : Number.isFinite(decimal) ? Math.floor(decimal) : null;
  return { s: Number.isFinite(decimal) ? decimal : 0, w, i: Boolean(s.innerTen) || /x$/i.test(wholeText ?? "") };
}

/** SingleStage: grupa = serija; MultiStage (3P): stavovi redom, grupe tekuće kroz sve stavove. */
export function parseShotGroups(resp: SiusShotsResponse): ParsedShot[] {
  const groups = resp.stageResults?.length
    ? resp.stageResults.flatMap((st) => st.competitionGroups ?? [])
    : resp.competitionGroups ?? [];
  let n = 0;
  return groups.flatMap((grp, g) =>
    (grp.shots ?? []).map((raw) => ({
      n: ++n,
      g,
      ...parseScore(raw),
      ...parseCoords(raw.coordinates),
      t: raw.timeStamp ?? null,
      id: raw.shotId ?? null,
    }))
  );
}

/**
 * Spaja pogotke istog strelca iz više pod-faza (25 m precizna + brza; zbirna lista + partija).
 * Isti SIUS shotId se broji jednom; n i g se renumerišu redom kroz delove.
 */
export function mergeShotGroups(parts: ParsedShot[][]): Shot[] {
  const seen = new Set<string>();
  const out: Shot[] = [];
  let gOffset = 0;
  for (const part of parts) {
    const fresh = part.filter((s) => !s.id || !seen.has(s.id));
    fresh.forEach((s) => s.id && seen.add(s.id));
    const groupIds = [...new Set(fresh.map((s) => s.g))];
    for (const { id: _id, ...shot } of fresh) out.push({ ...shot, n: out.length + 1, g: gOffset + groupIds.indexOf(shot.g) });
    gOffset += groupIds.length;
  }
  return out;
}

async function postShotGroups(compUuid: string, ref: ShotRef): Promise<Response> {
  return fetch(`${SIUS_API}/Athletes/shotgroups`, {
    method: "POST",
    headers: { Authorization: "Bearer null", "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      runningCompetitionId: compUuid,
      runningCompetitionEventId: ref.eventId,
      subEventId: ref.subEventId,
      shooterGroup: ref.shooterGroup,
      teamKind: "Individual",
      // API prima niz, ali vraća samo prvog — zato uvek jedan strelac po pozivu.
      athleteRunningIds: [ref.runningId],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
}

/** Pogoci jednog strelca u jednoj pod-fazi; [] kad SIUS nema podatke (4xx, prazno). 1 retry na mrežnu grešku/5xx. */
export async function fetchSiusShots(compUuid: string, ref: ShotRef): Promise<ParsedShot[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await postShotGroups(compUuid, ref);
      if (res.status >= 500 && attempt === 0) continue;
      if (!res.ok) {
        if (res.status >= 500) throw new Error(`SIUS shotgroups → ${res.status}`);
        return [];
      }
      const text = await res.text();
      return text ? parseShotGroups(JSON.parse(text) as SiusShotsResponse) : [];
    } catch (e) {
      if (attempt === 0) continue;
      throw e;
    }
  }
}

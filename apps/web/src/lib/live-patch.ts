import type { QualDetail, Shot } from "@shootermarkt/db/schema";
import { rankLive } from "@/lib/live-rank";

/** Hici jednog strelca uživo, kompaktno (svaki bajt se množi brojem gledalaca): uvek ceo trenutni zbir, pa se propuštena poruka sama ispravi. */
export type LiveTuple = [shooterId: number, total: number, inners: number | null, series: number[], shotNum: number, shots: Array<[n: number, g: number, s: number, w: number | null, x: number | null, y: number | null, i: 0 | 1]>];
export type LivePatch = { total: number; inners: number | null; series: number[]; shotNum: number; shots: Shot[] };
export type LivePatches = ReadonlyMap<number, LivePatch>;

const round = (v: number | null | undefined) => (v == null ? null : Math.round(v * 100) / 100);

export const packShots = (shots: Shot[]): LiveTuple[5] => shots.map((s) => [s.n, s.g, s.s, s.w ?? null, round(s.x), round(s.y), s.i ? 1 : 0]);

export function mergePatches(prev: LivePatches, rows: LiveTuple[]): LivePatches {
  const next = new Map(prev);
  for (const [id, total, inners, series, shotNum, packed] of rows) {
    const old = next.get(id);
    if (old && old.shotNum > shotNum) continue; // stigla ranija poruka
    const shots = new Map((old?.shots ?? []).map((s) => [s.n, s]));
    for (const [n, g, s, w, x, y, i] of packed) shots.set(n, { n, g, s, w, x, y, i: i === 1, t: null } satisfies Shot);
    next.set(id, { total, inners, series, shotNum, shots: [...shots.values()].sort((a, b) => a.n - b.n) });
  }
  return next;
}

type Row = { id: number; shooterId: number; qualTotal: string | null; qualRank: number | null; qualInners: number | null; qualDetail: QualDetail | null; qualRemark: string | null };

const liveOf = (r: Row) => (r.qualDetail && "live" in r.qualDetail ? r.qualDetail.live ?? null : null);

/** Stigao je hitac koji učitana stranica ne može da prikaže: strelca još nema, ili mu je lista bila prerano zvanična. */
export function needsRefresh(groups: Array<{ code: string; categories: Array<{ results: Row[] }> }>, discipline: string | null, patches: LivePatches): boolean {
  if (!discipline || patches.size === 0) return false;
  const rows = groups.filter((g) => g.code === discipline).flatMap((g) => g.categories).flatMap((c) => c.results);
  return [...patches].some(([id, p]) => {
    const mine = rows.filter((r) => r.shooterId === id);
    return mine.length === 0 || mine.some((r) => !liveOf(r) && !r.qualRemark && Number(r.qualTotal ?? 0) < p.total);
  });
}

/** Redovi stranice + hici uživo, sa novim predviđenim plasmanom. Ko je završio (ili je lista zvanična) ne dira se. */
export function applyLive<R extends Row, C extends { results: R[] }, G extends { code: string; categories: C[] }>(groups: G[], discipline: string | null, patches: LivePatches): G[] {
  if (!discipline || patches.size === 0) return groups;
  return groups.map((g) => g.code !== discipline ? g : {
    ...g,
    categories: g.categories.map((c) => {
      let touched = false;
      const results = c.results.map((r) => {
        const p = patches.get(r.shooterId), live = liveOf(r);
        if (!p || !live || p.shotNum <= live.shots) return r;
        touched = true;
        const detail = p.shotNum < live.of ? { series: p.series, live: { shots: p.shotNum, of: live.of } } : { series: p.series };
        return { ...r, qualTotal: p.total.toFixed(1), qualInners: p.inners, qualDetail: detail };
      });
      if (!touched) return c;
      const planned = Math.max(...c.results.map((r) => liveOf(r)?.of ?? 0));
      const ranked = new Map(rankLive(results.map((r) => ({
        id: r.id, rank: null, sortOrder: 0, irm: r.qualRemark, planned, inners: r.qualInners,
        total: r.qualTotal == null ? null : Number(r.qualTotal), shotNum: liveOf(r)?.shots ?? planned,
        series: r.qualDetail && "series" in r.qualDetail ? r.qualDetail.series : [],
      }))).map((r) => [r.id, r.rank]));
      return { ...c, results: results.map((r) => ({ ...r, qualRank: ranked.get(r.id) ?? null })) };
    }),
  });
}

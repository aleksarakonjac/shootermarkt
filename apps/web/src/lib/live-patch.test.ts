import { describe, expect, it } from "vitest";
import { applyLive, applyLiveMixed, mergePatches, mixedAsRows, needsRefresh, packShots, type LiveTuple } from "./live-patch";
import { liveInterval, MAX_VIEWERS } from "./live-viewers";

const row = (id: number, total: string, shots: number | null) => ({
  id, shooterId: id * 10, qualTotal: total, qualRank: id, qualInners: 0, qualRemark: null,
  qualDetail: { series: [Number(total)], ...(shots ? { live: { shots, of: 60 } } : {}) },
});
const groups = [{ code: "ARW", categories: [{ results: [row(1, "100.0", 10), row(2, "99.0", 10), row(3, "620.0", null)] }] }, { code: "ARM", categories: [{ results: [row(9, "90.0", 10)] }] }];
const hit = (id: number, total: number, n: number): LiveTuple => [id, total, 3, [total], n, packShots([{ n, g: 0, s: 10.5, w: 10, x: 1.2345, y: 0, i: true, t: null }])];

describe("live patch", () => {
  it("applies newer shots, reranks, leaves finished and other disciplines alone", () => {
    const out = applyLive(groups, "ARW", mergePatches(new Map(), [hit(20, 120, 11), hit(30, 1, 5), hit(10, 90, 9)]));
    const [a, b, c] = out[0].categories[0].results;
    expect([a.qualTotal, b.qualTotal, c.qualTotal]).toEqual(["100.0", "120.0", "620.0"]);
    expect(b.qualDetail).toEqual({ series: [120], live: { shots: 11, of: 60 } });
    expect([a.qualRank, b.qualRank]).toEqual([3, 1]);
    expect(out[1]).toBe(groups[1]);
  });
  it("last shot ends the live marker; out-of-order messages and repeated shots are ignored", () => {
    let p = mergePatches(new Map(), [hit(10, 600, 60)]);
    p = mergePatches(p, [hit(10, 590, 59), hit(10, 600, 60)]);
    expect(p.get(10)).toMatchObject({ shotNum: 60, shots: [{ n: 60, x: 1.23 }] });
    expect(applyLive(groups, "ARW", p)[0].categories[0].results[0].qualDetail).toEqual({ series: [600] });
  });
  it("asks for a refresh only for shots the loaded page cannot show", () => {
    const need = (t: LiveTuple) => needsRefresh(groups, "ARW", mergePatches(new Map(), [t]));
    expect([need(hit(10, 110, 11)), need(hit(30, 620, 60)), need(hit(30, 630, 60)), need(hit(77, 10, 1))]).toEqual([false, false, true, true]);
  });
  it("stays under the Supabase free limit of 100 messages/s", () => {
    for (let v = 1; v <= MAX_VIEWERS; v++) expect((v + 1) / (liveInterval(v) / 1000)).toBeLessThan(50);
  });
});

describe("live patch, mixed team", () => {
  const d = (total: number, shots: number | null) => ({ series: [total], inners: 1, total, ...(shots != null ? { live: { shots, of: 30 } } : {}) });
  const team = (id: number, a: ReturnType<typeof d>, b: ReturnType<typeof d>) => ({
    id, shooter1Id: id * 10, shooter2Id: id * 10 + 1, shooter1Detail: a, shooter2Detail: b, qualTotal: String(a.total + b.total), qualRank: id, qualInners: 2, qualRemark: null,
  });
  const mixed = [{ code: "APMT", teams: [team(1, d(95, 10), d(95, 10)), team(2, d(90, 10), d(280, null))] }];

  it("adds a member's shots to the team and reranks; a finished member is left alone", () => {
    const [a, b] = applyLiveMixed(mixed, "APMT", mergePatches(new Map(), [hit(20, 280, 30), hit(21, 999, 30)]))[0].teams;
    expect([b.qualTotal, b.shooter1Detail.live, b.shooter2Detail.total, b.qualInners]).toEqual(["560.0", undefined, 280, 4]);
    expect([a.qualRank, b.qualRank]).toEqual([1, 2]); // predicted: 95 per 10 shots beats 93.3
  });
  it("asks for a refresh only for a shooter in no team", () => {
    const need = (t: LiveTuple) => needsRefresh(mixedAsRows(mixed), "APMT", mergePatches(new Map(), [t]));
    expect([need(hit(20, 100, 11)), need(hit(21, 280, 30)), need(hit(77, 10, 1))]).toEqual([false, false, true]);
  });
});

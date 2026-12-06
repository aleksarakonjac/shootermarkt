import { describe, expect, it } from "vitest";
import type { SiusLiveData, SiusLiveResult } from "@shootermarkt/adapters/sius/public-adapter";
import { matchEventName } from "@/lib/match-name";
import { liveKey, planShotTargets, runUntil, shotEventCodes, stagesToFetch, type ResultCandidate } from "./shots-sync";

const ref = (state = "Finished") => ({ eventId: "e", subEventId: "q", runningId: "run-1", shooterGroup: "Regulars", state });

const siusRow = (over: Partial<SiusLiveResult> = {}): SiusLiveResult => ({
  rank: 1, displayName: "PETROVIC Ana", firstName: "Ana", lastName: "PETROVIC", nation: "SRB", total: 630, inners: null,
  series: [105, 105, 105, 105, 105, 105], siusAthleteId: "SHSRBW01012000", qualified: false, remark: null,
  penalty: null, shootOff: null, record: null, shotRefs: [ref()], ...over,
});

const candidate = (over: Partial<ResultCandidate> = {}): ResultCandidate => ({
  resultId: 10, shooterId: 1, disciplineCode: "ARW", category: "senior", competitionEventName: null,
  firstName: "Ana", lastName: "Petrovic", nationality: "SRB", issfId: "SHSRBW01012000", ...over,
});

const data = (over: Partial<SiusLiveData> = {}): SiusLiveData => ({ qual: [siusRow()], elim: [], final: [], ...over });

describe("planShotTargets", () => {
  it("links a qualification row to the result of the same ISSF athlete", () => {
    expect(planShotTargets(new Map([["ARW", data()]]), [candidate()])).toEqual([
      { resultId: 10, stage: "qual", refs: [ref()], liveKey: liveKey(siusRow()), finished: true },
    ]);
  });

  it("puts second-day shots on the second match, not the first", () => {
    const day2 = matchEventName(2, "2026-11-02");
    const targets = planShotTargets(
      new Map([["ARW#2", data({ match: 2, matchCount: 2, date: "2026-11-02" })]]),
      [candidate({ resultId: 10, competitionEventName: matchEventName(1, "2026-11-01") }), candidate({ resultId: 11, competitionEventName: day2 })],
    );
    expect(targets.map((t) => t.resultId)).toEqual([11]);
  });

  it("skips a row it cannot pin to one shooter", () => {
    const targets = planShotTargets(
      new Map([["ARW", data({ qual: [siusRow({ siusAthleteId: null })] })]]),
      [candidate({ resultId: 10, shooterId: 1, issfId: null }), candidate({ resultId: 11, shooterId: 2, issfId: null })],
    );
    expect(targets).toEqual([]);
  });

  it("never gives senior shots to a junior result", () => {
    expect(planShotTargets(new Map([["ARW", data()]]), [candidate({ category: "junior" })])).toEqual([]);
  });

  it("gives junior-list shots to the junior result", () => {
    const targets = planShotTargets(new Map([["ARWJ", data()]]), [candidate({ category: "junior" })]);
    expect(targets.map((t) => t.resultId)).toEqual([10]);
  });

  it("matches a shooter whose nation SIUS lists differently, by name alone", () => {
    const row = siusRow({ siusAthleteId: null, nation: "ARU" });
    const targets = planShotTargets(new Map([["ARW", data({ qual: [row] })]]), [candidate({ issfId: null, nationality: "CUW" })]);
    expect(targets.map((t) => t.resultId)).toEqual([10]);
  });

  it("does not match by name alone when two shooters of that name are in the list", () => {
    const row = siusRow({ siusAthleteId: null, nation: "ARU" });
    const targets = planShotTargets(new Map([["ARW", data({ qual: [row] })]]), [
      candidate({ resultId: 10, shooterId: 1, issfId: null, nationality: "CUW" }),
      candidate({ resultId: 11, shooterId: 2, issfId: null, nationality: "NED" }),
    ]);
    expect(targets).toEqual([]);
  });

  it("prefers the ranked row when SIUS also lists the shooter unranked", () => {
    const ranked = siusRow({ total: 567, shotRefs: [{ ...ref(), subEventId: "ranked" }] });
    const unranked = siusRow({ rank: null, total: 0, siusAthleteId: "SHSRBW01012000", shotRefs: [{ ...ref(), subEventId: "unranked" }] });
    const targets = planShotTargets(new Map([["ARW", data({ qual: [unranked, ranked] })]]), [candidate()]);
    expect(targets.map((t) => t.refs[0].subEventId)).toEqual(["ranked"]);
  });

  it("marks a stage still being shot as not finished", () => {
    const live = data({ qual: [siusRow({ shotRefs: [ref("InCompetition")] })] });
    expect(planShotTargets(new Map([["ARW", live]]), [candidate()]).map((t) => t.finished)).toEqual([false]);
  });

  it("ignores relay rows that carry no shot refs", () => {
    expect(planShotTargets(new Map([["ARW", data({ qual: [siusRow({ shotRefs: undefined })] })]]), [candidate()])).toEqual([]);
  });

  it("maps finals and elimination rounds to their own stage", () => {
    const targets = planShotTargets(new Map([["ARW", data({ qual: [], final: [siusRow()], elim: [{ round: 1, results: [siusRow()] }] })]]), [candidate()]);
    expect(targets.map((t) => t.stage).sort()).toEqual(["elim", "final"]);
  });

  it("keeps a split qualification unfinished until every part is done", () => {
    const targets = planShotTargets(new Map([["SPW", data({ qualComplete: false })]]), [candidate({ disciplineCode: "SPW" })]);
    expect(targets.map((t) => t.finished)).toEqual([false]);
  });

  it("targets a U18 result once when SIUS publishes it under two codes", () => {
    const targets = planShotTargets(
      new Map([["10ARU18W", data()], ["ARWJ", data()]]),
      [candidate({ category: "mladji_junior" })],
    );
    expect(targets).toHaveLength(1);
  });
});

describe("runUntil", () => {
  it("starts no new work after the deadline", async () => {
    const started: number[] = [];
    const deadline = Date.now() + 30;
    await runUntil([1, 2, 3, 4, 5, 6], 2, deadline, async (n) => { started.push(n); await new Promise((r) => setTimeout(r, 20)); });
    expect(started.length).toBeLessThan(6);
    expect(started.length).toBeGreaterThan(0);
  });
});

describe("liveKey", () => {
  it("changes when a shot adds to the score, and stays put otherwise", () => {
    const before = siusRow({ total: 312.4, series: [104.1, 104.2, 104.1] });
    expect(liveKey(before)).toBe(liveKey(siusRow({ total: 312.4, series: [104.1, 104.2, 104.1] })));
    expect(liveKey(before)).not.toBe(liveKey(siusRow({ total: 322.9, series: [104.1, 104.2, 104.1, 10.5] })));
  });
});

describe("stagesToFetch", () => {
  const t = (over: Partial<{ resultId: number; stage: "qual" | "final"; finished: boolean; liveKey: string }> = {}) =>
    ({ resultId: 1, stage: "qual" as const, finished: true, liveKey: "630|105|", refs: [], ...over });

  it("fetches finished stages that are not complete yet, and skips complete ones", () => {
    const have = new Map([["2|qual", { liveKey: "630|105|", complete: true }]]);
    expect(stagesToFetch([t(), t({ resultId: 2 }), t({ resultId: 3, finished: false })], have, false).map((x) => x.resultId)).toEqual([1]);
  });

  it("fetches a complete stage again when SIUS corrected it after the end", () => {
    const have = new Map([["1|qual", { liveKey: "629|105|", complete: true }]]);
    expect(stagesToFetch([t()], have, false)).toHaveLength(1);
  });
});

describe("shotEventCodes", () => {
  it("maps ESC Solo results to the SIUS solo events", () => {
    expect(shotEventCodes("SOLOARM", "senior")).toEqual(["ARM-ECH-SOLO"]);
    expect(shotEventCodes("SOLOAPW", "junior")).toEqual(["APWJ-ECH-SOLO"]);
    expect(shotEventCodes("ARW", "junior")).toEqual(["ARWJ"]);
  });

  it("plans solo shots like any other event", () => {
    const targets = planShotTargets(new Map([["ARM-ECH-SOLO", data()]]), [candidate({ disciplineCode: "SOLOARM" })]);
    expect(targets.map((t) => t.resultId)).toEqual([10]);
  });
});

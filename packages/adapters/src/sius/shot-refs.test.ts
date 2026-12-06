import { afterEach, describe, expect, it, vi } from "vitest";
import { dedupeQualRows, fetchLiveSiusResults, type SiusLiveResult } from "./public-adapter";

afterEach(() => vi.unstubAllGlobals());

const row = (sub: string, series: number[]): SiusLiveResult => ({
  rank: 1, displayName: "PETROVIC Ana", firstName: "Ana", lastName: "PETROVIC", nation: "SRB", total: series.reduce((a, b) => a + b, 0),
  inners: null, series, siusAthleteId: "SHSRBW01012000", qualified: false, remark: null, penalty: null, shootOff: null, record: null,
  shotRefs: [{ eventId: "e", subEventId: sub, runningId: "run-1", shooterGroup: "Regulars", state: "Finished" }],
});

describe("shot refs", () => {
  it("keeps every sub-event of a shooter split across two qualification lists", () => {
    const [kept] = dedupeQualRows([row("sub-A", [97, 98, 96]), row("sub-B", [97, 98, 96, 99, 100, 98])]);
    expect(kept.shotRefs?.map((r) => r.subEventId)).toEqual(["sub-A", "sub-B"]);
  });

  it("points each SIUS row at the athlete's RunningId, sub-event, group and state", async () => {
    const SERIES = { "Series-Individual": [{
      Rank: { DisplayText: "1" }, DisplayName: "PETROVIC Ana", Nation: "SRB",
      AthletesSeries: [{ TotalScore: 630.1, Series: [], AthleteIdentifier: { Identifier: "SHSRBW01012000", RunningId: "run-1" } }],
    }] };
    const SUBEVENTS = [{ RunningId: "q", Name: "Qualification", State: "Finished", Hidden: false }];
    const EVENTS = [{ RunningId: "e", State: "Finished", Startdate: "2026-11-14T07:25:00+00:00", CompetitionEventType: { EventCode: "ARWJ", Name: "10m AIR RIFLE WOMEN JUNIOR" } }];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const body = url.includes("/subevents") ? SUBEVENTS : url.includes("/series") ? SERIES : EVENTS;
      return { ok: true, status: 200, json: async () => body };
    }));
    const [r] = (await fetchLiveSiusResults("c", ["ARWJ"])).get("ARWJ")!.qual;
    expect(r.shotRefs).toEqual([{ eventId: "e", subEventId: "q", runningId: "run-1", shooterGroup: "Junior", state: "Finished" }]);
  });

  it("flags a qualification whose second part has not started yet", async () => {
    const SERIES = { "Series-Individual": [{
      Rank: { DisplayText: "1" }, DisplayName: "PETROVIC Ana", Nation: "SRB",
      AthletesSeries: [{ TotalScore: 290, Series: [], AthleteIdentifier: { Identifier: "SHSRBW01012000", RunningId: "run-1" } }],
    }] };
    const SUBEVENTS = [
      { RunningId: "p", Name: "Qualification Precision", State: "Finished", Hidden: false },
      { RunningId: "r", Name: "Qualification Rapid", State: "Planned", Hidden: false },
    ];
    const EVENTS = [{ RunningId: "e", State: "InCompetition", Startdate: "2026-11-14T07:25:00+00:00", CompetitionEventType: { EventCode: "SPW", Name: "25m PISTOL WOMEN" } }];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const body = url.includes("/subevents") ? SUBEVENTS : url.includes("/series") ? SERIES : EVENTS;
      return { ok: true, status: 200, json: async () => body };
    }));
    expect((await fetchLiveSiusResults("c", ["SPW"])).get("SPW")!.qualComplete).toBe(false);
  });

  it("reads ESC Solo parts as one qualification and both medal matches as the final", async () => {
    const athlete = (run: string, name: string) => ({
      Rank: { DisplayText: "1" }, DisplayName: name, Nation: "SRB",
      AthletesSeries: [{ TotalScore: 300, Series: [], AthleteIdentifier: { Identifier: `SH${run}`, RunningId: run } }],
    });
    const BY_SUB: Record<string, unknown> = {
      p1: { "Series-Individual": [athlete("a", "PETROVIC Ana"), athlete("b", "JOVIC Mina")] },
      p2: { "Series-Individual": [athlete("a", "PETROVIC Ana")] },
      gold: { "Series-Individual": [athlete("a", "PETROVIC Ana")] },
      bronze: { "Series-Individual": [athlete("b", "JOVIC Mina")] },
    };
    const SUBEVENTS = [
      { RunningId: "p1", Name: "Qualification Part 1", State: "Finished", Hidden: false },
      { RunningId: "p2", Name: "Qualification Part 2", State: "Finished", Hidden: false },
      { RunningId: "gold", Name: "Gold Medal Match", State: "Finished", Hidden: false },
      { RunningId: "bronze", Name: "Bronze Medal Match", State: "Finished", Hidden: false },
    ];
    const EVENTS = [{ RunningId: "e", State: "Finished", Startdate: "2026-08-01T07:00:00+00:00", CompetitionEventType: { EventCode: "ARM-ECH-SOLO", Name: "SOLO" } }];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const sub = url.match(/subEventId=([^&]+)/)?.[1];
      const body = url.includes("/subevents") ? SUBEVENTS : sub ? BY_SUB[sub] : EVENTS;
      return { ok: true, status: 200, json: async () => body };
    }));
    const d = (await fetchLiveSiusResults("c", ["ARM-ECH-SOLO"])).get("ARM-ECH-SOLO")!;
    expect(d.qual.find((r) => r.lastName === "PETROVIC")?.shotRefs?.map((r) => r.subEventId)).toEqual(["p1", "p2"]);
    expect(d.final.map((r) => [r.lastName, r.shotRefs?.[0].subEventId])).toEqual([["PETROVIC", "gold"], ["JOVIC", "bronze"]]);
  });
});

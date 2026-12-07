import { describe, expect, it } from "vitest";
import type { LiveUnit } from "@shootermarkt/sius-relay/odf";
import { relayCategory, relaySlots, relayToSiusData } from "./relay";

const row = (over: Partial<LiveUnit["rows"][number]> = {}): LiveUnit["rows"][number] => ({
  rank: 1, sortOrder: 1, bib: "101", firstName: "Marko", lastName: "Testović", organisation: "SRB", birthYear: null, gender: "M", firingPoint: "1",
  total: 577, inners: 18, series: [97, 96, 95, 96, 97, 96], seriesNum: null, shotNum: 60, qualMark: "Q", irm: null, eliminated: false,
  ...over,
});
const unit = (over: Partial<LiveUnit>): LiveUnit => ({
  competitionCode: "C", unitCode: "U", version: 3, status: "LIVE", discipline: "APM", phase: "qual",
  eventName: "10m AIR PISTOL MEN", group: "Regulars", generatedAt: null, rows: [row()], ...over,
});

describe("relayToSiusData", () => {
  it("maps qual and final units to SIUS event codes, age groups to their youth events", () => {
    const data = relayToSiusData([
      unit({ unitCode: "Q" }),
      unit({ unitCode: "F", phase: "final", rows: [row({ total: 241.3, inners: null })] }),
      unit({ unitCode: "J", discipline: "ARW", group: "U21" }),
      unit({ unitCode: "Y", discipline: "ARW", group: "U18" }),
      unit({ unitCode: "K", discipline: "ARM", group: "U16" }),
      unit({ unitCode: "?", discipline: "ARM", group: "Veterani" }), // unknown group: skipped, never senior
    ]);
    expect([...data.keys()].sort()).toEqual(["10ARU16M", "10ARU18W", "APM", "ARWJ"]);
    const apm = data.get("APM")!;
    expect(apm.qual[0]).toMatchObject({ rank: 1, total: 577, inners: 18, qualified: true, lastName: "Testović", nation: "SRB" });
    expect(apm.final[0].total).toBe(241.3);
  });

  it("skips start lists, unknown disciplines and shooters with no score yet; DNS loses its rank", () => {
    const data = relayToSiusData([
      unit({ unitCode: "S", status: "START_LIST" }),
      unit({ unitCode: "X", discipline: null }),
      unit({ rows: [row({ total: null }), row({ rank: 5, total: 0, irm: "DNS", qualMark: null })] }),
    ]);
    expect(data.get("APM")!.qual).toEqual([expect.objectContaining({ rank: null, remark: "DNS", qualified: false })]);
  });

  it("category from the SiusRank shooter group; only a NOC counts as nation (domestic Organisation may be a club)", () => {
    expect(relayCategory("Regulars", "10m AIR RIFLE MEN")).toBe("senior");
    expect(relayCategory(null, "10m Air Pistol Junior Men")).toBe("junior");
    expect(relayCategory("U21")).toBe("junior");
    expect(relayCategory("U18")).toBe("mladji_junior");
    expect(relayCategory("u16")).toBe("kadet");
    expect(relayCategory("Veterani")).toBeNull();
    const data = relayToSiusData([unit({ rows: [row({ organisation: "SK Pančevo 1813", birthYear: 2004 })] })]);
    expect(data.get("APM")!.qual[0]).toMatchObject({ nation: "", birthYear: 2004 });
  });

  it("relaySlots: one slot per discipline/category/phase, finished once results are official", () => {
    const at = new Date("2026-12-12T10:00:00Z");
    const slots = relaySlots(7, [
      { payload: unit({ unitCode: "Q", status: "OFFICIAL" }), receivedAt: at },
      { payload: unit({ unitCode: "F", phase: "final", status: "LIVE" }), receivedAt: at },
      { payload: unit({ unitCode: "S", discipline: "ARM", status: "START_LIST" }), receivedAt: at },
      { payload: unit({ unitCode: "X", discipline: "ARW" }), receivedAt: at }, // nema u disciplines
      { payload: unit({ unitCode: "G", discipline: "ARM", group: "Veterani" }), receivedAt: at }, // nepoznata grupa
    ], new Map([["APM", 3], ["ARM", 1]]));
    expect(slots).toEqual([
      expect.objectContaining({ competitionId: 7, disciplineId: 3, stage: "qual", category: "senior", endTime: at }),
      expect.objectContaining({ disciplineId: 3, stage: "final", endTime: null }),
    ]);
  });
});

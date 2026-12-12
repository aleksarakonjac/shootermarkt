import { describe, expect, it } from "vitest";
import type { LiveUnit } from "@shootermarkt/sius-relay/odf";
import { readFileSync } from "node:fs";
import { parseResult } from "@shootermarkt/sius-relay/odf";
import { ageGroupsOnly, byEntryGroups, groupFromBirthYear, mergeLive, MQTT_MAX_ROWS, mqttUnits, relayCategory, relaySlots, relayTeams, relayToSiusData, sdLaneRows, startListUnits, youthGroup } from "./relay";
import { rankLive } from "./live-rank";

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
      unit({ status: "OFFICIAL", rows: [row({ total: null }), row({ rank: 5, total: 0, irm: "DNS", qualMark: null })] }),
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

describe("MQTT + ODF", () => {
  const lane = (bib: string, shotNum: number, total: number | null, over: Partial<LiveUnit["rows"][number]> = {}) => ({
    key: "ARW|qual", exerciseId: "x", eventName: "10m AIR RIFLE WOMEN",
    row: row({ bib, shotNum, total, rank: 1, qualMark: null, inners: 1, series: [], ...over }),
  });
  const arw = (group: string, rows: LiveUnit["rows"], over: Partial<LiveUnit> = {}) =>
    unit({ unitCode: `ARW|qual|${group}`, discipline: "ARW", eventName: "10m AIR RIFLE WOMEN", group, rows, ...over });

  it("rankLive: strong two series beat a finished average match; finished order stays literal; no score = no rank", () => {
    const r = (bib: string, shotNum: number, total: number | null, over = {}) => row({ bib, shotNum, total, qualMark: null, series: [], planned: 60, ...over });
    const out = rankLive([
      r("done618", 60, 618), r("done632", 60, 632), r("two", 20, 211), r("lucky", 1, 10.9), r("idle", 0, 0), r("dns", 0, 0, { irm: "DNS" }),
      ...[616, 615, 614].map((t) => r(`d${t}`, 60, t)),
    ]);
    const rank = Object.fromEntries(out.map((x) => [x.bib, x.rank]));
    expect(rank["done632"]).toBe(1); // 2 serije po 105.5 ne prestižu 632
    expect(rank["two"]).toBe(2); // a prestižu 618 (prosek serije 103)
    expect(rank["two"]).toBeLessThan(rank["lucky"]!); // jedan hitac 10.9 ne vodi
    expect([rank["done618"]! < rank["d616"]!, rank["d616"]! < rank["d615"]!]).toEqual([true, true]);
    expect([rank["idle"], rank["dns"], out.find((x) => x.bib === "idle")!.total]).toEqual([null, null, null]);
    // svi završili: običan rang
    expect(rankLive([r("a", 60, 600), r("b", 60, 601)]).map((x) => x.bib)).toEqual(["b", "a"]);
  });

  it("live marker only while shooting, gone once official", () => {
    const rows = rankLive([row({ bib: "1", shotNum: 20, total: 200, qualMark: null })]);
    expect(relayToSiusData([unit({ rows })]).get("APM")!.qual[0].live).toEqual({ shots: 20, of: 60 });
    expect(relayToSiusData([unit({ rows, status: "OFFICIAL" })]).get("APM")!.qual[0].live).toBeUndefined();
  });

  it("group from the entry list when ODF never sent the shooter; same category joins the ODF list; ODF wins", () => {
    const start = unit({ unitCode: "start|", status: "START_LIST", discipline: null, phase: null, rows: [
      row({ bib: "1", group: "JUNIORI", birthYear: 2007 }), row({ bib: "2", group: "U16" }), row({ bib: "3", group: "U16" })] });
    const [mqtt] = mqttUnits([lane("1", 10, 100), lane("2", 10, 99), lane("3", 10, 98)], new Map());
    const { units, unplaced } = mergeLive([arw("U21", [row({ bib: "9", shotNum: 5, total: 50 })]), arw("U18", [row({ bib: "3", shotNum: 5, total: 50 })])], mqtt, start);
    expect(unplaced).toEqual([]);
    expect(Object.fromEntries(units.map((u) => [u.group, u.rows.map((r) => r.bib).sort()]))).toEqual({ U21: ["1", "9"], U18: ["3"], U16: ["2"] });
    expect(units.find((u) => u.group === "U21")!.rows.find((r) => r.bib === "1")!.birthYear).toBe(2007);
  });

  it("a list approved mid-match stays live until the shooting stops; a DNF does not reopen it", () => {
    const list = (over: Partial<LiveUnit["rows"][number]>) => [arw("U16", [row({ bib: "1", shotNum: 20, total: 200, ...over }), row({ bib: "2", shotNum: 60, total: 600 })], { status: "OFFICIAL" })];
    const [mqtt] = mqttUnits([lane("1", 30, 300), lane("2", 60, 600)], new Map());
    const [open] = mergeLive(list({}), mqtt).units;
    expect([open.status, open.rows.find((r) => r.bib === "1")!.total]).toEqual(["LIVE", 300]);
    for (const final of [list({ irm: "DNF" }), list({ shotNum: 30, total: 300 })]) expect(mergeLive(final, mqtt).units[0].status).toBe("OFFICIAL");
    expect(mergeLive(list({ shotNum: null, total: null }), mqtt).units[0].status).toBe("LIVE"); // sledeća smena
  });

  it("a shooter without a group is placed once one is assigned, even with no new shots", () => {
    const [stored] = mqttUnits([lane("7", 60, 600)], new Map());
    const [again] = mqttUnits([], new Map([[stored.unitCode, stored]]), [stored.unitCode]);
    expect(again.version).toBe(stored.version);
    expect(mergeLive([], again).unplaced.map((r) => r.bib)).toEqual(["7"]);
    const { units, unplaced } = mergeLive([], again, unit({ unitCode: "start|", status: "START_LIST", rows: [row({ bib: "7", group: "U18" })] }));
    expect([unplaced.length, units[0].group, units[0].rows[0].bib]).toEqual([0, "U18", "7"]);
  });

  it("mqttUnits caps stored rows but keeps updating known shooters", () => {
    const many = Array.from({ length: MQTT_MAX_ROWS + 5 }, (_, i) => lane(String(i), 1, 10));
    const [u] = mqttUnits([...many, lane("0", 2, 20)], new Map());
    expect([u.rows.length, u.rows[0].total]).toEqual([MQTT_MAX_ROWS, 20]);
  });

  it("mqttUnits keeps earlier relays, newer shot count wins, resolved group survives, version tracks content", () => {
    const [first] = mqttUnits([lane("1", 10, 100), lane("2", 10, 99)], new Map());
    expect(first.unitCode).toBe("mqtt|ARW|qual");
    first.rows[0].group = "U16";
    const [next] = mqttUnits([lane("1", 20, 205), lane("1", 15, 150)], new Map([[first.unitCode, first]]));
    expect(next.rows.map((r) => [r.bib, r.shotNum, r.group])).toEqual([["1", 20, "U16"], ["2", 10, undefined]]);
    const [fixed] = mqttUnits([lane("1", 20, 204.9)], new Map([[next.unitCode, next]]));
    expect(fixed.version).not.toBe(next.version); // shot corrected, same count
  });

  it("mergeLive: shooter placed by ODF membership or birth-year group, never guessed; official lists untouched", () => {
    const odf = [
      arw("Regulars", []),
      arw("U16", [row({ bib: "1", shotNum: 10, total: 100, rank: 1 })]),
      arw("U21", [row({ bib: "9", shotNum: 60, total: 600 })], { status: "OFFICIAL" }),
    ];
    const [mqtt] = mqttUnits([
      lane("1", 20, 200), // in open U16 list, MQTT newer
      lane("2", 30, 310, { group: "U16" }), // not in any list, group from birth year
      lane("3", 30, 320, { group: "U18" }), // group nobody opened → new list
      lane("4", 30, 330), // unknown group → not placed
      lane("5", 0, null, { group: "U16" }), // sighters
      lane("9", 50, 500), // official U21 list wins
    ], new Map());
    const { units, unplaced } = mergeLive(odf, mqtt);
    const g = (name: string) => units.find((u) => u.group === name)!;
    expect(g("U16").rows.map((r) => [r.bib, r.total, r.rank])).toEqual([["2", 310, 1], ["1", 200, 2]]);
    expect(g("U18")).toMatchObject({ unitCode: "ARW|qual|U18", status: "LIVE", rows: [{ bib: "3", rank: 1 }] });
    expect(g("U21").rows).toEqual(odf[2].rows);
    expect(g("Regulars").rows).toEqual([]);
    expect(unplaced.map((r) => r.bib)).toEqual(["4"]);
    expect(g("U16").rows.every((r) => !("group" in r))).toBe(true);
  });

  it("ODF row with the same or more shots wins over MQTT; ODF qualification mark is kept", () => {
    const odf = [arw("Regulars", [row({ bib: "1", shotNum: 60, total: 600, qualMark: "Q" }), row({ bib: "2", shotNum: 50, total: 500, qualMark: null })])];
    const [mqtt] = mqttUnits([lane("1", 60, 599), lane("2", 60, 601)], new Map());
    const rows = mergeLive(odf, mqtt).units[0].rows;
    expect(rows.map((r) => [r.bib, r.total, r.rank, r.qualMark])).toEqual([["2", 601, 1, null], ["1", 600, 2, "Q"]]);
  });

  it("birth-year groups only when every shooter sits in an age group (empty Regulars)", () => {
    expect(ageGroupsOnly([arw("Regulars", []), arw("U16", [row()])])).toBe(true);
    expect(ageGroupsOnly([arw("Regulars", [row()]), arw("U21", [row()])])).toBe(false);
    expect(ageGroupsOnly([arw("U16", [row()])])).toBe(false); // Regulars not seen yet: unknown
    expect([2011, 2009, 2006, 2000, null].map((y) => groupFromBirthYear(y, 2026))).toEqual(["U16", "U18", "U21", "?", "?"]);
  });

  it("empty lists never become results or slots", () => {
    expect(relayToSiusData([arw("Regulars", [])]).size).toBe(0);
    expect(relaySlots(1, [{ payload: arw("Regulars", []), receivedAt: new Date() }], new Map([["ARW", 2]]))).toEqual([]);
  });
});

describe("mixed team", () => {
  const member = (bib: string, total: number, shots: number) => row({ bib, total, inners: 1, shotNum: shots, planned: 30, series: [total], qualMark: null, rank: null });
  const team = (a: LiveUnit["rows"][number], b: LiveUnit["rows"][number], over: Partial<LiveUnit["rows"][number]> = {}) =>
    row({ bib: null, firstName: null, lastName: "", total: a.total! + b.total!, inners: 2, shotNum: a.shotNum! + b.shotNum!, planned: 60, qualMark: null, members: [a, b], ...over });
  const mixed = (over: Partial<LiveUnit>) => unit({ discipline: "APMT", eventName: "10m AIR PISTOL MIXED TEAM", ...over });

  it("MQTT shots raise the team total and the predicted rank; a member in no team is unplaced", () => {
    const odf = mixed({ rows: [team(member("1", 90, 10), member("2", 90, 10)), team(member("3", 91, 10), member("4", 91, 10))] });
    const mqtt = mixed({ unitCode: "mqtt|APMT|qual", group: null, rows: [member("1", 188, 20), member("9", 80, 10), member("3", 80, 9)] });
    const { units, unplaced } = mergeLive([odf], mqtt);
    expect(unplaced.map((r) => r.bib)).toEqual(["9"]);
    expect(units[0].rows.map((r) => [r.members![0].bib, r.rank, r.total, r.shotNum])).toEqual([["1", 1, 278, 30], ["3", 2, 182, 20]]);
    expect(mergeLive([mixed({ status: "OFFICIAL", rows: odf.rows.map((r) => ({ ...r, members: r.members!.map((m) => ({ ...m, shotNum: 30 })) })) })], mqtt).units[0].status).toBe("OFFICIAL");
    const [a, b] = relayTeams(units).get("APMT|senior")!.qual;
    expect(a).toMatchObject({ rank: 1, total: 278, nocCode: "SRB", athletes: [{ total: 188, live: { shots: 20, of: 30 } }, { total: 90, live: { shots: 10, of: 30 } }] });
    expect(b.rank).toBe(2);
    expect(relayToSiusData(units).size).toBe(0); // never individual results
  });

  it("final: real list maps to teams; a final that has not started is not written", () => {
    const f = parseResult(readFileSync(`${__dirname}/../../../sius-relay/src/fixtures/siusrank-apmt-team-final-official.odf.xml`, "utf8"))!;
    const { final } = relayTeams([f]).get("APMT|senior")!;
    expect(final.map((t) => [t.rank, t.total, t.nocCode, t.clubName, t.finalLive])).toEqual([[1, 476.3, "MDA", null, undefined], [3, 395.4, "SRB", "Testko Testić", undefined], [4, 335.4, "AIN", null, undefined]]);
    const start = { ...f, status: "LIVE", rows: f.rows.map((r) => ({ ...r, total: 0, shotNum: 0 })) };
    expect(relayTeams([start]).get("APMT|senior")!.final).toEqual([]);
    expect(relayToSiusData([unit({ phase: "final", rows: [row({ total: 0, shotNum: 0 })] })]).get("APM")!.final).toEqual([]);
    expect(relayToSiusData([unit({ phase: "final" })]).get("APM")!.final[0].finalLive).toBe(true);
  });

  it("a final or mixed event in Regulars takes the youth group of its shooters", () => {
    const f = unit({ phase: "final", rows: [row({ bib: "1" }), row({ bib: "2" })] });
    expect(youthGroup(f, new Map([["1", ["U18"]], ["2", ["U18", "U21"]]]))).toBe("U18");
    expect(youthGroup(f, new Map([["1", ["U18"]], ["2", ["U18", "Regulars"]]]))).toBe("Regulars");
    expect(youthGroup(f, new Map())).toBe("Regulars");
    expect(youthGroup(mixed({ rows: [team(member("1", 90, 10), member("2", 90, 10))] }), new Map([["1", ["U16"]]]))).toBe("U21");
  });
});

describe("MQTT status", () => {
  it("a DNS without shots is placed by the entry list", () => {
    const row = { rank: null, sortOrder: 0, bib: "7", firstName: "A", lastName: "B", organisation: null, birthYear: null, gender: null, firingPoint: null, total: null, inners: null, series: [], seriesNum: null, shotNum: 0, qualMark: null, irm: "DNS", eliminated: false };
    const mqtt = { competitionCode: "", unitCode: "mqtt|APM|qual", version: 1, status: "LIVE", discipline: "APM", phase: "qual" as const, eventName: "x", group: null, generatedAt: null, rows: [row] };
    const start = { ...mqtt, unitCode: "start|", rows: [{ ...row, irm: null, group: "Seniori" }] };
    const { units, unplaced } = mergeLive([], mqtt, start);
    expect(unplaced).toEqual([]);
    expect(units[0].rows[0].irm).toBe("DNS");
  });
});

describe("ODF lists grouped by club", () => {
  const row = (bib: string, total: number, irm: string | null = null) => ({ rank: 1, sortOrder: 1, bib, firstName: "A", lastName: bib, organisation: null, birthYear: null, gender: null, firingPoint: null, total, inners: null, series: [], seriesNum: null, shotNum: 40, qualMark: null, irm, eliminated: false });
  const unit = (group: string, rows: ReturnType<typeof row>[], status = "LIVE"): LiveUnit => ({ competitionCode: "", unitCode: `APM|qual|${group}`, version: 1, status, discipline: "APM", phase: "qual", eventName: "10m AIR PISTOL OPSTA", group, generatedAt: null, rows });
  const start = { ...unit("start", []), unitCode: "start|", rows: ["1", "2", "3"].map((b) => ({ ...row(b, 0), group: "Seniori" })) };

  it("are joined by the entry list group and ranked again; statuses stay", () => {
    const { units } = mergeLive([unit("NBGD Usce", [row("1", 350)]), unit("Crvena Zvezda", [row("2", 360), row("3", 0, "DNS")]), unit("Policajac", [row("9", 370)])], undefined, start);
    expect(units).toHaveLength(1);
    expect(units[0].group).toBe("Seniori");
    expect(units[0].rows.map((r) => [r.bib, r.rank, r.irm])).toEqual([["2", 1, null], ["1", 2, null], ["3", null, "DNS"]]);
  });

  it("are official only when every club list is", () => {
    expect(byEntryGroups([unit("A", [row("1", 1)], "OFFICIAL"), unit("B", [row("2", 1)], "LIVE")], start)[0].status).toBe("LIVE");
    expect(byEntryGroups([unit("A", [row("1", 1)], "OFFICIAL"), unit("B", [row("2", 1)], "OFFICIAL")], start)[0].status).toBe("OFFICIAL");
  });
});

describe("SiusData", () => {
  const shots = (n: number, s = 10.1, from = 1) => Array.from({ length: n }, (_, i) => ({ n: from + i, s, w: Math.floor(s), i: false, x: 0.5, y: 0.5, t: null }));
  const sd = (bib: string, n: number, target: "rifle" | "pistol" | null = "rifle") => ({ lane: "4", bib, name: "x", shots: shots(n), target });
  const known = (discipline: string, over: Partial<LiveUnit["rows"][number]> = {}, done = false) => ({ discipline, done, row: row({ bib: "101", lastName: "PETROVIC", firstName: "Ana", ...over }) });

  it("places a shooter by start number, with the name from the rank list", () => {
    const { rows, unknown } = sdLaneRows([sd("101", 12)], new Map([["101", [known("ARW")]]]));
    expect(unknown).toHaveLength(0);
    expect(rows[0].key).toBe("ARW|qual");
    expect(rows[0].row).toMatchObject({ lastName: "PETROVIC", total: 121.2, series: [101, 20.2], shotNum: 12, firingPoint: "4", sd: true });
  });

  it("skips unknown, ambiguous, finished and wrong-target shooters", () => {
    const m = new Map([["101", [known("ARW"), known("APM")]], ["102", [{ ...known("ARW", { bib: "102" }, true) }]], ["103", [{ ...known("APM", { bib: "103" }) }]]]);
    const { rows, unknown } = sdLaneRows([sd("101", 3, null), sd("102", 3), sd("103", 3), sd("104", 3), sd("105", 0)], m);
    expect(rows).toHaveLength(0);
    expect(unknown.map((l) => l.bib)).toEqual(["101", "102", "103", "104"]);
    expect(sdLaneRows([sd("101", 3, "pistol")], m).rows[0].key).toBe("APM|qual"); // the target decides
  });

  it("never overwrites what SiusRank already has, only adds newer shots", () => {
    const stored = { competitionCode: "", unitCode: "mqtt|ARW|qual", version: 0, status: "LIVE", discipline: "ARW", phase: "qual" as const, eventName: "", group: null, generatedAt: null,
      rows: [row({ bib: "101", lastName: "PETROVIC", shotNum: 10, total: 104, group: "U18" })] };
    const at = (n: number) => sdLaneRows([sd("101", n)], new Map([["101", [known("ARW", { shotNum: 10 })]]])).rows;
    // same count as SiusRank: nothing changes
    expect(mqttUnits(at(10), new Map([["mqtt|ARW|qual", stored]]))[0].rows[0]).toEqual(stored.rows[0]);
    // more shots: SiusData row, but SiusRank's shots 1-10 are not sent again
    const [u] = mqttUnits(at(13), new Map([["mqtt|ARW|qual", stored]]));
    expect(u.rows[0]).toMatchObject({ sd: true, shotNum: 13, rankShots: 10, group: "U18", lastName: "PETROVIC" });
    expect(u.rows[0].shots!.map((s) => s.n)).toEqual([11, 12, 13]);
    // SiusRank catches up: its row wins again
    const back = mqttUnits([{ key: "ARW|qual", exerciseId: "", eventName: "", row: row({ bib: "101", shotNum: 13, total: 135 }) }], new Map([["mqtt|ARW|qual", u]]));
    expect(back[0].rows[0]).toMatchObject({ total: 135, group: "U18" });
    expect(back[0].rows[0].sd).toBeUndefined();
  });
});

describe("junior events of their own (GP Beograd: ARM + ARJM, both 'Regulars')", () => {
  const list = (code: string, name: string, bibs: string[]) => unit({ unitCode: `${code}|qual|Regulars`, discipline: "ARM", eventName: name, rows: bibs.map((bib) => row({ bib })) });

  it("keeps the senior and the junior list apart", () => {
    const { units } = mergeLive([list("ARM", "10m AIR RIFLE MEN", ["1"]), list("ARJM", "10m AIR RIFLE JUNIOR MEN", ["2", "3"])], undefined);
    expect(units.map((u) => [u.unitCode, u.rows.map((r) => r.bib).join(",")])).toEqual([["ARM|qual|Regulars", "1"], ["ARJM|qual|Regulars", "2,3"]]);
    expect([...relayToSiusData(units).keys()]).toEqual(["ARM", "ARMJ"]);
  });

  it("a live shooter known only from the entry list goes to the list of their category", () => {
    const start = unit({ unitCode: "start|", status: "START_LIST", discipline: null, phase: null, rows: [row({ bib: "4", group: "JUNIORI" })] });
    const mqtt = unit({ unitCode: "mqtt|ARM|qual", discipline: "ARM", rows: [row({ bib: "4", shotNum: 12, total: 125 })] });
    const { units } = mergeLive([list("ARM", "10m AIR RIFLE MEN", ["1"]), list("ARJM", "10m AIR RIFLE JUNIOR MEN", ["2"])], mqtt, start);
    expect(units.find((u) => u.unitCode === "ARJM|qual|Regulars")!.rows.map((r) => r.bib)).toContain("4");
    expect(units.find((u) => u.unitCode === "ARM|qual|Regulars")!.rows.map((r) => r.bib)).toEqual(["1"]);
  });
  it("a junior from the SiusRank start lists (ARJM + ARM) goes on both lists", () => {
    const start = unit({ unitCode: "start|", status: "START_LIST", discipline: null, phase: null, rows: [{ ...row({ bib: "4", group: "JUNIORI" }), events: ["ARJM", "ARM", "APW"] } as never] });
    const mqtt = unit({ unitCode: "mqtt|ARM|qual", discipline: "ARM", rows: [row({ bib: "4", shotNum: 12, total: 125 })] });
    const { units } = mergeLive([list("ARM", "10m AIR RIFLE MEN", ["1"]), list("ARJM", "10m AIR RIFLE JUNIOR MEN", ["2"])], mqtt, start);
    expect(units.every((u) => u.rows.some((r) => r.bib === "4"))).toBe(true);
  });

  it("start lists give every event SiusRank has not opened yet a list of not-started shooters (juniors on both)", () => {
    const start = unit({ unitCode: "start|", status: "START_LIST", discipline: null, phase: null, rows: [{ ...row({ bib: "5" }), events: ["APJM", "APM"] } as never, { ...row({ bib: "6" }), events: ["APM"] } as never, { ...row({ bib: "7" }), events: ["ARW"] } as never] });
    const units = startListUnits(start, new Set(["ARW"]));
    expect(units.map((u) => [u.unitCode, u.rows.map((r) => r.bib).join(",")])).toEqual([["APM|qual|JUNIORI", "5"], ["APM|qual|SENIORI", "5,6"]]);
    const data = relayToSiusData(units).get("APM")!.qual;
    expect(data.map((r) => [r.bib, r.rank, r.live])).toEqual([["5", null, { shots: 0, of: 60 }], ["6", null, { shots: 0, of: 60 }]]);
    expect(relayToSiusData(units).get("APMJ")!.qual.map((r) => r.bib)).toEqual(["5"]);
  });

  it("lists not-started shooters of a live qual without rank or score, and drops them from the official list", () => {
    const live = unit({ unitCode: "APW|qual|Regulars", discipline: "APW", rows: [row({ bib: "1", total: 29, shotNum: 3, rank: 1, planned: 60 }), row({ bib: "2", total: null, shotNum: 0, rank: null })] });
    const q = relayToSiusData([live]).get("APW")!.qual;
    expect(q.map((r) => [r.bib, r.rank, r.live])).toEqual([["1", 1, { shots: 3, of: 60 }], ["2", null, { shots: 0, of: 60 }]]);
    expect(relayToSiusData([{ ...live, status: "OFFICIAL" }]).get("APW")!.qual.map((r) => r.bib)).toEqual(["1"]);
  });

  it("a junior on the open senior list (all shooters) also gets the junior list from the start lists", () => {
    const start = unit({ unitCode: "start|", status: "START_LIST", discipline: null, phase: null, rows: [{ ...row({ bib: "5", group: "JUNIORI" }), events: ["APJW", "APW"] } as never, { ...row({ bib: "6", group: "SENIORI" }), events: ["APW"] } as never] });
    const mqtt = unit({ unitCode: "mqtt|APW|qual", discipline: "APW", rows: [row({ bib: "5", shotNum: 3, total: 29 }), row({ bib: "6", shotNum: 2, total: 19 })] });
    const odf = unit({ unitCode: "APW|qual|Regulars", discipline: "APW", eventName: "10m AIR PISTOL WOMEN", rows: [row({ bib: "5" }), row({ bib: "6" })] });
    const { units } = mergeLive([odf], mqtt, start);
    expect(units.map((u) => [u.unitCode, u.group, u.rows.map((r) => r.bib).join(",")])).toEqual([["APW|qual|Regulars", "Regulars", "5,6"], ["APW|qual|JUNIORI", "JUNIORI", "5"]]);
  });
});

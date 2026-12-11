import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseLane, parseResult } from "@shootermarkt/sius-relay/odf";
import { shotScore, targetSpecFor } from "./target";

vi.mock("@shootermarkt/db", () => ({ db: {} }));
const { toShots } = await import("./relay-shots");

const fixture = (f: string) => readFileSync(`../sius-relay/src/fixtures/${f}`, "utf8");

describe("relay shots", () => {
  // Jedinice se slažu sa metom: skor iz položaja rupe = skor koji je SiusRank poslao (± zaokruživanje).
  it("ODF (1/100 mm) and MQTT (m) coordinates give back the score SiusRank sent", () => {
    const ar = targetSpecFor("ARM")!;
    const odf = ["siusrank-arm-u16-qual-interim.odf.xml", "siusrank-arw-u21-qual-official.odf.xml"].flatMap((f) => parseResult(fixture(f))!.rows.flatMap((r) => r.shots ?? []));
    const mqtt = parseLane(fixture("siusrank-arw-qual-lane.mqtt.json"))!.row.shots!;
    expect(odf.length).toBe(8);
    expect(mqtt.map((s) => s.n)).toEqual([51, 52, 53, 54, 55, 56, 57, 58, 59, 60]);
    for (const s of [...odf, ...mqtt]) expect(Math.abs(shotScore(ar, s.x!, s.y!) - s.s)).toBeLessThanOrEqual(0.11);
  });

  it("final lists each shot twice (SH_SHOT + SH_FINAL_SHOT) but it counts once", () => {
    const xml = fixture("siusrank-arm-u16-qual-interim.odf.xml");
    const doubled = xml.replace(/<ExtendedResult Type="CER_SH" Pos="\d+" Code="SH_SHOT"[\s\S]*?<\/ExtendedResult>/g, (m) => m + m.replace('Code="SH_SHOT"', 'Code="SH_FINAL_SHOT"'));
    expect(parseResult(doubled)!.rows.map((r) => r.shotNum)).toEqual(parseResult(xml)!.rows.map((r) => r.shotNum));
  });

  it("series index and inner ten", () => {
    const s = (n: number, x: number) => ({ n, s: 10.5, w: 10, i: false, x, y: 0, t: null });
    expect(toShots("APM", "qual", [s(1, 0), s(10, 4.8), s(11, 0)]).map((x) => [x.g, x.i])).toEqual([[0, true], [0, false], [1, true]]);
    expect(toShots("ARM", "final", [s(5, 0), s(6, 0), s(10, 0), s(11, 0), s(12, 0)]).map((x) => x.g)).toEqual([0, 1, 1, 2, 3]);
  });
});

describe("mixed team shots", () => {
  it("members keep their shots on the way to the store, but not in the snapshot", async () => {
    const { relayTeams, withoutShots } = await import("./relay");
    const unit = parseResult(fixture("siusrank-apmt-team-final-official.odf.xml"))!;
    const [team] = relayTeams([unit]).get("APMT|senior")!.final;
    for (const a of team.athletes) {
      expect(a.relayShots!.done).toBe(true);
      expect(a.relayShots!.shots.reduce((sum, s) => sum + s.s, 0)).toBeCloseTo(a.total, 1);
    }
    expect(JSON.stringify(withoutShots(unit))).not.toContain('"shots":[');
  });

  it("final series are 5-5-5 and then eliminations of 3", () => {
    const shots = [1, 5, 6, 15, 16, 18, 19, 24].map((n) => ({ n, s: 10, w: 10, i: false, x: 0, y: 0, t: null }));
    expect(toShots("APMT", "final", shots).map((s) => s.g)).toEqual([0, 0, 1, 2, 3, 3, 4, 5]);
  });
});

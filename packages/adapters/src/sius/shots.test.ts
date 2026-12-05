import { describe, expect, it } from "vitest";
import qual from "./__fixtures__/shotgroups-arm-qual.json";
import final from "./__fixtures__/shotgroups-arm-final.json";
import { mergeShotGroups, parseShotGroups, type SiusShotsResponse } from "./shots";

const raw = (over: Record<string, unknown>) => ({ shotNumber: 1, coordinates: "0/0", timeStamp: null, score: "10.0", ...over });

describe("parseShotGroups", () => {
  it("reads a 10m qualification as 6 series of 10", () => {
    const shots = parseShotGroups(qual as SiusShotsResponse);
    expect(shots).toHaveLength(60);
    expect(shots[0]).toMatchObject({ n: 1, g: 0, s: 10.5, i: true, x: -0.97, y: 0.38 });
    expect(typeof shots[0].t).toBe("string");
    expect(shots[59].g).toBe(5);
  });

  it("reads an AR final as 9 groups (5, 5, 2x7)", () => {
    const shots = parseShotGroups(final as SiusShotsResponse);
    expect(shots).toHaveLength(24);
    expect(shots[23].g).toBe(8);
  });

  it("splits whole ring, decimal score and inner ten", () => {
    const [a, b, c] = parseShotGroups({
      competitionGroups: [{ shots: [raw({ scores: ["10x", "10.6"] }), raw({ score: "9", scores: ["9"] }), raw({ score: "10.1", scores: undefined })] }],
    });
    expect(a).toMatchObject({ s: 10.6, w: 10, i: true });
    expect(b).toMatchObject({ s: 9, w: 9, i: false });
    expect(c).toMatchObject({ s: 10.1, w: 10 });
  });

  it("keeps a shot without usable coordinates but leaves x/y null", () => {
    const shots = parseShotGroups({ competitionGroups: [{ shots: [raw({ coordinates: null }), raw({ coordinates: "" }), raw({ coordinates: "abc/1" })] }] });
    expect(shots.map((s) => [s.x, s.y])).toEqual([[null, null], [null, null], [null, null]]);
  });

  it("flattens MultiStage positions with a running group index", () => {
    const shots = parseShotGroups({
      type: "MultiStage",
      stageResults: [
        { stageName: "Kneeling", competitionGroups: [{ shots: [raw({}), raw({})] }] },
        { stageName: "Prone", competitionGroups: [{ shots: [raw({})] }] },
      ],
    });
    expect(shots.map((s) => s.g)).toEqual([0, 0, 1]);
    expect(shots.map((s) => s.n)).toEqual([1, 2, 3]);
  });
});

describe("mergeShotGroups", () => {
  const part = (prefix: string, count: number, perGroup: number) =>
    parseShotGroups({
      competitionGroups: Array.from({ length: count / perGroup }, (_, g) => ({
        shots: Array.from({ length: perGroup }, (_, k) => raw({ shotId: `${prefix}${g * perGroup + k}` })),
      })),
    });

  it("drops the same shots seen on an aggregate list and a relay list", () => {
    const a = part("A", 2, 2);
    expect(mergeShotGroups([a, a])).toHaveLength(2);
  });

  it("joins precision and rapid phases into one numbered match", () => {
    const merged = mergeShotGroups([part("P", 30, 10), part("R", 30, 10)]);
    expect(merged).toHaveLength(60);
    expect(merged.map((s) => s.n)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect([...new Set(merged.map((s) => s.g))]).toEqual([0, 1, 2, 3, 4, 5]);
    expect("id" in merged[0]).toBe(false);
  });
});

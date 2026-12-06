import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { hitScoring, seriesGroups, shotScoresDecimal } from "./shot-series";

/** Pogoci po grupama: sizes[i] pogodaka u grupi i. */
const shotsIn = (sizes: number[]): Shot[] =>
  sizes.flatMap((size, g) => Array.from({ length: size }, () => ({ n: 0, g, s: 10, w: 10, i: false, x: 0, y: 0, t: null })));

describe("seriesGroups", () => {
  it("numbers air series and keeps two-shot final series apart", () => {
    const groups = seriesGroups("ARM", "final", shotsIn([5, 5, 2, 2, 2]), false);
    expect(groups.map((g) => g.label)).toEqual(["1", "2", "3", "4", "5"]);
    expect(groups.every((g) => g.position == null)).toBe(true);
  });

  it("names 3P qualification series by position, two per position", () => {
    const groups = seriesGroups("R3PM", "qual", shotsIn([10, 10, 10, 10, 10, 10]), false);
    expect(groups.map((g) => [g.position, g.label])).toEqual([
      ["kneeling", "1"], ["kneeling", "2"], ["prone", "3"], ["prone", "4"], ["standing", "5"], ["standing", "6"],
    ]);
    expect(groups[3].title).toBe("Ležeći 2");
  });

  it("merges the 3P final elimination shots into one standing group", () => {
    const groups = seriesGroups("R3PW", "final", shotsIn([10, 10, 5, 5, 1, 1, 1, 1]), true);
    expect(groups.map((g) => [g.position, g.label])).toEqual([
      ["kneeling", "1"], ["prone", "2"], ["standing", "3"], ["standing", "4"], ["standing", "5"],
    ]);
    expect(groups[4].gs).toEqual([4, 5, 6, 7]);
    expect(groups[4].title).toBe("Standing – elimination");
  });

  it("names positions while a 3P match is still live, from the shots fired so far", () => {
    const qual = seriesGroups("R3PM", "qual", shotsIn([10, 10, 10, 10, 4]), false);
    expect(qual.map((g) => g.position)).toEqual(["kneeling", "kneeling", "prone", "prone", "standing"]);
    expect(qual[4].title).toBe("Stojeći 1");
    const final = seriesGroups("R3PW", "final", shotsIn([10, 10, 3]), false);
    expect(final.map((g) => [g.position, g.title])).toEqual([["kneeling", "Klečeći"], ["prone", "Ležeći"], ["standing", "Stojeći 1"]]);
  });

  it("falls back to plain numbers when a series straddles a position change", () => {
    const groups = seriesGroups("R3PM", "qual", shotsIn([15, 15, 30]), false);
    expect(groups.every((g) => g.position == null)).toBe(true);
  });

  it("does not merge a lone single-shot group", () => {
    const groups = seriesGroups("R3PM", "final", shotsIn([10, 10, 5, 5, 1]), false);
    expect(groups).toHaveLength(5);
    expect(groups[4].gs).toEqual([4]);
  });
});

describe("shotScoresDecimal", () => {
  it("follows the discipline's qualification scoring; finals are decimal except 25m hit finals", () => {
    expect(shotScoresDecimal("ARM", "qual")).toBe(true);
    expect(shotScoresDecimal("SOLOARW", "qual")).toBe(true);
    expect(shotScoresDecimal("SOLOAPM", "qual")).toBe(false);
    expect(shotScoresDecimal("RPRW", "elim")).toBe(true);
    expect(shotScoresDecimal("R3PM", "qual")).toBe(false);
    expect(shotScoresDecimal("R3PM", "elim")).toBe(false);
    expect(shotScoresDecimal("APM", "qual")).toBe(false);
    expect(shotScoresDecimal("APM", "final")).toBe(true);
    expect(shotScoresDecimal("R3PW", "final")).toBe(true);
    // 25m finala (sport pištolj, brza paljba) se boduju pogocima, ne decimalama.
    expect(shotScoresDecimal("SPW", "final")).toBe(false);
    expect(shotScoresDecimal("SPM", "final")).toBe(false);
    expect(shotScoresDecimal("RFPM", "final")).toBe(false);
  });
});

describe("hitScoring", () => {
  it("knows the stages SIUS scores as hit or miss, with the ISSF threshold where there is one", () => {
    expect(hitScoring("RFPM", "final")).toEqual({ threshold: 9.7 });
    expect(hitScoring("SPW", "final")).toEqual({ threshold: 10.2 });
    expect(hitScoring("SOLOARM", "final")).toEqual({ threshold: null });
    expect(hitScoring("SPW", "qual")).toBeNull();
    expect(hitScoring("SOLOARM", "qual")).toBeNull();
    expect(hitScoring("ARM", "final")).toBeNull();
  });
});

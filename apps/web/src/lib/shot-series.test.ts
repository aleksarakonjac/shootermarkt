import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { seriesGroups } from "./shot-series";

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
      ["kneeling", "1"], ["prone", "2"], ["standing", "3"], ["standing", "4"], ["standing", "Elim."],
    ]);
    expect(groups[4].gs).toEqual([4, 5, 6, 7]);
    expect(groups[4].title).toBe("Standing – elimination");
  });

  it("does not merge a lone single-shot group", () => {
    const groups = seriesGroups("R3PM", "final", shotsIn([10, 10, 5, 5, 1]), false);
    expect(groups).toHaveLength(5);
    expect(groups[4].gs).toEqual([4]);
  });
});

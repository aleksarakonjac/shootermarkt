import { describe, expect, it } from "vitest";
import { finalStandings, gapsToLeader } from "./final-race";

describe("gapsToLeader", () => {
  it("measures every shooter against whoever leads after each step", () => {
    const lines = gapsToLeader([
      { id: 1, cumulative: [10.5, 20.9, 31.0] },
      { id: 2, cumulative: [10.8, 20.6, 31.4] },
    ]);
    expect(lines).toEqual([
      { id: 1, gaps: [-0.3, 0, -0.4] },
      { id: 2, gaps: [0, -0.3, 0] },
    ]);
  });

  it("ends the line of an eliminated shooter where they went out", () => {
    const lines = gapsToLeader([
      { id: 1, cumulative: [10, 20, 30] },
      { id: 2, cumulative: [9, 19, null] },
    ]);
    expect(lines[1].gaps).toEqual([-1, -1, null]);
  });

  it("drops steps nobody has shot yet (final in progress)", () => {
    const lines = gapsToLeader([
      { id: 1, cumulative: [10, 20, null, null] },
      { id: 2, cumulative: [9, 21, null, null] },
    ]);
    expect(lines.map((l) => l.gaps.length)).toEqual([2, 2]);
  });
});

// RFPM World Cup Final 2026 posle 5. serije (kumulativ pogodaka, po plasmanu).
const afterFive = [[5, 10, 14, 17, 22], [4, 9, 12, 17, 21], [4, 9, 13, 17, 21], [3, 7, 12, 15, 20], [2, 6, 10, 15, 17], [4, 8, 12, 14], [3, 8, 9], [2, 2, 6]];

describe("finalStandings", () => {
  it("gives the gap to the shooter above, at the series where the lower one stopped", () => {
    const rows = finalStandings("RFPM", afterFive, false);
    expect(rows.map((r) => r.gap)).toEqual([null, 1, 0, 1, 3, 1, 3, 3]);
  });

  it("while live, greys out eliminated shooters and marks who would drop after this series", () => {
    const rows = finalStandings("RFPM", afterFive, true);
    expect(rows.map((r) => r.eliminated)).toEqual([false, false, false, false, false, true, true, true]);
    // posle 5. serije ostaje 4 od 5: ispada poslednji
    expect(rows.map((r) => r.danger)).toEqual([false, false, false, false, true, false, false, false]);
  });

  it("marks every shooter tied on the cut", () => {
    const rows = finalStandings("RFPM", [[5, 10, 14, 17, 22], [4, 9, 12, 17, 21], [4, 9, 13, 17, 21], [3, 7, 12, 15, 17], [2, 6, 10, 15, 17], ...afterFive.slice(5)], true);
    expect(rows.map((r) => r.danger)).toEqual([false, false, false, true, true, false, false, false]);
  });

  it("marks nobody before the first elimination and nothing once the final is over", () => {
    expect(finalStandings("ARW", Array.from({ length: 8 }, (_, i) => [52 - i / 10, 104 - i / 10]), true).some((r) => r.danger)).toBe(false);
    expect(finalStandings("RFPM", afterFive, false).some((r) => r.danger || r.eliminated)).toBe(false);
  });

  it("marks no danger when the field is not the usual eight finalists", () => {
    expect(finalStandings("RFPM", afterFive.slice(0, 6), true).some((r) => r.danger)).toBe(false);
  });
});

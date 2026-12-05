import { describe, expect, it } from "vitest";
import { gapsToLeader } from "./final-race";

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

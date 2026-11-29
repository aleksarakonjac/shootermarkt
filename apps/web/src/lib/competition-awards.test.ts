import { describe, expect, it } from "vitest";
import {
  formatCompetitionAwardDate,
  isCompetitionAwardDay,
  recommendCompetitionAwards,
  type QualificationAwardCandidate,
} from "./competition-awards";

const candidate = (
  resultId: number,
  disciplineCode: string,
  qualTotal: string,
  overrides: Partial<QualificationAwardCandidate> = {},
): QualificationAwardCandidate => ({
  resultId,
  shooterId: resultId,
  firstName: `Shooter ${resultId}`,
  lastName: `Name ${resultId}`,
  clubName: null,
  avatarUrl: null,
  countryCode2: null,
  disciplineCode,
  category: "junior",
  qualTotal,
  qualRank: 1,
  qualRemark: null,
  gender: disciplineCode.endsWith("M") ? "M" : "F",
  ...overrides,
});

describe("recommendCompetitionAwards", () => {
  it("uses only the highest qualification score across each apparatus and proposes the opposite gender for the second prize", () => {
    const recommendations = recommendCompetitionAwards([
      candidate(1, "ARM", "622.4"),
      candidate(2, "ARW", "623.1"),
      candidate(3, "ARW", "621.8"),
      candidate(4, "APM", "575"),
      candidate(5, "APW", "578"),
      candidate(6, "APM", "577"),
    ]);

    expect(recommendations.rifle_main.candidates.map((c) => c.resultId)).toEqual([2]);
    expect(recommendations.rifle_second.candidates.map((c) => c.resultId)).toEqual([1]);
    expect(recommendations.pistol_main.candidates.map((c) => c.resultId)).toEqual([5]);
    expect(recommendations.pistol_second.candidates.map((c) => c.resultId)).toEqual([6]);
  });

  describe("competition award date", () => {
    it("selects only the final-day results and formats the date with its weekday", () => {
      expect(isCompetitionAwardDay("2026-11-29", "2026-11-27", "2026-11-29")).toBe(true);
      expect(isCompetitionAwardDay("2026-11-28", "2026-11-27", "2026-11-29")).toBe(false);
      expect(isCompetitionAwardDay(null, "2026-11-29", "2026-11-29")).toBe(true);
      expect(isCompetitionAwardDay(null, "2026-11-27", "2026-11-29")).toBe(false);
      expect(formatCompetitionAwardDate("2026-11-29", "sr")).toContain("nedelja");
      expect(formatCompetitionAwardDate("2026-11-29", "en")).toContain("Sunday");
    });
  });

  it("does not consider finals, unranked qualification results, or scores outside the supported youth air disciplines", () => {
    const recommendations = recommendCompetitionAwards([
      candidate(1, "ARM", "620.0"),
      candidate(2, "ARW", "620.0", { qualRemark: "DSQ" }),
      candidate(3, "R3PM", "630.0"),
      candidate(4, "APM", "0", { qualRemark: "DNS" }),
    ]);

    expect(recommendations.rifle_main.candidates.map((c) => c.resultId)).toEqual([1]);
    expect(recommendations.rifle_second.candidates).toEqual([]);
    expect(recommendations.pistol_main.candidates).toEqual([]);
  });

  it("keeps a second prize pending until the main winner is approved and flags stale approvals", () => {
    const rows = [candidate(1, "ARM", "620.0"), candidate(2, "ARW", "618.0")];
    const pending = recommendCompetitionAwards(rows);
    expect(pending.rifle_second.waitingForMainApproval).toBe(true);

    const approved = recommendCompetitionAwards(rows, { rifle_main: 1 });
    expect(approved.rifle_second.waitingForMainApproval).toBe(false);
    expect(approved.rifle_second.candidates.map((c) => c.resultId)).toEqual([2]);

    const stale = recommendCompetitionAwards(rows, { rifle_main: 2 });
    expect(stale.rifle_main.approvedIsCurrent).toBe(false);
    expect(stale.rifle_second.approvedIsCurrent).toBe(false);
  });

  it("returns all tied leaders for an administrator to resolve", () => {
    const recommendations = recommendCompetitionAwards([
      candidate(1, "ARM", "620.0"),
      candidate(2, "ARW", "620.0"),
    ]);

    expect(recommendations.rifle_main.candidates.map((c) => c.resultId)).toEqual([1, 2]);
    expect(recommendations.rifle_second.candidates).toEqual([]);
  });
});

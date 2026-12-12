import { describe, expect, it, vi } from "vitest";
vi.mock("@shootermarkt/db", () => ({ db: {} }));
const { applyCorrections, rankRows } = await import("./result-corrections");
import type { Correction } from "./result-corrections";

const correction = (c: Partial<Correction>): Correction => ({
  id: 1, competitionId: 1, competitionEventId: null, disciplineId: 2, shooterId: 10, category: "junior", toShooterId: 10, toCategory: "junior",
  values: {}, before: {}, deleted: false, createdAt: new Date(0), disciplineCode: "ARW", ...c,
});
const row = (shooterId: number, extra = {}) => ({ shooterId, competitionId: 1, disciplineId: 2, category: "junior" as const, qualTotal: "600.0", qualRank: 1, qualRemark: null as string | null, ...extra });

describe("result corrections", () => {
  it("the source cannot bring back a moved, removed or edited result", () => {
    const bibs = new Map([["ARW|1", 10], ["ARW|2", 11], ["ARW|3", 12], ["ARM|1", 10]]);
    const shots = [10, 11].map((shooterId) => ({ shooterId, disciplineId: 2, disciplineCode: "ARW", category: "junior" as const, stage: "qual" as const, shots: [], total: 0, done: false, competitionEventId: null }));
    const out = applyCorrections([row(10), row(11), row(12, { qualRemark: "DNF" }), row(13)], shots, bibs, [
      correction({ toShooterId: 20, toCategory: "kadet" }),
      correction({ shooterId: 11, toShooterId: 11, deleted: true }),
      correction({ shooterId: 12, toShooterId: 12, values: { qualTotal: "610.5", qualRemark: null, finalRank: 2 } }),
    ]);
    expect(out.rows).toEqual([
      row(20, { category: "kadet", qualRank: null }),
      row(12, { qualTotal: "610.5", qualRemark: null, qualRank: null }), // finalRank ne ide u red kvalifikacija
      row(13, { qualRank: null }),
    ]);
    expect(out.rerank.map((g) => g.category).sort()).toEqual(["junior", "kadet"]);
    expect(shots.map((s) => [s.shooterId, s.category])).toEqual([[20, "kadet"]]);
    expect([...bibs]).toEqual([["ARW|1", 20], ["ARW|2", 11], ["ARW|3", 0], ["ARM|1", 10]]);
  });

  it("a correction that does not affect ranking keeps the official ranks", () => {
    const out = applyCorrections([row(10)], [], undefined, [correction({ values: { finalRank: 3 } })]);
    expect(out).toEqual({ rows: [row(10)], rerank: [] });
  });

  it("ranks a corrected group: DNF last, equal scores keep the official order", () => {
    const r = (id: number, qualTotal: string | null, qualRank: number | null, qualRemark: string | null = null) => ({ id, qualTotal, qualRank, qualRemark, qualInners: null, qualDetail: null });
    const ranks = rankRows([r(1, "600.0", 3), r(2, "600.0", 2), r(3, "620.0", null), r(4, "625.0", 1, "DSQ"), r(5, null, null), r(6, "630.0", null, "RPO")]);
    expect([...ranks]).toEqual([[1, 3], [2, 2], [3, 1], [4, null], [5, null], [6, null]]);
  });
});

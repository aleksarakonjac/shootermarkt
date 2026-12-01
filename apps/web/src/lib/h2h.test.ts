import { describe, expect, it } from "vitest";
import { commonMeets } from "./h2h";

const m = (competitionId: number, date: string, qualTotal: number) => ({ competitionId, date, qualTotal });
const scores = (a: ReturnType<typeof m>[], b: ReturnType<typeof m>[]) =>
  commonMeets(a, b).map(({ m1, m2 }) => [m1.date, m1.qualTotal, m2.qualTotal]);

describe("commonMeets", () => {
  it("isti meč na seniorskoj i juniorskoj listi broji se jednom", () => {
    const a = [m(1, "2026-11-27", 551), m(1, "2026-11-27", 551)];
    expect(scores(a, [m(1, "2026-11-27", 560)])).toEqual([["2026-11-27", 551, 560]]);
  });
  it("dva dana istog takmičenja uparuju se dan sa danom, najnoviji prvi", () => {
    const a = [m(1, "2025-01-22", 582), m(1, "2025-01-23", 580)];
    const b = [m(1, "2025-01-22", 559), m(1, "2025-01-23", 564)];
    expect(scores(a, b)).toEqual([["2025-01-23", 580, 564], ["2025-01-22", 582, 559]]);
  });
  it("različiti dani nisu zajednički meč", () => {
    expect(scores([m(1, "2026-11-27", 551)], [m(1, "2026-11-29", 560)])).toEqual([]);
  });
});

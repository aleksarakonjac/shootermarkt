import { describe, expect, it } from "vitest";
import { honorLabel, honorsVisibleOnHomepage, parseCompetitionHonors } from "./competition-honors";

describe("parseCompetitionHonors", () => {
  it("normalizes rows, keeps unnamed (pending) rows and drops empty ones", () => {
    expect(parseCompetitionHonors([
      { titleSr: " Strelac godine ", titleEn: "", name: " Jane Doe ", shooterId: "42", noc: "ger", event: "AR", gender: "F" },
      { titleSr: "", name: "  " },
      { event: "rifle", gender: "M" },
      { titleSr: "y", name: "John", shooterId: "abc", noc: "XX", event: "trap", gender: "X" },
    ])).toEqual([
      { titleSr: "Strelac godine", titleEn: "Strelac godine", name: "Jane Doe", shooterId: 42, noc: "GER", event: "AR", gender: "F" },
      { titleSr: "", titleEn: "", name: "", shooterId: null, noc: null, event: "rifle", gender: "M" },
      { titleSr: "y", titleEn: "y", name: "John", shooterId: null, noc: null, event: null, gender: null },
    ]);
  });

  it("rejects non-arrays and non-object rows", () => {
    expect(parseCompetitionHonors({})).toBeNull();
    expect(parseCompetitionHonors(["a"])).toBeNull();
  });
});

describe("honorLabel", () => {
  it("joins title, event and gender, skipping empty parts", () => {
    const honor = { titleSr: "", titleEn: "", name: "x", shooterId: null, noc: null, event: "pistol", gender: "M" as const };
    expect(honorLabel(honor, "sr")).toBe("Pištolj · Muškarci");
    expect(honorLabel({ ...honor, titleEn: "Athlete of the Year" }, "en")).toBe("Athlete of the Year · Pistol · Men");
  });
});

describe("honorsVisibleOnHomepage", () => {
  it("shows through the until date inclusive", () => {
    expect(honorsVisibleOnHomepage("2026-12-31", "2026-12-31")).toBe(true);
    expect(honorsVisibleOnHomepage("2026-12-31", "2027-01-01")).toBe(false);
    expect(honorsVisibleOnHomepage(null, "2026-12-07")).toBe(false);
  });
});

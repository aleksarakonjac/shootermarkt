import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { buildSiusFinalDetails } from "@/lib/final-detail";
import { CompetitionFinalTable, type FinalResultRow } from "./CompetitionFinalTable";

vi.mock("next-intl", () => ({ useLocale: () => "sr" }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }));

describe("CompetitionFinalTable — 3P final in progress (SIUS position totals)", () => {
  it("shows the running cumulative per position, like the ISSF site", () => {
    const [detail] = buildSiusFinalDetails("R3PM", [{ series: [104.3, 104.9] }]);
    const row: FinalResultRow = {
      id: 1, shooterId: 1, firstName: "Jon-Hermann", lastName: "HEGG", birthYear: null, avatarUrl: null, clubDisplay: "NOR",
      nationality: "NOR", finalTotal: "209.2", finalRank: 1, finalDetail: detail, remark: null,
    } as FinalResultRow;
    render(<CompetitionFinalTable results={[row]} competitionLevel="world" />);

    for (const header of ["Klečeći", "Ležeći"]) expect(screen.getAllByText(header).length).toBeGreaterThan(0);
    expect(screen.getAllByText("104.3").length).toBeGreaterThan(0);
    expect(screen.getAllByText("209.2").length).toBeGreaterThan(0);
  });
});

describe("CompetitionFinalTable — olympic quota marker", () => {
  const base = { shooterId: 1, firstName: "Ana", lastName: "KOVAC", birthYear: null, avatarUrl: null, clubDisplay: "SRB", nationality: "SRB", finalTotal: "250.0", finalDetail: null, remark: null, disciplineCode: "ARW" };
  const rows = [{ ...base, id: 1, finalRank: 1, olympicQuota: true }, { ...base, id: 2, shooterId: 2, lastName: "NOVAK", finalRank: 2 }] as FinalResultRow[];

  it("marks only the quota winner, and a click explains the quota", () => {
    render(<CompetitionFinalTable results={rows} competitionLevel="world" />);

    const marks = screen.getAllByRole("button", { name: /kvota za LA 2028/i });
    expect(marks).toHaveLength(1);

    fireEvent.click(marks[0]);
    expect(screen.getByRole("dialog")).toHaveTextContent("Osvojena kvota za LA 2028");
    expect(screen.getByRole("dialog")).toHaveTextContent("Osvojena kvota za Srbiju: Ana KOVAC (ARW)");
  });

  it("closing the quota message does not expand the row underneath", () => {
    const [detail] = buildSiusFinalDetails("R3PM", [{ series: [104.3, 104.9] }]);
    const row = { ...base, id: 3, finalRank: 1, finalDetail: detail, olympicQuota: true } as FinalResultRow;
    render(<CompetitionFinalTable results={[row]} competitionLevel="world" />);

    fireEvent.click(screen.getByRole("button", { name: /kvota za LA 2028/i }));
    fireEvent.click(screen.getByRole("button", { name: "Zatvori" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("Prikaži sve serije")).toBeInTheDocument();
  });
});

describe("CompetitionFinalTable — rapid fire pistol final", () => {
  it("shows hits as whole numbers with series labels, even when the source marked the scoring as decimal", () => {
    const row = {
      id: 1, shooterId: 1, firstName: "Vladyslav", lastName: "MEDUSHEVSKYI", birthYear: null, avatarUrl: null, clubDisplay: "UKR", nationality: "UKR",
      finalTotal: "28.0", finalRank: 1, remark: null, disciplineCode: "RFPM",
      finalDetail: { format: "bulletin", scoring: "decimal", cumulative: [3, 8, 12, 16], ranks: [1, 1, 1, 1] },
    } as FinalResultRow;
    render(<CompetitionFinalTable results={[row]} competitionLevel="continental" />);

    expect(screen.getAllByText("Hitovi").length).toBeGreaterThan(0);
    // ISSF prikaz: Faza 1 (prve tri serije) i Faza 2 – eliminacija, umesto zasebnih naslova serija.
    expect(screen.getAllByText("Faza 1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Faza 2 – eliminacija").length).toBeGreaterThan(0);
    expect(screen.getAllByText("28").length).toBeGreaterThan(0);
    expect(screen.queryByText("28.0")).not.toBeInTheDocument();
  });
});


describe("CompetitionFinalTable — hit circles (ISSF: empty = hit, filled = miss)", () => {
  const row = (extra: Partial<FinalResultRow> & { shotsByStage?: number[][] }) => {
    const { shotsByStage, ...rest } = extra;
    return {
      id: 7, shooterId: 7, firstName: "Clement", lastName: "BESSAGUET", birthYear: null, avatarUrl: null, clubDisplay: "FRA", nationality: "FRA",
      finalTotal: "9.0", finalRank: 1, remark: null, disciplineCode: "RFPM",
      finalDetail: { format: "bulletin", scoring: "hit_count", cumulative: [5, 9], ...(shotsByStage ? { shotsByStage } : {}) },
      ...rest,
    } as FinalResultRow;
  };
  const filled = (circles: HTMLElement) => [...circles.querySelectorAll("[data-hit]")].map((c) => c.getAttribute("data-hit"));

  it("draws five circles per series from the stored hit order", () => {
    render(<CompetitionFinalTable results={[row({ shotsByStage: [[1, 1, 1, 1, 1], [1, 1, 0, 1, 1]] })]} competitionLevel="world" />);

    const [second] = screen.getAllByRole("img", { name: "4 od 5 pogodaka" });
    expect(filled(second)).toEqual(["1", "1", "0", "1", "1"]);
    expect(screen.getAllByRole("img", { name: "5 od 5 pogodaka" }).length).toBeGreaterThan(0);
  });

  it("loads the hit order from the shots API for SIUS results", async () => {
    const shots = [1, 1, 1, 1, 1, 0, 1, 1, 1, 1].map((s, i) => ({ n: i + 1, g: i < 5 ? 0 : 1, s }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ stages: [{ stage: "final", shots }] })));
    vi.stubGlobal("fetch", fetchMock);
    render(<CompetitionFinalTable results={[row({ hasShots: true })]} competitionLevel="world" />);

    const [second] = await screen.findAllByRole("img", { name: "4 od 5 pogodaka" });
    expect(filled(second)).toEqual(["0", "1", "1", "1", "1"]);
    expect(fetchMock).toHaveBeenCalledWith("/api/results/7/shots");
    vi.unstubAllGlobals();
  });

  it("shows no circles when the shots disagree with the published series score", () => {
    render(<CompetitionFinalTable results={[row({ shotsByStage: [[1, 1, 1, 0, 0], [1, 1, 0, 1, 1]] })]} competitionLevel="world" />);

    expect(screen.queryByRole("img", { name: "3 od 5 pogodaka" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "4 od 5 pogodaka" }).length).toBeGreaterThan(0);
  });
});

describe("CompetitionFinalTable — live final state and gap to the shooter above", () => {
  // RFPM posle 5. serije: 5 u igri, 3 ispala.
  const cumulative = [[5, 10, 14, 17, 22], [4, 9, 12, 17, 21], [4, 9, 13, 17, 21], [3, 7, 12, 15, 20], [2, 6, 10, 15, 17], [4, 8, 12, 14], [3, 8, 9], [2, 2, 6]];
  const rows = cumulative.map((cum, i) => ({
    id: i + 1, shooterId: i + 1, firstName: "A", lastName: `SHOOTER${i + 1}`, birthYear: null, avatarUrl: null, clubDisplay: "SRB", nationality: "SRB",
    finalTotal: String(cum[cum.length - 1]), finalRank: i + 1, remark: null, disciplineCode: "RFPM",
    finalDetail: { format: "bulletin", scoring: "hit_count", cumulative: cum },
  }) as FinalResultRow);
  const states = () => screen.getAllByRole("row").map((row) => row.getAttribute("data-state")).filter((s) => s != null);

  it("while live, marks who would drop now and greys out who is already out", () => {
    render(<CompetitionFinalTable results={rows} competitionLevel="world" showMedals={false} />);
    expect(states()).toEqual(["live", "live", "live", "live", "danger", "out", "out", "out"]);
  });

  it("shows no live state once the final is over", () => {
    render(<CompetitionFinalTable results={rows} competitionLevel="world" />);
    expect(states()).toEqual([]);
  });

  it("shows the gap to the shooter above under the total", () => {
    render(<CompetitionFinalTable results={rows} competitionLevel="world" />);
    expect(screen.getAllByTitle(/iza strelca iznad/).map((el) => el.textContent)).toEqual(["−1", "0", "−1", "−3", "−1", "−3", "−3"]);
  });
});

describe("CompetitionFinalTable — sport pistol final in hits", () => {
  it("shows whole hits and the circles, even for finals stored as decimal", () => {
    const row = {
      id: 9, shooterId: 9, firstName: "Doreen", lastName: "VENNEKAMP", birthYear: null, avatarUrl: null, clubDisplay: "GER", nationality: "GER",
      finalTotal: "7.0", finalRank: 1, remark: null, disciplineCode: "SPW",
      finalDetail: { format: "bulletin", scoring: "decimal", cumulative: [3, 7], shotsByStage: [[1, 1, 0, 0, 1], [0, 1, 1, 1, 1]] },
    } as FinalResultRow;
    render(<CompetitionFinalTable results={[row]} competitionLevel="world" />);

    expect(screen.getAllByText("Hitovi").length).toBeGreaterThan(0);
    expect(screen.queryByText("7.0")).not.toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "3 od 5 pogodaka" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("img", { name: "4 od 5 pogodaka" }).length).toBeGreaterThan(0);
  });
});

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CompetitionAwardsSection } from "./CompetitionAwardsSection";
import { formatCompetitionAwardDate, type CompetitionAwardType, type QualificationAwardCandidate } from "@/lib/competition-awards";

vi.mock("../../../components/ScopedLink", () => ({
  ScopedLink: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const emptyWinners: Record<CompetitionAwardType, QualificationAwardCandidate | null> = {
  rifle_main: null,
  rifle_second: null,
  pistol_main: null,
  pistol_second: null,
};

const winner: QualificationAwardCandidate = {
  resultId: 12,
  shooterId: 7,
  firstName: "Mila",
  lastName: "Strelac",
  clubName: "SK Primer",
  avatarUrl: null,
  disciplineCode: "ARW",
  category: "junior",
  qualTotal: "623.1",
  qualRank: 1,
  qualRemark: null,
  gender: "F",
};

describe("CompetitionAwardsSection", () => {
  it("shows grouped prizes and makes it clear when an award is not yet confirmed", () => {
    render(<CompetitionAwardsSection winners={emptyWinners} locale="sr" awardDate="2026-11-29" />);

    expect(screen.getByRole("heading", { name: "Sponzorske nagrade" })).toBeInTheDocument();
    expect(screen.getByText(`Kvalifikacioni rezultati izabranog dana: ${formatCompetitionAwardDate("2026-11-29", "sr")}`)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Puška" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Pištolj" })).toBeInTheDocument();
    expect(screen.getAllByText("Dobitnik još nije potvrđen")).toHaveLength(4);
  });

  it("shows only the confirmed qualification result for the winner", () => {
    render(<CompetitionAwardsSection winners={{ ...emptyWinners, rifle_main: winner }} locale="en" awardDate="2026-11-29" />);

    expect(screen.getByRole("link", { name: "Strelac Mila" })).toHaveAttribute("href", "/strelci/7");
    expect(screen.getByText("623.1")).toBeInTheDocument();
    expect(screen.getByText("Qualification · Q1")).toBeInTheDocument();
    expect(screen.getByText("Walther air rifle")).toBeInTheDocument();
    expect(screen.queryByText("Final")).not.toBeInTheDocument();
  });
});

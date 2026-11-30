import { fireEvent, render, screen } from "@testing-library/react";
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
  firstName: "Milica Aleksandra",
  lastName: "Strelac Rakonjac",
  clubName: "SK Primer",
  avatarUrl: null,
  nationality: "SRB",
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
    expect(screen.getByText("Walther vazdušna puška · LG500 Expert")).toBeInTheDocument();
    expect(screen.getByText("Walther vazdušni pištolj · LP500 Blue Angel")).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /Sponzorske nagrade/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("shows only the confirmed qualification result for the winner", () => {
    const { container } = render(<CompetitionAwardsSection winners={{ ...emptyWinners, rifle_main: winner }} locale="en" awardDate="2026-11-29" />);

    const winnerLink = screen.getByRole("link", { name: "Strelac Rakonjac Milica Aleksandra" });
    expect(winnerLink).toHaveAttribute("href", "/strelci/7");
    expect(winnerLink).not.toHaveClass("truncate");
    expect(winnerLink).toHaveClass("break-words", "flex-1");
    expect(screen.getByText("623.1")).toBeInTheDocument();
    expect(screen.queryByText("Qualification · Q1")).not.toBeInTheDocument();
    expect(screen.getByText("Walther air rifle · LG500 Expert")).toBeInTheDocument();
    expect(screen.getByText("Walther air pistol · LP500 Blue Angel")).toBeInTheDocument();
    expect(container.querySelector(".fi-rs")).toBeInTheDocument();
    const countryBadge = screen.getByText("SRB");
    expect(countryBadge).toHaveClass("rounded", "bg-[var(--surface-2)]");
    expect(countryBadge.parentElement).toHaveTextContent("SK Primer · ARW");
    expect(screen.queryByText("Final")).not.toBeInTheDocument();
  });
});

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { FinalRaceChart } from "./FinalRaceChart";

const lines = [
  { id: 1, rank: 1, label: "PENI", gaps: [0, 0, 0] },
  { id: 2, rank: 2, label: "RAKONJAC", noc: "SRB", alpha2: "RS", gaps: [-0.2, 0, -1.5], cells: [{ main: "52.4", sub: "52.4" }, { main: "53.1", sub: "105.5" }, { main: "20.1", sub: "125.6" }] },
  { id: 3, rank: 3, label: "NOVAK", gaps: [-1, -2, null] },
];
const steps = ["S1", "S2", "F1"];

describe("FinalRaceChart", () => {
  // Podrazumevano desktop (jsdom nema matchMedia); telefon se stubuje u svom bloku.
  beforeEach(() => vi.stubGlobal("matchMedia", (q: string) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} })));
  afterEach(() => vi.unstubAllGlobals());

  it("draws one line per shooter and a legend entry with the name", () => {
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} en={false} />);
    expect(container.querySelectorAll("polyline.race__line")).toHaveLength(3);
    expect(screen.getByRole("button", { name: /RAKONJAC/ })).toBeTruthy();
  });

  it("stops an eliminated shooter's line at their last step", () => {
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} en={false} />);
    const novak = container.querySelector('polyline.race__line[data-id="3"]')!;
    expect(novak.getAttribute("points")!.trim().split(" ")).toHaveLength(2);
  });

  it("splits the chart into a column per step with a dot in the middle of each", () => {
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} en={false} />);
    expect(container.querySelectorAll("line.race__divider")).toHaveLength(2);
    const dots = [...container.querySelectorAll('circle.race__dot[data-id="2"]')];
    expect(dots).toHaveLength(3);
    // 600 px širine, 3 kolone → sredine na 100, 300, 500.
    expect(dots.map((d) => Number(d.getAttribute("cx")))).toEqual([100, 300, 500]);
  });

  it("shows the nearest dot's series, running total and shooter when the mouse is near it", () => {
    const { container } = render(<FinalRaceChart steps={steps} stepTitles={["Klečeći", "Ležeći", "Stojeći"]} lines={lines} highlightId={null} en={false} />);
    // 600×180, 3 kolone: treća kolona je x 400–600; RAKONJAC tamo −1.5 od raspona 2 → y ≈ 131. Ne mora tačno na tačku.
    fireEvent.mouseMove(container.querySelector("svg")!, { clientX: 470, clientY: 120 });
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toContain("RAKONJAC");
    expect(tip.textContent).toContain("SRB");
    expect(tip.textContent).toContain("Stojeći");
    expect(tip.textContent).toContain("20.1");
    expect(tip.textContent).toContain("125.6");
  });

  it("lets go of the highlight and tooltip when the mouse leaves the chart", () => {
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} en={false} />);
    fireEvent.mouseMove(container.querySelector("svg")!, { clientX: 470, clientY: 120 });
    fireEvent.mouseLeave(container.querySelector("figure")!);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(Number(container.querySelector('polyline.race__line[data-id="1"]')!.getAttribute("stroke-opacity"))).toBe(1);
  });

  it("thickens the selected shooter and fades the rest", () => {
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={2} en={false} />);
    const line = (id: number) => container.querySelector(`polyline.race__line[data-id="${id}"]`)!;
    expect(Number(line(2).getAttribute("stroke-width"))).toBeGreaterThan(Number(line(1).getAttribute("stroke-width")));
    expect(Number(line(1).getAttribute("stroke-opacity"))).toBeLessThan(1);
    expect(screen.getByRole("button", { name: /RAKONJAC/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("highlights a shooter while hovering their legend entry and opens them on click", () => {
    const onSelect = vi.fn();
    const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} onSelect={onSelect} en={false} />);
    const novak = screen.getByRole("button", { name: /NOVAK/ });
    fireEvent.mouseEnter(novak);
    expect(Number(container.querySelector('polyline.race__line[data-id="1"]')!.getAttribute("stroke-opacity"))).toBeLessThan(1);
    fireEvent.click(novak);
    expect(onSelect).toHaveBeenCalledWith(3);
  });

  it("renders on the server for both screen sizes, so a phone does not flash the desktop layout", () => {
    const html = renderToString(<FinalRaceChart steps={steps} compactSteps={["K", "P", "S"]} lines={lines} highlightId={null} en={false} />);
    // Pre nego što se zna širina: legenda samo od sm naviše, kartica samo ispod sm (čist CSS, bez skoka posle učitavanja).
    expect(html).toMatch(/<figcaption class="[^"]*hidden sm:flex/);
    expect(html).toMatch(/role="status"[^>]*class="[^"]*sm:hidden|class="[^"]*sm:hidden[^"]*"[^>]*role="status"/);
    expect(html).toContain(">K<");
  });

  describe("on a phone", () => {
    const phone = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: !q.includes("min-width"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
    afterEach(() => vi.unstubAllGlobals());

    it("shows the standings at the last step in a card below the chart, leader first", () => {
      phone();
      render(<FinalRaceChart steps={steps} stepTitles={["Klečeći", "Ležeći", "Stojeći"]} lines={lines} highlightId={null} en={false} />);
      const card = screen.getByRole("status");
      expect(card.textContent).toContain("Stojeći");
      const names = [...card.querySelectorAll("[data-race-row]")].map((r) => r.getAttribute("data-race-row"));
      // Ispali u toj koloni ostaju na dnu (stalna visina kartice dok prst klizi).
      expect(names).toEqual(["1", "2", "3"]);
      expect(card.querySelector('[data-race-row="3"]')!.textContent).toContain("ispao");
      // Ispali nose svoje konačno mesto.
      expect(card.querySelector('[data-race-row="3"]')!.textContent).toMatch(/^3\./);
      expect(card.textContent).toContain("vodeći");
      expect(card.textContent).toContain("−1.5");
      // Kumulativ u toj koloni (RAKONJAC posle trećeg koraka).
      expect(card.querySelector('[data-race-row="2"]')!.textContent).toContain("125.6");
    });

    it("moves the card to the step under the finger", () => {
      phone();
      const { container } = render(<FinalRaceChart steps={steps} stepTitles={["Klečeći", "Ležeći", "Stojeći"]} lines={lines} highlightId={null} en={false} />);
      fireEvent.pointerDown(container.querySelector("svg")!, { clientX: 50, clientY: 20, pointerType: "touch" });
      expect(screen.getByRole("status").textContent).toContain("Klečeći");
      expect(container.querySelector("line.race__cursor")).not.toBeNull();
    });

    it("drops the legend and toggles a shooter's focus from the card rows instead of opening the panel", () => {
      phone();
      const onSelect = vi.fn();
      const { container } = render(<FinalRaceChart steps={steps} lines={lines} highlightId={null} onSelect={onSelect} en={false} />);
      expect(container.querySelector("figcaption")).toBeNull();
      const novak = screen.getByRole("button", { name: /NOVAK/ });
      fireEvent.click(novak);
      expect(novak.getAttribute("aria-pressed")).toBe("true");
      expect(Number(container.querySelector('polyline.race__line[data-id="1"]')!.getAttribute("stroke-opacity"))).toBeLessThan(1);
      fireEvent.click(novak);
      expect(novak.getAttribute("aria-pressed")).toBe("false");
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("uses the compact step labels on the axis", () => {
      phone();
      render(<FinalRaceChart steps={steps} compactSteps={["K", "P", "S"]} lines={lines} highlightId={null} en={false} />);
      expect(screen.getByText("K")).toBeInTheDocument();
    });
  });
});

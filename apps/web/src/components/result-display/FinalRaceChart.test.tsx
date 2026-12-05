import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FinalRaceChart } from "./FinalRaceChart";

const lines = [
  { id: 1, rank: 1, label: "PENI", gaps: [0, 0, 0] },
  { id: 2, rank: 2, label: "RAKONJAC", gaps: [-0.2, 0, -1.5] },
  { id: 3, rank: 3, label: "NOVAK", gaps: [-1, -2, null] },
];
const steps = ["S1", "S2", "F1"];

describe("FinalRaceChart", () => {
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
});

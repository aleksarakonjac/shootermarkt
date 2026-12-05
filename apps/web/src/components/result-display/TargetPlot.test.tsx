import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { TargetPlot } from "./TargetPlot";

const shot = (n: number, x: number | null, y: number | null): Shot => ({ n, g: 0, s: 10.2, w: 10, i: false, x, y, t: null });

describe("TargetPlot", () => {
  it("draws one hole per shot with y flipped for the screen", () => {
    const { container } = render(<TargetPlot shots={[shot(1, -0.97, 0.38), shot(2, 1, 1), shot(3, 0, -2)]} disciplineCode="ARM" decimals />);
    const holes = container.querySelectorAll("circle.target__hole");
    expect(holes).toHaveLength(3);
    expect(holes[0].getAttribute("cy")).toBe("-0.38");
  });

  it("leaves out shots without coordinates", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, null, null)]} disciplineCode="ARM" decimals />);
    expect(container.querySelectorAll("circle.target__hole")).toHaveLength(2);
  });

  it("renders nothing for a target it cannot draw", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0)]} disciplineCode="SPM" decimals={false} />);
    expect(container.innerHTML).toBe("");
  });

  it("marks the group only when there are two shots to compare", () => {
    const two = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1)]} disciplineCode="APM" decimals={false} showGroup />);
    expect(two.container.querySelector(".target__group")).not.toBeNull();
    const one = render(<TargetPlot shots={[shot(1, 0, 0)]} disciplineCode="APM" decimals={false} showGroup />);
    expect(one.container.querySelector(".target__group")).toBeNull();
  });

  it("fades older shots and marks the latest one", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, 2, 2)]} disciplineCode="ARM" decimals />);
    const holes = [...container.querySelectorAll("circle.target__hole")];
    const opacity = holes.map((h) => Number(h.getAttribute("fill-opacity")));
    expect(opacity[0]).toBeLessThan(opacity[1]);
    expect(opacity[1]).toBeLessThan(opacity[2]);
    expect(holes.map((h) => h.classList.contains("target__hole--latest"))).toEqual([false, false, true]);
  });

  it("writes the shot number inside each hole", () => {
    const { container } = render(<TargetPlot shots={[shot(7, 0, 0), shot(12, 1, 1)]} disciplineCode="ARM" decimals />);
    const nums = [...container.querySelectorAll("text.target__shot-num")];
    expect(nums.map((t) => t.textContent)).toEqual(["7", "12"]);
    expect(nums[1].getAttribute("y")).toBe("-1");
  });

  it("draws the chosen shot like the latest one, and the real latest like the rest", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, 2, 2)]} disciplineCode="ARM" decimals activeN={1} />);
    const latest = [...container.querySelectorAll("circle.target__hole--latest")];
    expect(latest).toHaveLength(1);
    expect(latest[0].getAttribute("cx")).toBe("0");
  });

  it("labels each ring on all four sides", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0)]} disciplineCode="ARM" decimals />);
    const eights = [...container.querySelectorAll("text.target__num")].filter((t) => t.textContent === "8");
    expect(eights).toHaveLength(4);
  });
});

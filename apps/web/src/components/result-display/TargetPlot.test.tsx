import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { targetSpecFor } from "@/lib/target";
import { TargetPlot } from "./TargetPlot";

const shot = (n: number, x: number | null, y: number | null): Shot => ({ n, g: 0, s: 10.2, w: 10, i: false, x, y, t: null });

describe("TargetPlot", () => {
  it("draws one hole per shot with y flipped for the screen", () => {
    const { container } = render(<TargetPlot shots={[shot(1, -0.97, 0.38), shot(2, 1, 1), shot(3, 0, -2)]} spec={targetSpecFor("ARM")!} decimals />);
    const holes = container.querySelectorAll("circle.target__hole");
    expect(holes).toHaveLength(3);
    expect(holes[0].getAttribute("cy")).toBe("-0.38");
  });

  it("leaves out shots without coordinates", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, null, null)]} spec={targetSpecFor("ARM")!} decimals />);
    expect(container.querySelectorAll("circle.target__hole")).toHaveLength(2);
  });

  it("marks the group only when there are two shots to compare", () => {
    const two = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1)]} spec={targetSpecFor("APM")!} decimals={false} showGroup />);
    expect(two.container.querySelector(".target__group")).not.toBeNull();
    const one = render(<TargetPlot shots={[shot(1, 0, 0)]} spec={targetSpecFor("APM")!} decimals={false} showGroup />);
    expect(one.container.querySelector(".target__group")).toBeNull();
  });

  it("fades older shots and marks the latest one", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, 2, 2)]} spec={targetSpecFor("ARM")!} decimals />);
    const holes = [...container.querySelectorAll("circle.target__hole")];
    const opacity = holes.map((h) => Number(h.getAttribute("fill-opacity")));
    expect(opacity[0]).toBeLessThan(opacity[1]);
    expect(opacity[1]).toBeLessThan(opacity[2]);
    expect(holes.map((h) => h.classList.contains("target__hole--latest"))).toEqual([false, false, true]);
  });

  it("writes the shot number inside each hole", () => {
    const { container } = render(<TargetPlot shots={[shot(7, 0, 0), shot(12, 1, 1)]} spec={targetSpecFor("ARM")!} decimals />);
    const nums = [...container.querySelectorAll("text.target__shot-num")];
    expect(nums.map((t) => t.textContent)).toEqual(["7", "12"]);
    expect(nums[1].getAttribute("y")).toBe("-1");
  });

  it("draws the chosen shot like the latest one, and the real latest like the rest", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0), shot(2, 1, 1), shot(3, 2, 2)]} spec={targetSpecFor("ARM")!} decimals activeN={1} />);
    const latest = [...container.querySelectorAll("circle.target__hole--latest")];
    expect(latest).toHaveLength(1);
    expect(latest[0].getAttribute("cx")).toBe("0");
  });

  it("labels each ring on all four sides", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 0, 0)]} spec={targetSpecFor("ARM")!} decimals />);
    const eights = [...container.querySelectorAll("text.target__num")].filter((t) => t.textContent === "8");
    expect(eights).toHaveLength(4);
  });

  it("draws the rapid fire target from the 10 to the 5 ring, with its aiming bars and side-free numbers", () => {
    const { container } = render(<TargetPlot shots={[shot(1, 240, 0)]} spec={targetSpecFor("RFPM")!} decimals={false} />);
    expect(container.querySelectorAll("circle.target__ring:not([stroke-dasharray])")).toHaveLength(6);
    expect(container.querySelectorAll(".target__bar")).toHaveLength(2);
    expect([...container.querySelectorAll("text.target__num")].filter((t) => t.textContent === "5")).toHaveLength(2);
  });
});

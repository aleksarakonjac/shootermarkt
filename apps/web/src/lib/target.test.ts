import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { groupStats, ringRadiusMm, targetSpecFor, viewRadiusMm } from "./target";

const airRifle = targetSpecFor("ARM")!;
const airPistol = targetSpecFor("APW")!;
const shot = (x: number | null, y: number | null): Shot => ({ n: 1, g: 0, s: 10, w: 10, i: false, x, y, t: null });

describe("target geometry", () => {
  it("sizes ISSF rings", () => {
    expect(ringRadiusMm(airRifle, 10)).toBe(0.25);
    expect(ringRadiusMm(airRifle, 1)).toBe(22.75);
    expect(ringRadiusMm(airPistol, 10)).toBe(5.75);
  });

  it("zooms in no closer than the 8 ring, and out to the 1 ring at most", () => {
    expect(viewRadiusMm(airRifle, 0.1)).toBe(ringRadiusMm(airRifle, 8));
    expect(viewRadiusMm(airPistol, 0.1)).toBe(ringRadiusMm(airPistol, 8));
    // Svi pogoci unutar osmice (i blizu njene ivice) → ostaje osmica, bez sedmice.
    const smallbore = targetSpecFor("R3PM")!;
    expect(viewRadiusMm(smallbore, ringRadiusMm(smallbore, 8) * 0.95)).toBe(ringRadiusMm(smallbore, 8));
    // Pogodak u sedmici → meta se širi preko osmice.
    expect(viewRadiusMm(airRifle, ringRadiusMm(airRifle, 7))).toBeGreaterThan(ringRadiusMm(airRifle, 8));
    expect(viewRadiusMm(airRifle, 100)).toBe(ringRadiusMm(airRifle, 1));
  });

  it("picks a target only for disciplines it can draw", () => {
    expect(targetSpecFor("ARW")).toEqual(airRifle);
    expect(targetSpecFor("R3PM")?.caliberMm).toBe(5.6);
    expect(targetSpecFor("SPM")).toBeNull();
    expect(targetSpecFor("R3P300M")).toBeNull();
  });
});

describe("groupStats", () => {
  it("finds the mean point of impact and the widest spread", () => {
    expect(groupStats([shot(0, 0), shot(3, 4)])).toEqual({ mpi: { x: 1.5, y: 2 }, groupMm: 5 });
  });

  it("needs two shots with coordinates", () => {
    expect(groupStats([shot(1, 1)])).toBeNull();
    expect(groupStats([shot(null, null), shot(null, null)])).toBeNull();
  });
});

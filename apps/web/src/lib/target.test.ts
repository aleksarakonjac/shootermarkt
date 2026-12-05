import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { groupStats, nearestShot, ringRadiusMm, targetSpecFor, viewRadiusMm } from "./target";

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

describe("zoom thresholds for decimal shots", () => {
  // Rastojanje centra rupe za decimalni skor s u prstenu N: ivica rupe dodiruje liniju N na s = N.0,
  // svaka desetinka je (stepMm / 2) / 10 mm bliže centru. Meta ostaje na osmici dok cela rupa staje u krug 8.
  const extentFor = (spec: ReturnType<typeof targetSpecFor> & object, s: number) => {
    const n = Math.floor(s);
    const d = ringRadiusMm(spec, n) + spec.caliberMm / 2 - (s - n) * (spec.stepMm / 2);
    return d + spec.caliberMm / 2;
  };
  const cases: [string, number, number][] = [["R3PM", 8.7, 8.6], ["APM", 8.6, 8.5], ["ARM", 9.8, 9.7]];
  it.each(cases)("%s stays on the 8 ring from %s and opens the 7 ring at %s", (code, fits, opens) => {
    const spec = targetSpecFor(code)!;
    expect(viewRadiusMm(spec, extentFor(spec, fits))).toBe(ringRadiusMm(spec, 8));
    expect(viewRadiusMm(spec, extentFor(spec, opens))).toBe(ringRadiusMm(spec, 7));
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

describe("nearestShot", () => {
  const pts = [{ ...shot(0, 0), n: 1 }, { ...shot(1, 0), n: 2 }, { ...shot(5, 5), n: 3 }];
  it("picks the hole whose centre is closest to the pointer", () => {
    expect(nearestShot(pts, 0.6, 0, 1)).toBe(2);
    expect(nearestShot(pts, 0.4, 0, 1)).toBe(1);
  });
  it("ignores the pointer unless it is near a hole's centre", () => {
    expect(nearestShot(pts, 3, 3, 1)).toBeNull();
  });
});

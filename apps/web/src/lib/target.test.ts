import { describe, expect, it } from "vitest";
import type { Shot } from "@shootermarkt/db/schema";
import { groupStats, nearestShot, ringRadiusMm, shotScore, targetSpecFor, targetsFor, viewRadiusMm, type TargetSpec } from "./target";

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
    expect(targetSpecFor("STR300")?.caliberMm).toBe(8);
    expect(targetSpecFor("XYZ")).toBeNull();
    expect(targetSpecFor("SOLOARM")).toEqual(airRifle);
  });
});

describe("25 m, 50 m and 300 m targets", () => {
  const precision = targetSpecFor("FPM")!;
  const rapid = targetSpecFor("RFPM")!;
  const big = targetSpecFor("R3P300M")!;
  // Prsten koji SIUS daje: najveći čiji krug dodiruje rupa (ivica rupe, ne centar).
  const ringAt = (s: TargetSpec, x: number, y: number) => {
    const edge = Math.hypot(x, y) - s.caliberMm / 2;
    for (let n = 10; n >= s.lowestRing; n--) if (ringRadiusMm(s, n) >= edge) return n;
    return 0;
  };

  it("sizes the rings like the ISSF drawings", () => {
    expect([ringRadiusMm(precision, 10), ringRadiusMm(precision, 1), precision.blackMm]).toEqual([25, 250, 200]);
    expect([ringRadiusMm(rapid, 10), ringRadiusMm(rapid, 5), rapid.lowestRing, rapid.blackMm]).toEqual([50, 250, 5, 500]);
    expect([ringRadiusMm(big, 10), ringRadiusMm(big, 1), big.blackMm, big.innerTenMm]).toEqual([50, 500, 600, 50]);
  });

  it("scores real SIUS shots in the ring SIUS gave them", () => {
    expect(ringAt(precision, 45.76, 12.59)).toBe(9); // SPW precizna, 9
    expect(ringAt(precision, 69.39, -31.56)).toBe(8); // FPM, 8
    expect(ringAt(rapid, -147.97, -54.73)).toBe(7); // SPW brza, 7
    expect(ringAt(rapid, -135.92, -84.02)).toBe(7); // RFPM, 7
  });

  it("opens the rapid fire target no wider than its 5 ring", () => {
    expect(viewRadiusMm(rapid, 400)).toBe(250);
  });

  const at = (n: number): Shot => ({ ...shot(0, 0), n });
  it("splits sport pistol qualification into the precision and the rapid stage", () => {
    const parts = targetsFor("SPW", "qual", [at(29), at(30), at(31)]);
    expect(parts.map((p) => [p.stage, p.spec, p.shots.map((s) => s.n)])).toEqual([
      ["precision", precision, [29, 30]],
      ["rapid", rapid, [31]],
    ]);
    expect(targetsFor("SPM", "qual", [at(1)]).map((p) => p.stage)).toEqual(["precision"]);
    expect(targetsFor("SPM", "qual", [at(40)]).map((p) => p.stage)).toEqual(["rapid"]);
  });

  it("uses one target for every other match", () => {
    expect(targetsFor("SPW", "final", [at(1)])).toEqual([{ stage: null, spec: rapid, shots: [at(1)] }]);
    expect(targetsFor("RFPM", "qual", [at(1)])[0].spec).toBe(rapid);
    expect(targetsFor("FPW", "qual", [at(1)])[0].spec).toBe(precision);
    expect(targetsFor("ARM", "qual", [at(1)])[0].spec).toBe(airRifle);
    expect(targetsFor("XYZ", "qual", [at(1)])).toEqual([]);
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
    expect(groupStats([shot(0, 0), shot(3, 4)], 4.5)).toEqual({ mpi: { x: 1.5, y: 2 }, groupMm: 9.5 });
  });

  it("asymmetric group: circle around the MPI encloses every hole edge", () => {
    const shots = [shot(0, 0), shot(0, 0), shot(0, 0), shot(10, 0)];
    const g = groupStats(shots, 4.5)!;
    for (const p of shots) expect(Math.hypot(p.x! - g.mpi.x, p.y! - g.mpi.y) + 2.25).toBeLessThanOrEqual(g.groupMm / 2 + 1e-9);
  });

  it("needs two shots with coordinates", () => {
    expect(groupStats([shot(1, 1)], 4.5)).toBeNull();
    expect(groupStats([shot(null, null), shot(null, null)], 4.5)).toBeNull();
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

describe("shotScore", () => {
  it("reads the decimal score from where the hole is, like SIUS", () => {
    expect(shotScore(airRifle, 0, 0)).toBe(10.9);
    // Ivica rupe tačno na liniji desetke = 10.0; desetinku dalje 9.9.
    expect(shotScore(airRifle, 2.5, 0)).toBe(10);
    expect(shotScore(airRifle, 2.75, 0)).toBe(9.9);
    const rapid = targetSpecFor("RFPM")!;
    expect(shotScore(rapid, -14.57, 1.53)).toBe(10.9);
    expect(shotScore(rapid, -0.82, 40.53)).toBe(10.3);
    expect(shotScore(rapid, 400, 0)).toBe(0);
  });
});

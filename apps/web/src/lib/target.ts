import type { Shot } from "@shootermarkt/db/schema";

/** ISSF meta u mm. Prečnik prstena n = tenMm + (10 - n) * stepMm. */
export interface TargetSpec { tenMm: number; stepMm: number; blackMm: number; caliberMm: number; innerTenMm: number | null; minViewRing: number }

const AIR_RIFLE: TargetSpec = { tenMm: 0.5, stepMm: 5, blackMm: 30.5, caliberMm: 4.5, innerTenMm: null, minViewRing: 9 };
const AIR_PISTOL: TargetSpec = { tenMm: 11.5, stepMm: 16, blackMm: 59.5, caliberMm: 4.5, innerTenMm: 5.0, minViewRing: 9 };
const SMALLBORE: TargetSpec = { tenMm: 10.4, stepMm: 16, blackMm: 112.4, caliberMm: 5.6, innerTenMm: 5.0, minViewRing: 9 };

// ponytail: 25 m i 50 m pištolj imaju druge mete — dodati spec kad zatreba, pogoci se već čuvaju.
export function targetSpecFor(disciplineCode: string): TargetSpec | null {
  if (/^AR[MW]$/.test(disciplineCode)) return AIR_RIFLE;
  if (/^AP[MW]$/.test(disciplineCode)) return AIR_PISTOL;
  if (/^(R3P|RPR)[MW]$/.test(disciplineCode)) return SMALLBORE;
  return null;
}

export const ringRadiusMm = (s: TargetSpec, ring: number) => (s.tenMm + (10 - ring) * s.stepMm) / 2;

/** Auto-zoom: najmanji ceo prsten sa radijusom ≥ extent * 1.3, ne uži od minViewRing. */
export function viewRadiusMm(s: TargetSpec, extentMm: number): number {
  const want = extentMm * 1.3;
  for (let ring = s.minViewRing; ring >= 1; ring--) if (ringRadiusMm(s, ring) >= want) return ringRadiusMm(s, ring);
  return ringRadiusMm(s, 1);
}

/** Srednja tačka pogotka i najveće rastojanje centar–centar; null za < 2 pogotka sa koordinatama. */
export function groupStats(shots: Shot[]): { mpi: { x: number; y: number }; groupMm: number } | null {
  const pts = shots.filter((s): s is Shot & { x: number; y: number } => s.x != null && s.y != null);
  if (pts.length < 2) return null;
  const mpi = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  let groupMm = 0;
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) groupMm = Math.max(groupMm, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
  return { mpi, groupMm };
}

export function scoreBand(s: number, decimals: boolean): "top" | "ten" | "nine" | "low" {
  if (decimals) return s >= 10.5 ? "top" : s >= 10 ? "ten" : s >= 9 ? "nine" : "low";
  return s >= 10 ? "top" : s >= 9 ? "nine" : "low";
}

import type { Shot } from "@shootermarkt/db/schema";

/** ISSF meta u mm. Prečnik prstena n = tenMm + (10 - n) * stepMm. */
export interface TargetSpec { tenMm: number; stepMm: number; blackMm: number; caliberMm: number; innerTenMm: number | null; minViewRing: number }

const AIR_RIFLE: TargetSpec = { tenMm: 0.5, stepMm: 5, blackMm: 30.5, caliberMm: 4.5, innerTenMm: null, minViewRing: 8 };
const AIR_PISTOL: TargetSpec = { tenMm: 11.5, stepMm: 16, blackMm: 59.5, caliberMm: 4.5, innerTenMm: 5.0, minViewRing: 8 };
const SMALLBORE: TargetSpec = { tenMm: 10.4, stepMm: 16, blackMm: 112.4, caliberMm: 5.6, innerTenMm: 5.0, minViewRing: 8 };

// ponytail: 25 m i 50 m pištolj imaju druge mete — dodati spec kad zatreba, pogoci se već čuvaju.
export function targetSpecFor(disciplineCode: string): TargetSpec | null {
  if (/^AR[MW]$/.test(disciplineCode)) return AIR_RIFLE;
  if (/^AP[MW]$/.test(disciplineCode)) return AIR_PISTOL;
  if (/^(R3P|RPR)[MW]$/.test(disciplineCode)) return SMALLBORE;
  return null;
}

export const ringRadiusMm = (s: TargetSpec, ring: number) => (s.tenMm + (10 - ring) * s.stepMm) / 2;

/** Auto-zoom: najmanji ceo prsten koji obuhvata sve pogotke (extent već uključuje kalibar), ne uži od minViewRing (8). */
export function viewRadiusMm(s: TargetSpec, extentMm: number): number {
  // 0.01 mm tolerancije: rupa tačno na liniji (npr. 8.7 na MK meti) ne sme da otvori širi krug zbog zaokruživanja.
  const want = extentMm - 0.01;
  for (let ring = s.minViewRing; ring >= 1; ring--) if (ringRadiusMm(s, ring) >= want) return ringRadiusMm(s, ring);
  return ringRadiusMm(s, 1);
}

/** Pogodak čiji je centar najbliži tački (mm, +y gore), ako je bliže od maxMm; za precizan hover kad su rupe nagurane. */
export function nearestShot(shots: Shot[], x: number, y: number, maxMm: number): number | null {
  let best: { n: number; d: number } | null = null;
  for (const s of shots) {
    if (s.x == null || s.y == null) continue;
    const d = Math.hypot(s.x - x, s.y - y);
    if (d <= maxMm && (!best || d < best.d)) best = { n: s.n, d };
  }
  return best?.n ?? null;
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

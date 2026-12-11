import type { Shot, ShotStage } from "@shootermarkt/db/schema";

/**
 * ISSF meta u mm. Prečnik prstena n = tenMm + (10 - n) * stepMm; prstenovi od 10 do lowestRing.
 * aimBar: bele vodoravne crte brzometne mete (levo i desno, od 5 do ~8 prstena).
 */
export interface TargetSpec {
  tenMm: number; stepMm: number; blackMm: number; caliberMm: number; innerTenMm: number | null;
  minViewRing: number; lowestRing: number; aimBar?: boolean;
}

const AIR_RIFLE: TargetSpec = { tenMm: 0.5, stepMm: 5, blackMm: 30.5, caliberMm: 4.5, innerTenMm: null, minViewRing: 8, lowestRing: 1 };
const AIR_PISTOL: TargetSpec = { tenMm: 11.5, stepMm: 16, blackMm: 59.5, caliberMm: 4.5, innerTenMm: 5.0, minViewRing: 8, lowestRing: 1 };
const SMALLBORE: TargetSpec = { tenMm: 10.4, stepMm: 16, blackMm: 112.4, caliberMm: 5.6, innerTenMm: 5.0, minViewRing: 8, lowestRing: 1 };
/** 25 m precizna (i 50 m pištolj): crno od 7 do 10. */
const PRECISION_PISTOL: TargetSpec = { tenMm: 50, stepMm: 50, blackMm: 200, caliberMm: 5.6, innerTenMm: 25, minViewRing: 8, lowestRing: 1 };
/** 25 m brza paljba: cela crna, prstenovi 10–5. */
const RAPID_FIRE: TargetSpec = { tenMm: 100, stepMm: 80, blackMm: 500, caliberMm: 5.6, innerTenMm: 50, minViewRing: 8, lowestRing: 5, aimBar: true };
// ponytail: 300 m kalibar varira (6–8 mm); 8 mm je ISSF merač, pa rupa može biti malo šira od stvarne.
const RIFLE_300: TargetSpec = { tenMm: 100, stepMm: 100, blackMm: 600, caliberMm: 8, innerTenMm: 50, minViewRing: 8, lowestRing: 1 };

export function targetSpecFor(code: string): TargetSpec | null {
  // ESC Solo (SOLOARM…) gađa na istoj meti kao disciplina.
  const disciplineCode = code.replace(/^SOLO/, "");
  if (/^AR(M|W|MT)$/.test(disciplineCode)) return AIR_RIFLE;
  if (/^AP(M|W|MT)$/.test(disciplineCode)) return AIR_PISTOL;
  if (/^(R3P|RPR)[MW]$/.test(disciplineCode)) return SMALLBORE;
  if (/^(R3P300|RPR300)[MW]$|^STR300$/.test(disciplineCode)) return RIFLE_300;
  if (/^FP[MW]$/.test(disciplineCode)) return PRECISION_PISTOL;
  if (/^(SP[MW]|RFP[MW])$/.test(disciplineCode)) return RAPID_FIRE;
  return null;
}

/** Sport pištolj: kvalifikacija je 30 hitaca precizne pa 30 brze paljbe (po rednom broju, radi i uživo). */
const SPORT_PISTOL = /^SP[MW]$/;
const PRECISION_SHOTS = 30;
export type TargetPart = { stage: "precision" | "rapid" | null; spec: TargetSpec; shots: Shot[] };

/** Mete za prikaz: jedna, osim kvalifikacije sport pištolja koja ima preciznu i brzometnu metu. */
export function targetsFor(disciplineCode: string, stage: ShotStage, shots: Shot[]): TargetPart[] {
  const spec = targetSpecFor(disciplineCode);
  if (!spec) return [];
  if (!SPORT_PISTOL.test(disciplineCode) || stage === "final") return [{ stage: null, spec, shots }];
  const parts: TargetPart[] = [
    { stage: "precision", spec: PRECISION_PISTOL, shots: shots.filter((s) => s.n <= PRECISION_SHOTS) },
    { stage: "rapid", spec: RAPID_FIRE, shots: shots.filter((s) => s.n > PRECISION_SHOTS) },
  ];
  return parts.filter((p) => p.shots.length > 0);
}

/**
 * Decimalni skor iz položaja rupe (kao SIUS): svaka desetinka je 1/10 širine prstena, mereno od ivice rupe;
 * najviše 10.9, van najnižeg prstena 0. Za finala koja SIUS boduje samo pogodak/promašaj (0/1).
 */
export function shotScore(spec: TargetSpec, x: number, y: number): number {
  const edge = Math.hypot(x, y) - spec.caliberMm / 2;
  const v = Math.min(10.9, Math.floor((10 + (spec.tenMm / 2 - edge) / (spec.stepMm / 2)) * 10 + 1e-6) / 10);
  return v < spec.lowestRing ? 0 : v;
}

export const ringRadiusMm = (s: TargetSpec, ring: number) => (s.tenMm + (10 - ring) * s.stepMm) / 2;

/** Auto-zoom: najmanji ceo prsten koji obuhvata sve pogotke (extent već uključuje kalibar), ne uži od minViewRing (8). */
export function viewRadiusMm(s: TargetSpec, extentMm: number): number {
  // 0.01 mm tolerancije: rupa tačno na liniji (npr. 8.7 na MK meti) ne sme da otvori širi krug zbog zaokruživanja.
  const want = extentMm - 0.01;
  for (let ring = s.minViewRing; ring >= s.lowestRing; ring--) if (ringRadiusMm(s, ring) >= want) return ringRadiusMm(s, ring);
  return ringRadiusMm(s, s.lowestRing);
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

/**
 * Srednja tačka pogotka (MPI) i prečnik kruga oko nje koji obuhvata spoljne ivice svih rupa:
 * 2 × (najdalji centar od MPI + polovina kalibra). Kod asimetrične grupe krug viri na lakoj strani, ali nijedna rupa ne viri iz njega.
 * null za < 2 pogotka sa koordinatama.
 */
export function groupStats(shots: Shot[], caliberMm: number): { mpi: { x: number; y: number }; groupMm: number } | null {
  const pts = shots.filter((s): s is Shot & { x: number; y: number } => s.x != null && s.y != null);
  if (pts.length < 2) return null;
  const mpi = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  const farthest = Math.max(...pts.map((p) => Math.hypot(p.x - mpi.x, p.y - mpi.y)));
  return { mpi, groupMm: 2 * farthest + caliberMm };
}

// SiusData monitor port (AuxMonPort): one text block per lane from the relay, `_TYPE;laneIdx;lane;0;…` lines,
// first line = the lane's last _NAME. Verified only on the SiusData simulator (2026-12-11): field meanings below
// are what the simulator showed, so anything unsure drops the shot (fail-safe) and the raw text is kept for a fix.
import type { LiveShot } from './odf.ts';

export type SdLane = {
  lane: string;
  bib: string;
  name: string;
  shots: LiveShot[]; // match shots only, numbered in firing order
  target: 'rifle' | 'pistol' | null; // from where the shots hit vs their value; null = no coordinates
};

const SIGHTER = 32; // _SHOT flags bit on the simulator's sighter
const INNER = 512; // _SHOT flags bit on an inner ten

export function parseSdLane(text: string): SdLane | null {
  let lane = '';
  let bib = '';
  let name = '';
  let match = true; // _GRPH tells sighters (0) from match (1); without one, the flag alone decides
  const shots: LiveShot[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(';');
    if (f.length < 3) continue;
    lane ||= f[2];
    if (f[0] === '_NAME') {
      // real SIUS: _NAME;lane;fp;BIB;0;name (seen 2026-12-12); the simulator writes 0 there and the bib one field later
      const b = (f[3] ?? '').trim() !== '0' && (f[3] ?? '').trim() !== '' ? f[3].trim() : (f[4] ?? '').trim();
      if (b !== bib) shots.length = 0; // another shooter on the lane
      bib = b;
      name = (f[5] ?? '').trim().slice(0, 100);
    } else if (f[0] === '_GRPH' && f.length > 9) {
      match = f[9] !== '0'; // group: 0 = sighters, 1, 2, … = match series (real SIUS, 2026-12-12)
    } else if (f[0] === '_SHOT' && f.length > 15) {
      const flags = Number(f[9]);
      // pistol: f[10] whole value, f[11] tenths (9;94); rifle: f[10] tenths, f[11] 0 (105;0) — real SIUS, 2026-12-12
      const tenths = Number(f[11]) || Number(f[10]);
      // 3 = the shooter's own shot (10 = cross shot, 12 = illegal)
      if (f[7] !== '3' || !match || !Number.isInteger(flags) || flags & SIGHTER || !Number.isInteger(tenths) || tenths < 0 || tenths > 109) continue;
      const x = Number(f[14]) * 1000;
      const y = Number(f[15]) * 1000;
      const xy = Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0);
      const s = tenths / 10;
      shots.push({
        n: shots.length + 1, s, w: Math.floor(s), i: (flags & INNER) !== 0,
        x: xy ? Math.round(x * 100) / 100 : null, y: xy ? Math.round(y * 100) / 100 : null, t: (f[6] ?? '').slice(0, 40) || null,
      });
    }
  }
  if (!/^\d{1,6}$/.test(bib) || Number(bib) === 0) return null;
  return { lane, bib, name, shots: shots.slice(0, 200), target: targetOf(shots) };
}

/**
 * Rifle or pistol from distance vs value: a tenth of a ring is 0.25 mm on the 10 m rifle target and 0.8 mm on the
 * pistol target, so a 9.9 sits ~2.5 mm from the centre on one and ~8 mm on the other.
 */
export function targetOf(shots: LiveShot[]): SdLane['target'] {
  let rifle = 0;
  let pistol = 0;
  let n = 0;
  for (const s of shots) {
    if (s.x == null || s.y == null || s.s < 1) continue;
    const r = Math.hypot(s.x, s.y);
    rifle += Math.abs(r - (10.9 - s.s) * 2.5);
    pistol += Math.abs(r - (10.9 - s.s) * 8);
    n++;
  }
  return n === 0 ? null : rifle < pistol ? 'rifle' : 'pistol';
}

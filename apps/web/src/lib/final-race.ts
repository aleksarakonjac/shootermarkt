export type RaceInput = { id: number; cumulative: (number | null)[] };
export type RaceLine = { id: number; gaps: (number | null)[] };

const round1 = (v: number) => Math.round(v * 10) / 10 + 0; // + 0: -0 → 0

/**
 * Zaostatak za vođstvom posle svakog koraka finala (vodeći = 0, ostali negativno).
 * Eliminisani strelac nema vrednost od koraka u kom je ispao; koraci koje još niko nije gađao se odsecaju.
 */
export function gapsToLeader(rows: RaceInput[]): RaceLine[] {
  const steps = Math.max(0, ...rows.map((r) => r.cumulative.length));
  const leaders: number[] = [];
  for (let i = 0; i < steps; i++) {
    const vals = rows.map((r) => r.cumulative[i]).filter((v): v is number => v != null && Number.isFinite(v));
    if (vals.length === 0) break;
    leaders.push(Math.max(...vals));
  }
  return rows.map((r) => ({
    id: r.id,
    gaps: leaders.map((lead, i) => {
      const v = r.cumulative[i];
      return v != null && Number.isFinite(v) ? round1(v - lead) : null;
    }),
  }));
}

/**
 * Koliko strelaca ostaje posle koraka `c` (0-based) finala od 8. Izvedeno iz završenih SIUS finala
 * (dužine po plasmanu): AR/AP [9,9,8,7,6,5,4,3], SP [10,10,9,…,4], RFPM [8,8,7,6,5,4,3,3],
 * R3P [9,9,8,7,6,5,4,4]. Nepoznata disciplina → null (bez oznake ispadanja).
 */
function survivorsAfter(code: string, c: number): number | null {
  if (/^(AR|AP)[MW]$/.test(code)) return c < 2 ? 8 : 9 - c;
  if (/^SP[MW]$/.test(code)) return c < 3 ? 8 : 10 - c;
  if (code === "RFPM") return c < 2 ? 8 : c === 2 ? 6 : 8 - c;
  if (/^R3P[MW]$/.test(code)) return c < 3 ? 8 : c === 3 ? 6 : 9 - c;
  return null;
}

export type Standing = { gap: number | null; eliminated: boolean; danger: boolean };

/**
 * Stanje finala po redu (redovi po plasmanu, kumulativi po koraku). `gap`: zaostatak za strelcem
 * iznad na poslednjem koraku koji je ovaj gađao. Dok traje: `eliminated` = ispao ranije,
 * `danger` = ispao bi da se korak sad završi (izjednačeni na granici svi).
 */
export function finalStandings(code: string, rows: number[][], live: boolean): Standing[] {
  const full = Math.max(0, ...rows.map((r) => r.length));
  const alive = rows.filter((r) => r.length === full);
  const keep = rows.length === 8 && full > 0 ? survivorsAfter(code, full - 1) : null;
  const cut = live && keep != null && alive.length > keep
    ? alive.map((r) => r[full - 1]).sort((a, b) => b - a)[keep]
    : null;
  return rows.map((r, i) => ({
    gap: i === 0 || r.length === 0 || rows[i - 1][r.length - 1] == null ? null : round1(rows[i - 1][r.length - 1] - r[r.length - 1]),
    eliminated: live && r.length < full,
    danger: cut != null && r.length === full && r[full - 1] <= cut,
  }));
}

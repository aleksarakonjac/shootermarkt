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

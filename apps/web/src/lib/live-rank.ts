// Bez serverskih import-a: koristi ga i server (lib/relay) i stranica takmičenja dok meč traje.
import type { LiveRow } from "@shootermarkt/sius-relay/odf";

export type RankRow = Pick<LiveRow, "rank" | "sortOrder" | "total" | "inners" | "series" | "shotNum" | "irm" | "planned">;

const byScore = (a: RankRow, b: RankRow) => {
  if (a.total == null || b.total == null) return (a.total == null ? 1 : 0) - (b.total == null ? 1 : 0);
  if (b.total !== a.total) return b.total - a.total;
  if ((b.inners ?? 0) !== (a.inners ?? 0)) return (b.inners ?? 0) - (a.inners ?? 0);
  for (let i = Math.max(a.series.length, b.series.length) - 1; i >= 0; i--) {
    if ((b.series[i] ?? 0) !== (a.series[i] ?? 0)) return (b.series[i] ?? 0) - (a.series[i] ?? 0);
  }
  return 0;
};

/** Hitaca u kvalifikacijama 10 m kad ih ODF ne navede. */
const QUAL_SHOTS = 60;
/**
 * Koliko hitaca vredi prosek cele liste pri predviđanju: posle prve serije prosek strelca nosi pola težine,
 * posle tri serije tri četvrtine. Izmereno na 187 kvalifikacija u bazi (2026-12-11): 10 daje najmanju grešku;
 * plasman posle 2 serije promaši u proseku 13 mesta, a po trenutnom zbiru 27.
 */
const PRIOR_SHOTS = 10;

/**
 * Plasman dok meč traje, po predviđenom krajnjem rezultatu (zbir + preostali hici × očekivani prosek), da strelci
 * kasnije smene ne stoje na dnu. Ko je završio, predviđanje mu je stvarni rezultat, pa na kraju ostaje običan rang.
 */
export function rankLive<T extends RankRow>(rows: T[]): T[] {
  // Nije počeo: SiusRank mu ume da pošalje 0 — to nije rezultat.
  const list = rows.map((r) => (!r.irm && !r.shotNum && r.total === 0 ? { ...r, total: null } : r));
  const planned = Math.max(0, ...list.map((r) => r.planned ?? 0)) || QUAL_SHOTS;
  const started = list.filter((r) => !r.irm && r.total != null).map((r) => {
    const of = Math.max(planned, r.shotNum ?? 0);
    return { row: { ...r, planned: of }, total: r.total!, of, fired: r.shotNum || of };
  });
  const avg = started.reduce((a, s) => a + s.total, 0) / (started.reduce((a, s) => a + s.fired, 0) || 1);
  const ranked = started
    .map((s) => ({ row: s.row, expected: s.total + ((s.of - s.fired) * (s.total + PRIOR_SHOTS * avg)) / (s.fired + PRIOR_SHOTS) }))
    .sort((a, b) => (Math.abs(b.expected - a.expected) > 1e-6 ? b.expected - a.expected : byScore(a.row, b.row)))
    .map(({ row }, i) => ({ ...row, rank: i + 1 }));
  const rest = list.filter((r) => r.irm || r.total == null).map((r) => ({ ...r, rank: null }));
  return [...ranked, ...rest].map((r, i) => ({ ...r, sortOrder: i + 1 }));
}

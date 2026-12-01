type Meet = { competitionId: number; date: string };

/**
 * Zajednički mečevi dva strelca u jednoj disciplini, najnoviji prvi.
 * Meč = takmičenje + datum (datum eventa kad postoji): dan sa danom, a isti nastup
 * upisan na više lista (seniorska + juniorska) broji se jednom.
 */
export function commonMeets<T extends Meet>(first: T[], second: T[]): { m1: T; m2: T }[] {
  const byKey = (matches: T[]) => new Map(matches.map((m) => [`${m.competitionId}:${m.date}`, m]));
  const other = byKey(second);
  return [...byKey(first)]
    .flatMap(([key, m1]) => {
      const m2 = other.get(key);
      return m2 ? [{ m1, m2 }] : [];
    })
    .sort((a, b) => b.m1.date.localeCompare(a.m1.date));
}

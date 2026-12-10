import { relayCategory } from "@/lib/relay";

export type StartEntry = { bib: string; group: string; birthYear: number | null; firstName: string; lastName: string; nation: string };
export type StartListResult = { entries: StartEntry[]; /** Brojevi koji imaju dve različite grupe — izostavljeni. */ conflicts: string[]; /** Brojevi bez prepoznate grupe. */ noGroup: string[] };

const norm = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/[čć]/g, "c").replace(/š/g, "s").replace(/ž/g, "z").replace(/đ/g, "dj").replace(/\s+/g, " ");
const BIB = /^(start(ni)? ?(number|no\.?|nr\.?|broj|br\.?)|bib( ?(no\.?|number))?|st\.? ?br\.?)$/;
/** Kolone koje mogu da nose grupu; važi ona čije vrednosti stvarno jesu grupe ("Category: Women" otpada). */
const GROUP = /^(c1|groups?|grupa|category|kategorija|class|klasa|age ?(group|category)|uzrast)$/;
const YEAR = /^(year|yob|birth ?year|godiste|god\.?|year of birth)$/;

const LAST = /^(name|last ?name|surname|family ?name|prezime)$/;
const FIRST = /^(first ?name|given ?name|ime)$/;
const NATION = /^(nation|noc|country|nacija|drzava|zemlja)$/;

/** Grupa kakvu relay razume (U16, Juniori, Seniori…); prazno i sve drugo → null. */
const groupOf = (v: unknown) => {
  const g = String(v ?? "").trim();
  return g && relayCategory(g) ? g.toUpperCase() : null;
};

/**
 * Prijave / startna lista (svi listovi Excel-a ili CSV) → grupa po startnom broju. Listovi bez kolona
 * startni broj + grupa se preskaču. Grupa se ne pogađa: broj sa dve različite grupe izostaje.
 */
export function parseStartList(sheets: unknown[][][]): StartListResult {
  const groups = new Map<string, Set<string>>();
  const years = new Map<string, number>();
  const names = new Map<string, { firstName: string; lastName: string; nation: string }>();
  const bibs = new Set<string>();
  for (const rows of sheets) {
    const h = rows.findIndex((r) => r.some((c) => BIB.test(norm(c))) && r.some((c) => GROUP.test(norm(c))));
    if (h < 0) continue;
    const head = rows[h].map(norm);
    const body = rows.slice(h + 1);
    const bibCol = head.findIndex((c) => BIB.test(c));
    const yearCol = head.findIndex((c) => YEAR.test(c));
    const [lastCol, firstCol, nationCol] = [LAST, FIRST, NATION].map((re) => head.findIndex((c) => re.test(c)));
    const cell = (r: unknown[], i: number) => (i >= 0 ? String(r[i] ?? "").trim() : "");
    const groupCol = head
      .map((c, i) => ({ i, hits: GROUP.test(c) ? body.filter((r) => groupOf(r[i])).length : 0 }))
      .reduce((a, b) => (b.hits > a.hits ? b : a));
    if (groupCol.hits === 0) continue;
    for (const r of body) {
      const bib = String(r[bibCol] ?? "").trim();
      if (!/^\d{1,6}$/.test(bib)) continue;
      bibs.add(bib);
      const g = groupOf(r[groupCol.i]);
      if (g) groups.set(bib, (groups.get(bib) ?? new Set()).add(g));
      if (lastCol >= 0 && firstCol >= 0) names.set(bib, { lastName: cell(r, lastCol), firstName: cell(r, firstCol), nation: cell(r, nationCol).toUpperCase() });
      const y = Number(r[yearCol]);
      if (yearCol >= 0 && y > 1900 && y < 2100) years.set(bib, y);
    }
  }
  return {
    entries: [...groups].filter(([, g]) => g.size === 1).map(([bib, g]) => ({ bib, group: [...g][0], birthYear: years.get(bib) ?? null, ...(names.get(bib) ?? { firstName: "", lastName: "", nation: "" }) })),
    conflicts: [...groups].filter(([, g]) => g.size > 1).map(([bib]) => bib),
    noGroup: [...bibs].filter((b) => !groups.has(b)),
  };
}

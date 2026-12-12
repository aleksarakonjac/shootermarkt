import { relayCategory } from "@/lib/relay";

export type StartEntry = { bib: string; group: string; birthYear: number | null; firstName: string; lastName: string; nation: string; /** ARM/ARW/APM/APW, null = nepoznata */ discipline: string | null };
export type StartListResult = {
  entries: StartEntry[];
  /** Brojevi sa dve grupe (npr. subota juniori, nedelja seniori), ali jednom disciplinom: grupa se ne pogađa, disciplina važi. */
  disciplineOnly: Omit<StartEntry, "group">[]; /** Brojevi koji imaju dve različite grupe — izostavljeni. */ conflicts: string[]; /** Brojevi bez prepoznate grupe. */ noGroup: string[] };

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
 * Kategorija i disciplina iz vrednosti u redu, ma u kojoj koloni (domaći Excel ih piše u "Relay"/"Comment" i ume da ih
 * zameni): M / W / JM / JW, AR60 / AP60 / AR / AP, ili ceo kod (ARJM). Junior = J.
 */
function rowCodes(cells: string[]): { group: string | null; discipline: string | null } {
  let sex: string | null = null;
  let junior = false;
  let kind: string | null = null;
  for (const raw of cells) {
    const c = raw.trim().toUpperCase();
    const cat = /^(J)?([MW])$/.exec(c);
    const code = /^A([RP])(J)?([MW])$/.exec(c);
    const disc = /^A([RP])(40|60)?$/.exec(c);
    if (cat) [junior, sex] = [!!cat[1], cat[2]];
    else if (code) [kind, junior, sex] = [`A${code[1]}`, !!code[2], code[3]];
    else if (disc) kind = `A${disc[1]}`;
  }
  return { group: sex ? (junior ? "JUNIORI" : "SENIORI") : null, discipline: kind && sex ? kind + sex : null };
}

/**
 * Prijave / startna lista (svi listovi Excel-a ili CSV) → grupa po startnom broju. Listovi bez kolona
 * startni broj + grupa se preskaču. Grupa se ne pogađa: broj sa dve različite grupe izostaje.
 */
export function parseStartList(sheets: unknown[][][]): StartListResult {
  const groups = new Map<string, Set<string>>();
  const years = new Map<string, number>();
  const disciplines = new Map<string, Set<string>>();
  const names = new Map<string, { firstName: string; lastName: string; nation: string }>();
  const bibs = new Set<string>();
  for (const rows of sheets) {
    const h = rows.findIndex((r) => r.some((c) => BIB.test(norm(c))));
    if (h < 0) continue;
    const head = rows[h].map(norm);
    const body = rows.slice(h + 1);
    const bibCol = head.findIndex((c) => BIB.test(c));
    const yearCol = head.findIndex((c) => YEAR.test(c));
    let [lastCol, firstCol] = [LAST, FIRST].map((re) => head.findIndex((c) => re.test(c)));
    const nationCol = head.findIndex((c) => NATION.test(c));
    // "Lastname" + "Name": tada je "Name" ime
    const surname = head.findIndex((c) => /^(last ?name|surname|family ?name|prezime)$/.test(c));
    if (firstCol < 0 && surname >= 0 && head.includes("name")) [lastCol, firstCol] = [surname, head.indexOf("name")];
    const cell = (r: unknown[], i: number) => (i >= 0 ? String(r[i] ?? "").trim() : "");
    const groupCol = head
      .map((c, i) => ({ i, hits: GROUP.test(c) ? body.filter((r) => groupOf(r[i])).length : 0 }))
      .reduce((a, b) => (b.hits > a.hits ? b : a));
    const codes = body.map((r) => rowCodes(r.filter((_, i) => i !== bibCol).map((c) => String(c ?? ""))));
    if (groupCol.hits === 0 && !codes.some((c) => c.group)) continue; // list bez grupa (npr. samo raspored)
    for (const [k, r] of body.entries()) {
      const bib = String(r[bibCol] ?? "").trim();
      if (!/^\d{1,6}$/.test(bib)) continue;
      bibs.add(bib);
      const g = (groupCol.hits > 0 ? groupOf(r[groupCol.i]) : null) ?? codes[k].group;
      if (codes[k].discipline) disciplines.set(bib, (disciplines.get(bib) ?? new Set()).add(codes[k].discipline!));
      if (g) groups.set(bib, (groups.get(bib) ?? new Set()).add(g));
      if (lastCol >= 0 && firstCol >= 0) names.set(bib, { lastName: cell(r, lastCol), firstName: cell(r, firstCol), nation: cell(r, nationCol).toUpperCase() });
      const y = Number(r[yearCol]);
      if (yearCol >= 0 && y > 1900 && y < 2100) years.set(bib, y);
    }
  }
  const entry = (bib: string) => ({
    bib, birthYear: years.get(bib) ?? null, ...(names.get(bib) ?? { firstName: "", lastName: "", nation: "" }),
    // dve različite discipline za isti broj: ne pogađa se
    discipline: disciplines.get(bib)?.size === 1 ? [...disciplines.get(bib)!][0] : null,
  });
  return {
    entries: [...groups].filter(([, g]) => g.size === 1).map(([bib, g]) => ({ ...entry(bib), group: [...g][0] })),
    disciplineOnly: [...groups].filter(([, g]) => g.size > 1).map(([bib]) => entry(bib)).filter((e) => e.discipline),
    conflicts: [...groups].filter(([, g]) => g.size > 1).map(([bib]) => bib),
    noGroup: [...bibs].filter((b) => !groups.has(b)),
  };
}

/**
 * SiusRank startna lista jednog događaja: Exports/10m/<EV>/3_QUAL/<EV>.Q.stl.csv (npr. ARJM.Q.stl.csv). Bez zaglavlja,
 * ";bib;"PREZIME";"Ime";"PREZIME Ime";"SRB";…". Događaj iz imena fajla daje disciplinu i kategoriju (J = juniori).
 * Sigurnije od ručnog Excel-a: to je baš ono što SiusRank gađa.
 */
export function parseStl(fileName: string, text: string): { event: string; entries: StartEntry[] } | null {
  const m = /(?:^|[\\/])(A([RP])(J)?([MW]))\.Q\.stl\.csv$/i.exec(fileName);
  if (!m) return null;
  const [event, kind, junior, sex] = [m[1].toUpperCase(), m[2].toUpperCase(), !!m[3], m[4].toUpperCase()];
  const seen = new Set<string>();
  const entries: StartEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const f = line.split(";").map((c) => c.trim().replace(/^"|"$/g, "").trim());
    const bib = f[1] ?? "";
    if (!/^\d{1,6}$/.test(bib) || seen.has(bib)) continue;
    seen.add(bib);
    entries.push({
      bib, group: junior ? "JUNIORI" : "SENIORI", birthYear: null, lastName: f[2] ?? "", firstName: f[3] ?? "",
      nation: /^[A-Z]{3}$/i.test(f[5] ?? "") ? f[5].toUpperCase() : "", discipline: `A${kind}${sex}`,
    });
  }
  return { event, entries };
}

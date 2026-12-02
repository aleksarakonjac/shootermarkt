import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * Poklapanje imena srpskih strelaca preko različitih zapisa istog imena.
 *
 * Isti strelac se u izvorima piše različito:
 *   - SSS bilten (PDF):  "Đorđe"  ili  "Djordje"  (đ → dj)
 *   - ISSF baza (ASCII): "Dorde"                   (đ → d, akcenti skinuti)
 *
 * Rešenje: svedi sve na jedinstven "fold" ključ (bez akcenata, đ/dj → d),
 * pa poredi. Za blizu-ali-ne-identično → fuzzy predlog koji admin potvrđuje.
 */

/** Svodi ime na kanonski ključ za poređenje. */
export function foldName(s: string): string {
  return s
    .normalize("NFD")                    // razdvoji akcente (č → c + kombinujući znak)
    .replace(/[\u0300-\u036f]/g, "")     // skini kombinujuće akcente
    .toLowerCase()
    .replace(/đ/g, "d")             // đ (U+0111) → d; ne dekomponuje se kroz NFD
    .replace(/dj/g, "d")                 // "dj" (transliteracija đ) → d
    .replace(/[^a-z]/g, "");             // ostavi samo slova
}

/**
 * Isti ključ kao foldName, izračunat u Postgres-u — za predfiltriranje kandidata u bazi
 * umesto učitavanja cele tabele. Mora ostati u skladu sa foldName (proveriti nad svim strelcima pri izmeni).
 */
export function foldNameSql(column: SQLWrapper): SQL<string> {
  return sql<string>`regexp_replace(replace(translate(lower(regexp_replace(normalize(${column}, NFD), '[̀-ͯ]', '', 'g')), 'Đđ', 'dd'), 'dj', 'd'), '[^a-z]', '', 'g')`;
}

/** Kanonski ključ celog imena (prezime + ime), redosled-nezavisan po delovima. */
export function nameKey(firstName: string, lastName: string): string {
  return `${foldName(lastName)}|${foldName(firstName)}`;
}

/** Levenshtein rastojanje (za fuzzy tier). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

export type MatchCandidate = {
  id: number;
  firstName: string;
  lastName: string;
  previousLastNames?: string[] | null;
  /** Varijante imena iz spojenih duplikata ("Mariam" uz "Mariami") */
  previousFirstNames?: string[] | null;
  nationality?: string | null;
  /** Broj rezultata u bazi — razrešava dvosmislenu varijantu imena (aktivan strelac pre neaktivnog imenjaka). */
  resultCount?: number | null;
  issfId?: string | null;
  birthYear?: number | null;
  gender?: string | null;
};

/** Najviše godina (godina takmičenja − godište) po uzrasnoj kategoriji; ostale nemaju granicu. */
const MAX_AGE: Record<string, number> = { pionir: 14, kadet: 16, mladji_junior: 18, junior: 21, mladji_senior: 23 };

/**
 * Kategorija nastupa i njegov datum (YYYY-MM-DD ili Date), plus ono što izvor zna o strelcu
 * (pol iz discipline, godište iz ODF BirthDate). Kandidat sa drugim polom ili godištem je druga osoba.
 */
export type AgeContext = { category?: string | null; date?: string | Date | null; gender?: string | null; birthYear?: number | null };
export type MatchOptions = { exactOnly?: boolean; age?: AgeContext };

/** Prestar za kategoriju — po imenu je to imenjak. Bez godišta, datuma ili granice niko nije prestar. */
function tooOld({ birthYear }: MatchCandidate, { category, date }: AgeContext) {
  const max = MAX_AGE[category ?? ""];
  return !!max && !!birthYear && !!date && new Date(date).getUTCFullYear() - birthYear > max;
}

/** Nepoznat pol/godište (kod kandidata ili u izvoru) nikog ne isključuje. */
function otherPerson(c: MatchCandidate, { gender, birthYear }: AgeContext) {
  return (!!gender && !!c.gender && c.gender !== gender) || (!!birthYear && !!c.birthYear && c.birthYear !== birthYear);
}

export type MatchResult =
  | { kind: "exact"; id: number }
  | { kind: "suggestion"; id: number; name: string }
  | { kind: "none" };

/** ISSF ID počinje sa "SH". SIUS identifikator je najčešće ISSF ID, a nekad lokalni broj organizatora. */
export const asIssfId = (id: string | null | undefined) => (id?.startsWith("SH") ? id : null);

/**
 * Poklapanje kad izvor daje ID strelca (SIUS, ISSF): ISSF ID odlučuje. Po imenu se traži samo među
 * strelcima bez ISSF ID-a — kandidat sa drugim ID-em je druga osoba (imenjak). Bez ID-a = matchShooter.
 */
export function matchAthlete(
  id: string | null | undefined,
  first: string,
  last: string,
  noc: string | null,
  existing: MatchCandidate[],
  options?: MatchOptions
): MatchResult {
  const issfId = asIssfId(id);
  if (!issfId) return matchShooter(first, last, noc, existing, options);
  const linked = existing.find((c) => c.issfId === issfId);
  if (linked) return { kind: "exact", id: linked.id };
  return matchShooter(first, last, noc, existing.filter((c) => !asIssfId(c.issfId)), options);
}

/**
 * Nađi poklapanje za strelca iz biltena među postojećima.
 * - exact:      isti fold-ključ (trenutno ili ranije prezime) + kompatibilna nacija → auto-poveži
 * - suggestion: isto prezime (fold), ime blizu (edit ≤ 2) → admin potvrđuje
 * - none:       novi strelac
 */
export function matchShooter(
  first: string,
  last: string,
  noc: string | null,
  existing: MatchCandidate[],
  /** exactOnly: samo tačno ime, bezbedno i nad delom tabele (varijante traže sve strelce te države). */
  { exactOnly = false, age }: MatchOptions = {}
): MatchResult {
  if (age) existing = existing.filter((c) => !tooOld(c, age) && !otherPerson(c, age));
  const fLast = foldName(last);
  const fFirst = foldName(first);
  const nation = normalizeNoc(noc);
  const nocOk = (c: MatchCandidate) =>
    !c.nationality || !nation || normalizeNoc(c.nationality) === nation || nation === "SRB" || nation === "AIN";

  const lastMatches = (c: MatchCandidate) =>
    foldName(c.lastName) === fLast || !!c.previousLastNames?.some((p) => foldName(p) === fLast);
  const firstNames = (c: MatchCandidate) => [c.firstName, ...(c.previousFirstNames ?? [])];

  // 1. Exact fold-ključ
  const exact = existing.find((c) => lastMatches(c) && firstNames(c).some((f) => foldName(f) === fFirst) && nocOk(c));
  if (exact) return { kind: "exact", id: exact.id };
  if (exactOnly) return { kind: "none" };

  // 2. Varijanta zapisa istog imena, ista država (ne SRB/AIN izuzetak): skraćeno ime ili prezime
  //    ("FIORI Peter" = "FIORI Peter Matthew", "VIDAL Daniel" = "VIDAL MOLINA Daniel Andres"),
  //    ß/ü transkripcija ("WEIß" = "WEISS", "BÜHLMEYER" = "BUEHLMEYER"), drugi redosled ili podela imena.
  //    Auto-poveži samo kad je kandidat jedinstven.
  const wLast = nameWords(last);
  const wFirst = nameWords(first);
  const wFull = [...wLast, ...wFirst].sort().join(" ");
  const variants = existing.filter((c) =>
    !!nation && normalizeNoc(c.nationality) === nation
    && (
      ([c.lastName, ...(c.previousLastNames ?? [])].some((l) => sameOrPrefix(nameWords(l), wLast))
        && firstNames(c).some((f) => sameOrPrefix(nameWords(f), wFirst)))
      // iste reči punog imena, drugačije presečeno na prezime/ime ("HO XIU" "YI" = "HO" "Xiu Yi")
      || [...nameWords(c.lastName), ...nameWords(c.firstName)].sort().join(" ") === wFull
    ));
  if (variants.length === 1) return { kind: "exact", id: variants[0].id };
  // "FIORI Peter" → Peter Matthew (puca) a ne Peter Louis (bez ijednog rezultata)
  const active = variants.filter((c) => (c.resultCount ?? 0) > 0);
  if (active.length === 1) return { kind: "exact", id: active[0].id };

  // 3. Fuzzy: isto prezime, ime blizu
  let best: { c: MatchCandidate; d: number } | null = null;
  for (const c of existing) {
    if (!lastMatches(c) || !nocOk(c)) continue;
    const d = editDistance(fFirst, foldName(c.firstName));
    if (d <= 2 && (!best || d < best.d)) best = { c, d };
  }
  if (best) return { kind: "suggestion", id: best.c.id, name: `${best.c.lastName} ${best.c.firstName}` };
  if (variants.length > 1) return { kind: "suggestion", id: variants[0].id, name: `${variants[0].lastName} ${variants[0].firstName}` };

  return { kind: "none" };
}

/** Regionalni timovi u rezultatima (SIUS: bavarski strelci kao "BAY") → država. */
export const NOC_ALIASES: Record<string, string> = { BAY: "GER" };

export function normalizeNoc(noc: string | null | undefined): string | null {
  const code = noc?.trim().toUpperCase();
  return code ? NOC_ALIASES[code] ?? code : null;
}

/**
 * Reči imena za tolerantno poređenje: ß → ss, ł/ø/æ (NFD ih ne razlaže), nemačka transkripcija ae/oe/ue = ä/ö/ü.
 * Namerno odvojeno od foldName — foldNameSql indeksi u bazi moraju ostati isti.
 */
function nameWords(s: string): string[] {
  return s.replace(/ß/g, "ss").replace(/[łŁ]/g, "l").replace(/[øØ]/g, "o").replace(/[æÆ]/g, "ae").split(/[\s-]+/)
    .map((w) => foldName(w).replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u"))
    .filter(Boolean);
}

/** Iste reči (bilo kojim redom) ili je kraće ime početak dužeg, reč po reč ("ana" ≠ "anastasija"). */
function sameOrPrefix(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false;
  if (a.length === b.length && [...a].sort().join(" ") === [...b].sort().join(" ")) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.every((w, i) => long[i] === w);
}

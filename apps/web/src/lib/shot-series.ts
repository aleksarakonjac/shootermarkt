import type { Shot, ShotStage } from "@shootermarkt/db/schema";
import { qualHasDecimals } from "@shootermarkt/db/pdf-import-types";

/** 25m finala koja se boduju pogocima (pogodak/promašaj), ne decimalama: sport pištolj i brza paljba. */
const HIT_FINALS = new Set(["SPW", "SPM", "RFPM"]);
export const isHitFinal = (disciplineCode: string | null | undefined) => HIT_FINALS.has(disciplineCode ?? "");

/**
 * Pogoci u decimalama: finale (osim 25m finala na pogotke), a kvalifikacija/eliminacija kao kvalifikacija
 * discipline (jedino pravilo, `qualHasDecimals`).
 */
export const shotScoresDecimal = (disciplineCode: string, stage: ShotStage): boolean =>
  stage === "final" ? !HIT_FINALS.has(disciplineCode) : qualHasDecimals(disciplineCode.replace(/^SOLO/, ""));

/**
 * Faze koje SIUS boduje kao pogodak (1) / promašaj (0): 25m finala (granica 10.2 sport pištolj, 9.7 brza paljba)
 * i ESC Solo mečevi za medalju (granicu ne znamo, pa samo SIUS odlučuje). null = obično bodovanje.
 */
export function hitScoring(disciplineCode: string, stage: ShotStage): { threshold: number | null } | null {
  if (stage !== "final") return null;
  if (disciplineCode === "RFPM") return { threshold: 9.7 };
  if (HIT_FINALS.has(disciplineCode)) return { threshold: 10.2 };
  if (disciplineCode.startsWith("SOLO")) return { threshold: null };
  return null;
}

export type Position = "kneeling" | "prone" | "standing";

/** Grupa pogodaka za izbor serije na meti: jedna ili više SIUS grupa (g). */
export type SeriesGroup = {
  key: string;
  /** Kratak tekst dugmeta ("1", "10", "Elim."). */
  label: string;
  /** Pun naziv za tooltip i čitač ekrana ("Ležeći 2", "Stojeći – eliminacija"). */
  title: string;
  /** Stav (samo trostav): natpis iznad dugmadi istog stava. */
  position?: Position;
  gs: number[];
};

export const POSITION_NAME: Record<Position, { sr: string; en: string }> = {
  kneeling: { sr: "Klečeći", en: "Kneeling" },
  prone: { sr: "Ležeći", en: "Prone" },
  standing: { sr: "Stojeći", en: "Standing" },
};

/**
 * Serije za izbor na meti. Uzastopne grupe od po jednog hica na kraju finala (eliminacija) spajaju se u jednu.
 * Trostav (R3P*) dobija stavove: kvalifikacija 2 × klečeći, ležeći, stojeći; finale klečeći, ležeći, 2 × stojeći + eliminacija.
 * Sve ostalo (vazdušno oružje, nepoznat raspored) su brojevi 1, 2, 3…
 */
export function seriesGroups(disciplineCode: string, stage: ShotStage, shots: Shot[], en: boolean): SeriesGroup[] {
  const order: number[] = [];
  const size = new Map<number, number>();
  for (const s of shots) {
    if (!size.has(s.g)) order.push(s.g);
    size.set(s.g, (size.get(s.g) ?? 0) + 1);
  }
  let tail = order.length;
  if (stage === "final") while (tail > 0 && size.get(order[tail - 1]) === 1) tail--;
  const elim = order.length - tail >= 2 ? order.slice(tail) : [];
  const regular = elim.length ? order.slice(0, tail) : order;
  const lang = en ? "en" : "sr";
  const elimTitle = en ? "elimination" : "eliminacija";

  // Stav po broju ispaljenih hitaca (radi i dok meč traje): kvalifikacija 20 po stavu, finale 10 klečeći, 10 ležeći, ostalo stojeći.
  // Serija koja preseca granicu stava → nepoznat raspored, obični brojevi.
  const threeP = /^R3P[MW]$/.test(disciplineCode);
  const bounds = stage === "final" ? [10, 20] : [20, 40];
  const positionAt = (shot: number): Position => (shot < bounds[0] ? "kneeling" : shot < bounds[1] ? "prone" : "standing");
  const SERIES_PER_POSITION: Record<Position, number> = stage === "final" ? { kneeling: 1, prone: 1, standing: 2 } : { kneeling: 2, prone: 2, standing: 2 };
  let positions: Position[] | null = null;
  if (threeP && stage !== "elim") {
    let fired = 0;
    positions = [];
    for (const g of regular) {
      const n = size.get(g)!;
      const p = positionAt(fired);
      if (positionAt(fired + n - 1) !== p) { positions = null; break; }
      positions.push(p);
      fired += n;
    }
  }

  const groups: SeriesGroup[] = regular.map((g, i) => {
    const position = positions?.[i];
    if (!position) return { key: String(g), label: String(i + 1), title: `${en ? "Series" : "Serija"} ${i + 1}`, gs: [g] };
    const sameBefore = positions!.slice(0, i).filter((p) => p === position).length;
    const alone = SERIES_PER_POSITION[position] === 1;
    // Serije idu redom (1–6); stav je natpis iznad, a pun naziv u tooltipu.
    return {
      key: String(g),
      label: String(i + 1),
      title: alone ? POSITION_NAME[position][lang] : `${POSITION_NAME[position][lang]} ${sameBefore + 1}`,
      position,
      gs: [g],
    };
  });
  if (elim.length) {
    groups.push({
      key: `elim-${elim[0]}`,
      // Nastavlja numeraciju serija; da je eliminacija kaže natpis/tooltip.
      label: String(regular.length + 1),
      title: positions ? `${POSITION_NAME.standing[lang]} – ${elimTitle}` : en ? "Elimination" : "Eliminacija",
      position: positions ? "standing" : undefined,
      gs: elim,
    });
  }
  return groups;
}

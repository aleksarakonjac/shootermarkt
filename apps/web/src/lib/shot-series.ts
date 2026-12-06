import type { Shot, ShotStage } from "@shootermarkt/db/schema";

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

  const threeP = /^R3P[MW]$/.test(disciplineCode);
  const positions: Position[] | null = !threeP
    ? null
    : stage === "qual" && regular.length === 6
      ? ["kneeling", "kneeling", "prone", "prone", "standing", "standing"]
      : stage === "final" && regular.length === 4
        ? ["kneeling", "prone", "standing", "standing"]
        : null;

  const groups: SeriesGroup[] = regular.map((g, i) => {
    const position = positions?.[i];
    if (!position) return { key: String(g), label: String(i + 1), title: `${en ? "Series" : "Serija"} ${i + 1}`, gs: [g] };
    const sameBefore = positions!.slice(0, i).filter((p) => p === position).length;
    const alone = positions!.filter((p) => p === position).length === 1;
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

import type { CompetitionHonor } from "@shootermarkt/db/schema";

export type { CompetitionHonor };

const MAX_HONORS = 24;

/** Kategorije priznanja: cela grupa oružja ili pojedinačna disciplina. Pol se bira posebno. */
export const HONOR_EVENTS = {
  rifle: { sr: "Puška", en: "Rifle" },
  pistol: { sr: "Pištolj", en: "Pistol" },
  AR: { sr: "10m vazdušna puška", en: "10m Air Rifle" },
  R3P: { sr: "50m puška 3 stava", en: "50m Rifle 3 Positions" },
  AP: { sr: "10m vazdušni pištolj", en: "10m Air Pistol" },
  RFP: { sr: "25m brza paljba", en: "25m Rapid Fire Pistol" },
  SP: { sr: "25m pištolj", en: "25m Pistol" },
  // Nagrada po glasanju publike (ISSF People's Choice), nije vezana za oružje; pol se bira posebno.
  peoplesChoice: { sr: "People's Choice", en: "People's Choice" },
} as const;
export type HonorEvent = keyof typeof HONOR_EVENTS;

export const HONOR_GENDERS = {
  M: { sr: "Muškarci", en: "Men" },
  F: { sr: "Žene", en: "Women" },
} as const;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Validira admin unos priznanja. Vraća null ako unos nije niz. Red bez imena = još nije proglašeno; potpuno prazni redovi se izbacuju. */
export function parseCompetitionHonors(value: unknown): CompetitionHonor[] | null {
  if (!Array.isArray(value)) return null;
  const honors: CompetitionHonor[] = [];
  for (const raw of value.slice(0, MAX_HONORS)) {
    if (raw === null || typeof raw !== "object") return null;
    const row = raw as Record<string, unknown>;
    const name = text(row.name, 120);
    const titleSr = text(row.titleSr, 120);
    const shooterId = Number(row.shooterId);
    const noc = text(row.noc, 3).toUpperCase();
    const event = typeof row.event === "string" && Object.hasOwn(HONOR_EVENTS, row.event) ? row.event : null;
    const gender = row.gender === "M" || row.gender === "F" ? row.gender : null;
    if (!name && !titleSr && !event && !gender) continue;
    honors.push({
      titleSr,
      titleEn: text(row.titleEn, 120) || titleSr,
      name,
      shooterId: Number.isInteger(shooterId) && shooterId > 0 ? shooterId : null,
      noc: /^[A-Z]{3}$/.test(noc) ? noc : null,
      event,
      gender,
    });
  }
  return honors;
}

/** Oznaka reda: naziv · kategorija · pol (npr. "Athlete of the Year · Puška · Žene"); prazni delovi se preskaču. */
export function honorLabel(honor: CompetitionHonor, locale: string) {
  const lang = locale === "en" ? "en" : "sr";
  const event = honor.event && Object.hasOwn(HONOR_EVENTS, honor.event) ? HONOR_EVENTS[honor.event as HonorEvent][lang] : null;
  const gender = honor.gender ? HONOR_GENDERS[honor.gender][lang] : null;
  return [lang === "en" ? honor.titleEn : honor.titleSr, event, gender].filter(Boolean).join(" · ");
}

/** Na početnoj (In focus) priznanja stoje do uključno `until` (YYYY-MM-DD); bez datuma se ne prikazuju. */
export function honorsVisibleOnHomepage(until: string | null, today: string) {
  return until != null && until >= today;
}

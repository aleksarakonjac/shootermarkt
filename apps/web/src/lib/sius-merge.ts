// Client-safe: bez DB importa — koristi ga i SiusMode (browser bundle).
import type { SiusEscSoloAthlete, SiusExtraRemarks } from "@shootermarkt/adapters/sius/public-adapter";
import type { AgeCategory, EscSoloCode, ReviewRow, StageRemarks } from "@shootermarkt/db/pdf-import-types";
import { buildSiusFinalDetails } from "@/lib/final-detail";
import { matchEventName } from "@/lib/match-name";

/**
 * Meč SIUS mik tima. Prvi meč ide u glavni meč, kao kod live praćenja i PDF uvoza (inače bi isti timovi bili u
 * dva meča). Kasniji dan je zaseban meč; ponovljen događaj istog dana → null (ne sme da prepiše prvi).
 */
export function mixedTeamMatch(match: number, matchCount: number | undefined, date: string | undefined): { eventName: string | null; eventDate: string | null } | null {
  if (match === 1) return { eventName: null, eventDate: null };
  if ((matchCount ?? 1) <= 1 || !date) return null;
  return { eventName: matchEventName(match, date), eventDate: date };
}

/** Only the non-empty penalty / shoot-off / record marks, or undefined when there are none. */
export function stageRemarks(r: SiusExtraRemarks): StageRemarks | undefined {
  const out: StageRemarks = {};
  if (r.penalty) out.penalty = r.penalty;
  if (r.shootOff) out.shootOff = r.shootOff;
  if (r.record) out.record = r.record;
  return Object.keys(out).length ? out : undefined;
}

export interface SiusFinalEntry extends SiusExtraRemarks {
  disciplineCode: string;
  /** Uzrasna kategorija događaja (junior za SIUS događaje sa sufiksom J); default senior. */
  category?: ReviewRow["category"];
  /** Ponovljen meč iste discipline (competition_events), npr. "2. meč · 22.01."; null = prvi meč */
  eventName?: string | null;
  eventDate?: string | null;
  rank: number | null; // null = DSQ/DNS without a rank
  remark: string | null;
  firstName: string;
  lastName: string;
  nation: string;
  total: number;
  inners: number | null;
  series: number[];
  siusAthleteId: string | null;
  skip?: boolean;
}

const finalMarks = (f: SiusFinalEntry) => ({
  finalTotal: f.rank === null ? null : f.total,
  finalRank: f.rank,
  finalRemark: f.remark,
  finalShootOff: f.shootOff ? true : null,
});
const withFinal = (existing: ReviewRow["remarkDetails"], f: SiusFinalEntry) => {
  const extra = stageRemarks(f);
  return extra ? { ...existing, final: extra } : existing;
};

/** Merges SIUS finals into qualification rows (shared by admin UI and CLI import). */
export function mergeSiusFinals(rows: ReviewRow[], finalEntries: SiusFinalEntry[]): ReviewRow[] {
  const activeFinals = finalEntries.filter((f) => !f.skip);

  // Isti oblik kao live cron: kumulativ po seriji discipline + nazivi kolona + plasman posle
  // svake serije (lib/final-detail.ts), umesto čistih zbirova serija.
  const finalFields = new Map<SiusFinalEntry, Pick<ReviewRow, "finalCumulative" | "finalSeriesLabels" | "finalRanks" | "finalScoring">>();
  const sameEvent = (f: SiusFinalEntry, r: Pick<ReviewRow, "disciplineCode" | "category" | "eventName">) =>
    f.disciplineCode === r.disciplineCode && (f.category ?? "senior") === r.category && (f.eventName ?? null) === (r.eventName ?? null);
  const eventKey = (f: SiusFinalEntry) => `${f.disciplineCode}|${f.category ?? "senior"}|${f.eventName ?? ""}`;
  for (const event of new Set(activeFinals.map(eventKey))) {
    const code = event.split("|")[0];
    const finalists = activeFinals.filter((f) => eventKey(f) === event && f.series.length > 0).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    buildSiusFinalDetails(code, finalists).forEach((detail, i) => finalFields.set(finalists[i], {
      finalCumulative: detail.cumulative ?? null,
      finalSeriesLabels: detail.seriesLabels ?? null,
      finalRanks: detail.ranks ?? null,
      finalScoring: detail.scoring,
    }));
  }
  const mergedRows = rows.map((r) => {
    const f = activeFinals.find(
      (fe) => sameEvent(fe, r) && (
        (fe.siusAthleteId && fe.siusAthleteId === r.issfId) ||
        (fe.lastName.toLowerCase() === r.lastName.toLowerCase() &&
         fe.firstName.toLowerCase() === r.firstName.toLowerCase())
      )
    );
    if (!f) return r;
    return {
      ...r,
      qualified: true,
      ...finalMarks(f),
      remarkDetails: withFinal(r.remarkDetails, f),
      ...finalFields.get(f),
    };
  });

  // A final can be published before its qualification table reaches SIUS.
  // Keep it importable instead of leaving this visible review row uncommitted.
  for (const f of activeFinals) {
    const matched = mergedRows.some((r) =>
      sameEvent(f, r) && (
        (f.siusAthleteId && f.siusAthleteId === r.issfId) ||
        (f.lastName.toLowerCase() === r.lastName.toLowerCase() &&
         f.firstName.toLowerCase() === r.firstName.toLowerCase())
      )
    );
    if (!matched) {
      mergedRows.push({
        issfId: f.siusAthleteId ?? undefined,
        firstName: f.firstName,
        lastName: f.lastName,
        teamNoc: f.nation,
        disciplineCode: f.disciplineCode as ReviewRow["disciplineCode"],
        category: f.category ?? "senior",
        eventName: f.eventName ?? null,
        eventDate: f.eventDate ?? null,
        qualTotal: null,
        qualInners: null,
        qualified: true,
        ...finalMarks(f),
        remarkDetails: withFinal(undefined, f),
        ...finalFields.get(f),
      });
    }
  }

  return mergedRows;
}

/**
 * ESC Solo → review redovi. K1+K2 su jedna kvalifikacija (qual* kolone, detalj u qualEscSolo),
 * meč za medalju ide u final*. Eliminacija se namerno ne popunjava.
 */
export function escSoloReviewRows(
  athletes: SiusEscSoloAthlete[],
  code: EscSoloCode,
  category: AgeCategory,
  match: (siusAthleteId: string | null, firstName: string, lastName: string, noc: string) => number | undefined,
): ReviewRow[] {
  return athletes.map((a) => {
    const shooterId = match(a.siusAthleteId, a.firstName, a.lastName, a.nation);
    // DNS/DSQ u K2 (bez skora) ne briše važeći K1 rezultat; status iz K2 ostaje kao oznaka.
    const qual = a.part2?.total != null ? a.part2 : { ...a.part1, remark: a.part2?.remark ?? a.part1.remark };
    return {
      shooterId,
      issfId: a.siusAthleteId ?? undefined,
      firstName: a.firstName,
      lastName: a.lastName,
      teamNoc: a.nation,
      disciplineCode: code,
      category,
      qualTotal: qual.total,
      qualRank: qual.rank ?? undefined,
      qualified: a.match != null,
      // Q/QG/QB su oznake prolaska (čuvaju se u qualEscSolo); qual_remark nosi samo status (DNS/DSQ/DNF).
      remark: qual.remark && !/^Q[GB]?$/.test(qual.remark) ? qual.remark : null,
      qualEscSolo: { format: "esc_solo", part1: a.part1, ...(a.part2 ? { part2: a.part2 } : {}) },
      finalTotal: a.match?.total ?? null,
      finalRank: a.match?.rank ?? null,
      ...(a.match ? {
        finalSeries: a.match.series,
        finalScoring: "hit_count" as const,
        finalOpponentTotal: a.match.opponentTotal,
        finalOpponentName: a.match.opponentName,
      } : {}),
      ...(a.match?.shootOff ? { remarkDetails: { final: { shootOff: a.match.shootOff } } } : {}),
      warning: shooterId ? undefined : "Novi strelac — biće kreiran",
    };
  });
}

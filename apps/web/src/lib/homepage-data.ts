import { db } from "@shootermarkt/db";
import { clubs, competitionEvents, competitionSchedule, competitions, countries, disciplines, homepageFocusOverrides, mixedTeamResults, olympicQuotaAllocations, results, shooterFormaCache, shooters, tickerCustomUpcoming, tickerLiveOverrides } from "@shootermarkt/db/schema";
import { displayNoc, NOC_LIST } from "@shootermarkt/db/noc-list";
import { isEscSoloCode, isSportPistolCode, qualHasDecimals } from "@shootermarkt/db/pdf-import-types";
import { effectiveFocusPriority } from "@/lib/competition-priority";
import { honorsVisibleOnHomepage } from "@/lib/competition-honors";
import { rankedFormaCacheFilter } from "@/lib/forma-query";
import { buildCompetitionScopeFilter, type Scope } from "@/lib/scope";
import { medalStage } from "@/lib/medal-phase";
import { isQualOnlyDiscipline, noFinalKey } from "@/lib/final-medals";
import { getTickerSlotEnd, isTickerSlotLive } from "@/lib/ticker-schedule";
import { splitDisplayName } from "@shootermarkt/adapters/sius/public-adapter";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

// Olimpijske pojedinačne discipline; redosled = redosled u dropdown-u i rotaciji.
const FORMA_DISC_CODES = ["ARM", "ARW", "APM", "APW", "R3PM", "R3PW", "SPW", "RFPM"] as const;

type HomepagePhaseCandidate = {
  discCode: string;
  stage: string;
  isLive: boolean;
  hasSrb: boolean;
  startTime: Date;
  endTime: Date | null;
};

function comparePhaseRecency(a: HomepagePhaseCandidate, b: HomepagePhaseCandidate) {
  if (a.isLive !== b.isLive) return Number(b.isLive) - Number(a.isLive);
  const aTime = a.isLive ? a.startTime.getTime() : (getTickerSlotEnd(a)?.getTime() ?? a.startTime.getTime());
  const bTime = b.isLive ? b.startTime.getTime() : (getTickerSlotEnd(b)?.getTime() ?? b.startTime.getTime());
  return bTime - aTime;
}

function hasCurrentSrbPriority(phase: HomepagePhaseCandidate, now: Date) {
  if (!phase.hasSrb) return false;
  const dateKey = (value: Date) => value.toLocaleDateString("sv-SE", { timeZone: "Europe/Belgrade" });
  const toUtc = (key: string) => new Date(`${key}T00:00:00Z`).getTime();
  const dayDiff = Math.round((toUtc(dateKey(now)) - toUtc(dateKey(phase.startTime))) / 86_400_000);
  return dayDiff === 0 || dayDiff === 1;
}

export function selectHomepageCurrentPhases<T extends HomepagePhaseCandidate>(phases: T[], scope: Scope, now = new Date()) {
  const selected = phases
    .toSorted((a, b) => {
      if (a.isLive !== b.isLive) return Number(b.isLive) - Number(a.isLive);
      const aSrbPriority = hasCurrentSrbPriority(a, now);
      const bSrbPriority = hasCurrentSrbPriority(b, now);
      if (scope === "srb" && aSrbPriority !== bSrbPriority) return Number(bSrbPriority) - Number(aSrbPriority);
      return comparePhaseRecency(a, b);
    })
    .slice(0, 4);
  return selected.toSorted(comparePhaseRecency);
}

type FocusCompetition = {
  id: number;
  name: string;
  date: string;
  dateEnd: string | null;
  level: string;
  eventType: string;
  ageCategory: string;
  focusPriority: number | null;
};

const FOCUS_WINDOW_DAYS = 14;
const SRB_HIGHLIGHT_MAX = 5;

/** Ručni izbor iz admina (tabela homepage_focus_overrides): pin na poziciji, sakrij, sažeta kartica. */
export type FocusOverride = { competitionId: number; position: number | null; hidden: boolean; collapsed: boolean };

/**
 * Automatski izbor `limit` takmičenja za fokus sekciju: tekuća (live) uvek prva, zatim po
 * prioritetu (manji broj = važnije, vidi competition-priority.ts), pa po novijem
 * datumu. Kandidati su tekuća + završena u poslednjih FOCUS_WINDOW_DAYS dana; ako
 * ih ima manje od `limit`, dopunjava se najnovijim starijim da sekcija ne ostane prazna.
 * `categoriesById` = starosne kategorije koje se na takmičenju takmiče (raspored/rezultati).
 */
function selectAutoFocus<T extends FocusCompetition>(candidates: T[], today: string, categoriesById: Map<number, Iterable<string>>, limit: number) {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - FOCUS_WINDOW_DAYS);
  const cutoffKey = cutoff.toISOString().slice(0, 10);
  const endOf = (c: T) => c.dateEnd ?? c.date;
  const isLive = (c: T) => isCompetitionLive(c.date, c.dateEnd, today);
  const priority = (c: T) => effectiveFocusPriority(c, categoriesById.get(c.id) ?? []);
  const byFocus = (a: T, b: T) =>
    Number(isLive(b)) - Number(isLive(a))
    || priority(a) - priority(b)
    || b.date.localeCompare(a.date);
  const windowed = candidates.filter((c) => c.date <= today && endOf(c) >= cutoffKey).toSorted(byFocus).slice(0, limit);
  if (windowed.length >= limit) return windowed;
  const taken = new Set(windowed.map((c) => c.id));
  const filler = candidates.filter((c) => c.date <= today && !taken.has(c.id)).toSorted((a, b) => b.date.localeCompare(a.date)).slice(0, limit - windowed.length);
  return [...windowed, ...filler];
}

/**
 * Konačan izbor: ručni pinovi (po poziciji) uvek ispred, skrivena takmičenja nikad, a ostatak do `limit`
 * popunjava automatika. Pinova može biti i više od `limit` — svi se prikazuju. `candidates` mora sadržati
 * i zakačena takmičenja (getHomepageMain ih dovlači posebno).
 */
export function selectHomepageFocusCompetitions<T extends FocusCompetition>(candidates: T[], today: string, categoriesById: Map<number, Iterable<string>> = new Map(), limit = 3, overrides: FocusOverride[] = []) {
  const hidden = new Set(overrides.filter((o) => o.hidden).map((o) => o.competitionId));
  const pinned = overrides
    .filter((o) => !o.hidden && o.position != null)
    .toSorted((a, b) => a.position! - b.position!)
    .flatMap((o) => candidates.find((c) => c.id === o.competitionId) ?? []);
  const pinnedIds = new Set(pinned.map((c) => c.id));
  const rest = candidates.filter((c) => !hidden.has(c.id) && !pinnedIds.has(c.id));
  return [...pinned, ...selectAutoFocus(rest, today, categoriesById, Math.max(0, limit - pinned.length))];
}

/** Svi kandidati u automatskom redosledu (za admin ekran: šta bi automatika izabrala i sledeće po redu). */
export function rankFocusCandidates<T extends FocusCompetition>(candidates: T[], today: string, categoriesById: Map<number, Iterable<string>> = new Map()) {
  return selectAutoFocus(candidates, today, categoriesById, candidates.length);
}

export function selectTickerUpcoming<T extends { date: string }>(competitions: T[], today: string) {
  const deadline = new Date(`${today}T00:00:00Z`);
  deadline.setUTCDate(deadline.getUTCDate() + 14);
  const withinTwoWeeks = competitions.filter((competition) => competition.date > today && competition.date <= deadline.toISOString().slice(0, 10)).slice(0, 8);
  return withinTwoWeeks.length ? withinTwoWeeks : competitions.filter((competition) => competition.date > today).slice(0, 3);
}

export function isCompetitionLive(date: string, dateEnd: string | null, today: string) {
  return date <= today && (dateEnd ?? date) >= today;
}

export function groupTopFormaScores(rows: Array<{ shooterId: number; discCode: string; qualTotal: string | number | null }>) {
  const scores = new Map<string, number[]>();
  for (const row of rows) {
    if (row.qualTotal == null) continue;
    const key = `${row.shooterId}:${row.discCode}`;
    scores.set(key, [...(scores.get(key) ?? []), Number(row.qualTotal)]);
  }
  return scores;
}

type TickerScheduleSlot = { discCode: string; stage: string; startTime: Date; endTime: Date | null };
export type TickerStatus = "LIVE" | "USKORO" | "NEXT" | "NEUTRAL" | "REVIEW";

/**
 * Je li elim runda `index` (0-based, od `count` rundi izvedenih iz rezultata) uživo?
 * ISSF raspored ima poseban red po eliminacionoj rundi: kad se broj redova poklapa sa brojem rundi,
 * i-ti red (po startTime) pripada i-toj rundi i runda je LIVE samo u svom terminu.
 * Inače (jedan red za više rundi) uživo je samo najnovija runda kad je faza u toku.
 */
export function isElimRoundLive(elimSlots: TickerScheduleSlot[] | null, index: number, count: number, groupLive: boolean, now: Date) {
  if (elimSlots && elimSlots.length === count) {
    const own = [...elimSlots].sort((a, b) => a.startTime.getTime() - b.startTime.getTime())[index];
    return isTickerSlotLive(own, now);
  }
  return groupLive && index === count - 1;
}

export function getTickerScheduleState<T extends TickerScheduleSlot>(slots: T[], now: Date) {
  const active = slots.filter((slot) => isTickerSlotLive(slot, now)).sort((a, b) => b.startTime.getTime() - a.startTime.getTime())[0] ?? null;
  const next = slots.filter((slot) => slot.startTime > now).sort((a, b) => a.startTime.getTime() - b.startTime.getTime())[0] ?? null;
  const lastCompleted = slots.filter((slot) => { const end = getTickerSlotEnd(slot); return end != null && end < now; }).sort((a, b) => (getTickerSlotEnd(b)?.getTime() ?? 0) - (getTickerSlotEnd(a)?.getTime() ?? 0))[0] ?? null;
  return { active, next, lastCompleted };
}

export function getTickerScheduleStatus(
  state: { active: TickerScheduleSlot | null; next: TickerScheduleSlot | null; lastCompleted: TickerScheduleSlot | null },
  now: Date,
): TickerStatus {
  if (state.active) return "LIVE";
  if (state.next) return state.next.startTime.getTime() - now.getTime() <= 20 * 60_000 ? "USKORO" : "NEXT";
  return state.lastCompleted ? "REVIEW" : "NEUTRAL";
}

type ScheduleSlotLike = { discCode: string; disciplineId: number; stage: string; category: string; startTime: Date; endTime: Date | null };

function slotsFromResults(
  competition: { date: string; dateEnd: string | null },
  individualRows: Array<{ disciplineId: number; category: string; qualRank: number | null; elimRank?: number | null; finalRank: number | null }>,
  mixedRows: Array<{ disciplineId: number; category: string; qualRank: number | null; finalRank: number | null }>,
  codes: Map<number, string>,
): ScheduleSlotLike[] {
  const startTime = new Date(`${competition.date}T00:00:00Z`);
  // Bez rasporeda ne znamo kad se pucalo: slot je nulte dužine (nikad "live"), samo nosi rezultate.
  // Ranije je trajao ceo dan(e) takmičenja pa su sve discipline s rezultatima izgledale kao LIVE.
  const endTime = startTime;
  const found = new Map<string, ScheduleSlotLike>();
  const add = (disciplineId: number, category: string, stage: string) => {
    const discCode = codes.get(disciplineId);
    if (discCode) found.set(`${disciplineId}|${category}|${stage}`, { discCode, disciplineId, stage, category, startTime, endTime });
  };
  for (const r of individualRows) {
    if (r.qualRank != null) add(r.disciplineId, r.category, "qual");
    if (r.elimRank != null) add(r.disciplineId, r.category, "elimination");
    if (r.finalRank != null) add(r.disciplineId, r.category, "final");
  }
  for (const r of mixedRows) {
    if (r.qualRank != null) add(r.disciplineId, r.category, "qual");
    if (r.finalRank != null) add(r.disciplineId, r.category, "final");
  }
  return [...found.values()];
}

type MatchRow = { disciplineId: number; category: string; competitionEventId: number | null; qualRank: number | null; elimRank?: number | null; finalRank: number | null };

/**
 * Termini sa oznakom meča (`eventId`; null = glavni meč), da dva meča iste discipline i kategorije ne budu
 * jedna rang lista. Satnica ne zna za mečeve: termin pripada meču sa poslednjim datumom do tog dana.
 * Takmičenje bez rasporeda, i meč bez ijednog svog termina, vode se po rezultatima.
 */
export function slotsPerMatch(
  competition: { date: string; dateEnd: string | null; timezone: string | null },
  events: Array<{ id: number; date: string }>,
  schedule: ScheduleSlotLike[],
  individualRows: MatchRow[],
  mixedRows: MatchRow[],
  codes: Map<number, string>,
): Array<ScheduleSlotLike & { eventId: number | null }> {
  const eventDates = new Map(events.map((event) => [event.id, event.date]));
  const dateOf = (eventId: number | null) => (eventId != null ? eventDates.get(eventId) : undefined) ?? competition.date;
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: competition.timezone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  const matches = new Map<string, Set<number | null>>();
  for (const row of [...individualRows, ...mixedRows]) {
    const key = `${row.disciplineId}|${row.category}`;
    matches.set(key, (matches.get(key) ?? new Set()).add(row.competitionEventId));
  }
  const assigned = schedule.flatMap((slot) => {
    const ids = [...(matches.get(`${slot.disciplineId}|${slot.category}`) ?? [null])];
    if (ids.length === 1) return [{ ...slot, eventId: ids[0] }];
    const day = dayOf.format(slot.startTime);
    const dates = ids.map(dateOf).sort();
    const matchDay = dates.findLast((date) => date <= day) ?? dates[0];
    return ids.filter((id) => dateOf(id) === matchDay).map((eventId) => ({ ...slot, eventId }));
  });
  const missing = [...new Set([...matches.values()].flatMap((ids) => [...ids]))].flatMap((eventId) =>
    slotsFromResults({ date: dateOf(eventId), dateEnd: null }, individualRows.filter((row) => row.competitionEventId === eventId), mixedRows.filter((row) => row.competitionEventId === eventId), codes)
      .filter((slot) => (!schedule.length || matches.get(`${slot.disciplineId}|${slot.category}`)!.size > 1)
        && !assigned.some((a) => a.eventId === eventId && a.disciplineId === slot.disciplineId && a.category === slot.category))
      .map((slot) => ({ ...slot, eventId })));
  return [...assigned, ...missing];
}

function tickerStagePriority(stage: string) {
  if (stage === "final") return 0;
  if (stage.startsWith("qual")) return 1;
  if (stage === "elimination") return 2;
  return 3;
}

export function selectTickerCompletedSlots<T extends { stage: string }>(slots: T[], hasResults: (slot: T) => boolean, getKey: (slot: T) => string) {
  const seen = new Set<string>();
  return slots.filter(hasResults).sort((a, b) => tickerStagePriority(a.stage) - tickerStagePriority(b.stage)).filter((slot) => !seen.has(getKey(slot)) && (seen.add(getKey(slot)), true));
}

// Sort order for stacking a discipline's phases within one homepage card:
// qualification always precedes elimination, elimination precedes final.
function stageOrder(stage: string): number {
  if (stage.startsWith("qual")) return 0;
  if (stage === "elimination") return 1;
  return 2;
}

type HomepageDisplayEntry = { id: string; nationality: string | null };
type HomepageDisplayPhase<T extends HomepageDisplayEntry> = { stage: string; top3: T[]; srbHighlights: T[] };

export function selectHomepageDisplayPhases<T extends HomepageDisplayEntry, P extends HomepageDisplayPhase<T>>(phases: P[], scope: Scope): P[] {
  if (!phases.some((phase) => phase.stage.startsWith("qual"))) return phases;

  const standardPhases = phases.filter((phase) => phase.stage !== "elimination");
  if (scope !== "srb") return standardPhases;

  const qualificationIds = new Set(
    phases
      .filter((phase) => phase.stage.startsWith("qual"))
      .flatMap((phase) => [...phase.top3, ...phase.srbHighlights].map((entry) => entry.id)),
  );
  const eliminationHighlight = phases
    .filter((phase) => phase.stage === "elimination")
    .flatMap((phase) => [...phase.top3, ...phase.srbHighlights])
    .filter((entry) => entry.nationality === "SRB" && !qualificationIds.has(entry.id));

  if (!eliminationHighlight.length) return standardPhases;
  const elimination = phases.find((phase) => phase.stage === "elimination")!;
  return [...standardPhases, { ...elimination, top3: [], srbHighlights: eliminationHighlight } as P];
}

function tickerStageLabel(stage: string, locale: string) {
  const labels: Record<string, [string, string]> = {
    qual: ["Kvalifikacije", "Qualification"], qual_precision: ["Precizna faza", "Precision"], qual_rapid: ["Brza faza", "Rapid fire"], elimination: ["Eliminacije", "Elimination"], final: ["Finale", "Final"],
  };
  return (labels[stage] ?? [stage, stage])[locale === "en" ? 1 : 0];
}

function tickerTime(date: Date, locale: string) {
  return date.toLocaleTimeString(locale === "en" ? "en-GB" : "sr-Latn-RS", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Belgrade" });
}

export function formatTickerNextTime(date: Date, now: Date, locale: string) {
  const dateKey = (value: Date) => value.toLocaleDateString("sv-SE", { timeZone: "Europe/Belgrade" });
  const toUtc = (key: string) => new Date(`${key}T00:00:00Z`).getTime();
  const dayDiff = Math.round((toUtc(dateKey(date)) - toUtc(dateKey(now))) / 86_400_000);
  const time = tickerTime(date, locale);
  if (dayDiff === 0) return time;
  if (dayDiff === 1) return locale === "en" ? `tomorrow at ${time}` : `sutra u ${time}`;
  if (dayDiff < 7) return `${date.toLocaleDateString(locale === "en" ? "en-GB" : "sr-Latn-RS", { weekday: "long", timeZone: "Europe/Belgrade" })} ${locale === "en" ? "at" : "u"} ${time}`;
  return `${date.toLocaleDateString(locale === "en" ? "en-GB" : "sr-Latn-RS", { day: "numeric", month: "short", timeZone: "Europe/Belgrade" })} ${locale === "en" ? "at" : "u"} ${time}`;
}

function tickerCountdown(date: Date, now: Date, locale: string) {
  const minutes = Math.max(0, Math.ceil((date.getTime() - now.getTime()) / 60_000));
  if (minutes < 60) return locale === "en" ? `in ${minutes} min` : `za ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return locale === "en" ? `in ${hours}h${rest ? ` ${rest}m` : ""}` : `za ${hours} h${rest ? ` ${rest} min` : ""}`;
}

export async function getHomepageTicker(scope: Scope, locale: string) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const fields = { id: competitions.id, name: competitions.name, nameSr: competitions.nameSr, nameEn: competitions.nameEn, date: competitions.date, dateEnd: competitions.dateEnd, level: competitions.level, location: competitions.location, countryCode2: countries.code2, nocCode: countries.nocCode };
  const scopeFilter = buildCompetitionScopeFilter(scope);
  const [liveRows, futureRows, activeOverrides, customUpcomingRows] = await Promise.all([
    db.select(fields).from(competitions).leftJoin(countries, eq(competitions.countryId, countries.id)).where(and(sql`${competitions.date} <= ${today} AND COALESCE(${competitions.dateEnd}, ${competitions.date}) >= ${today}`, scopeFilter)).orderBy(competitions.date),
    db.select(fields).from(competitions).leftJoin(countries, eq(competitions.countryId, countries.id)).where(and(sql`${competitions.date} > ${today}`, scopeFilter)).orderBy(competitions.date).limit(8),
    db.select({ type: tickerLiveOverrides.type, competitionId: tickerLiveOverrides.competitionId, label: tickerLiveOverrides.label, href: tickerLiveOverrides.href, customSlides: tickerLiveOverrides.customSlides }).from(tickerLiveOverrides).where(eq(tickerLiveOverrides.isActive, true)),
    db.select().from(tickerCustomUpcoming).where(or(isNull(tickerCustomUpcoming.displayUntil), gte(tickerCustomUpcoming.displayUntil, today))),
  ]);
  const liveIds = liveRows.map((competition) => competition.id);

  // Fetch competition data for active overrides that reference a competition not already live
  const overrideCompIds = activeOverrides
    .filter((override) => override.type === "live" || override.type === "uskoro")
    .map((override) => override.competitionId)
    .filter((id): id is number => id != null && !liveIds.includes(id));
  const overrideComps = overrideCompIds.length
    ? await db.select(fields).from(competitions).leftJoin(countries, eq(competitions.countryId, countries.id)).where(inArray(competitions.id, overrideCompIds))
    : [];

  const [slots, resultRows] = liveIds.length ? await Promise.all([
    db.select({ competitionId: competitionSchedule.competitionId, disciplineId: competitionSchedule.disciplineId, discCode: disciplines.code, stage: competitionSchedule.stage, category: competitionSchedule.category, startTime: competitionSchedule.startTime, endTime: competitionSchedule.endTime }).from(competitionSchedule).innerJoin(disciplines, eq(competitionSchedule.disciplineId, disciplines.id)).where(inArray(competitionSchedule.competitionId, liveIds)).orderBy(asc(competitionSchedule.startTime)),
    db.select({ competitionId: results.competitionId, disciplineId: results.disciplineId, category: results.category, firstName: shooters.firstName, lastName: shooters.lastName, qualTotal: results.qualTotal, qualRank: results.qualRank, finalTotal: results.finalTotal, finalRank: results.finalRank }).from(results).innerJoin(shooters, eq(results.shooterId, shooters.id)).where(inArray(results.competitionId, liveIds)),
  ]) : [[], []] as const;
  const topThree = (slot: typeof slots[number] | null) => {
    if (!slot) return null;
    const isFinal = slot.stage === "final" || slot.stage === "elimination";
    const ranked = resultRows.filter((row) => row.competitionId === slot.competitionId && row.disciplineId === slot.disciplineId && row.category === slot.category && (isFinal ? row.finalRank != null && row.finalTotal != null : row.qualRank != null && row.qualTotal != null)).sort((a, b) => Number(isFinal ? a.finalRank : a.qualRank) - Number(isFinal ? b.finalRank : b.qualRank)).slice(0, 3);
    if (!ranked.length) return null;
    return ranked.map((row, index) => `${index + 1}. ${row.lastName} ${Number(isFinal ? row.finalTotal : row.qualTotal).toFixed((isFinal ? isSportPistolCode(slot.discCode) : !qualHasDecimals(slot.discCode)) ? 0 : 1)}`).join(" · ");
  };
  const live = liveRows.map((competition) => {
    const competitionSlots = slots.filter((slot) => slot.competitionId === competition.id);
    const state = getTickerScheduleState(competitionSlots, now);
    const scheduleStatus = getTickerScheduleStatus(state, now);
    const activePhase = state.active && `${state.active.discCode} · ${tickerStageLabel(state.active.stage, locale)}`;
    const completedSlots = selectTickerCompletedSlots(
      competitionSlots.filter((slot) => { const end = getTickerSlotEnd(slot); return end != null && end < now; }).sort((a, b) => (getTickerSlotEnd(b)?.getTime() ?? 0) - (getTickerSlotEnd(a)?.getTime() ?? 0)),
      (slot) => topThree(slot) != null,
      (slot) => slot.discCode,
    ).slice(0, 3);
    // REVIEW ("Rezultati") samo ako ima šta da se pokaže; završena faza bez unetih rezultata je i dalje "U toku".
    const tickerStatus = scheduleStatus === "REVIEW" && completedSlots.length === 0 ? "NEUTRAL" : scheduleStatus;
    const nextPhase = state.next && `${state.next.discCode} · ${tickerStageLabel(state.next.stage, locale)} · ${formatTickerNextTime(state.next.startTime, now, locale)} (${tickerCountdown(state.next.startTime, now, locale)})`;
    const activeTopThree = topThree(state.active);
    const detailItems = state.active
      ? [{ label: locale === "en" ? "NOW" : "U TOKU", text: activePhase! }, ...(activeTopThree ? [{ label: "TOP 3", text: activeTopThree }] : [])]
      : [
          // NEXT/USKORO badge već kaže da je sledeće, pa labela u tekstu ne ponavlja isto (ostaje kad je badge LIVE).
          ...(nextPhase ? [{ ...(tickerStatus === "NEXT" || tickerStatus === "USKORO" ? {} : { label: locale === "en" ? "NEXT" : "SLEDEĆE" }), text: nextPhase }] : []),
          ...completedSlots.map((slot) => ({ text: `${slot.discCode} · ${tickerStageLabel(slot.stage, locale)} · ${topThree(slot)!}`, status: "REVIEW" as const })),
        ];
    const linkedItems = activeOverrides
      .filter((override) => override.type === "linked" && override.competitionId === competition.id)
      .map((override) => ({
        label: override.label ?? (locale === "en" ? "RELATED" : "VEZANO"),
        text: override.customSlides?.[0]?.text ?? override.label ?? "",
        href: override.href ?? undefined,
        badge: true as const,
      }))
      .filter((item) => item.text);
    return { ...competition, name: locale === "en" ? (competition.nameEn ?? competition.name) : (competition.nameSr ?? competition.name), detailItems: [...detailItems, ...linkedItems], forceStatus: null as "LIVE" | "USKORO" | null, tickerStatus };
  });

  // Inject forced overrides (competitions not currently live) into the live array
  for (const override of activeOverrides) {
    if (!override.competitionId) continue;
    if (liveIds.includes(override.competitionId)) continue; // real live comp already in array
    const comp = overrideComps.find((c) => c.id === override.competitionId);
    if (!comp) continue;
    const forceStatus = override.type === "live" ? "LIVE" : override.type === "uskoro" ? "USKORO" : null;
    if (!forceStatus) continue;
    live.push({ ...comp, name: locale === "en" ? (comp.nameEn ?? comp.name) : (comp.nameSr ?? comp.name), detailItems: [], forceStatus, tickerStatus: forceStatus });
  }

  const liveIdSet = new Set(live.map((c) => c.id));
  const filteredFuture = futureRows.filter((c) => !liveIdSet.has(c.id));
  const futureUpcoming = selectTickerUpcoming(filteredFuture, today).map((competition) => ({
    id: competition.id,
    name: locale === "en" ? (competition.nameEn ?? competition.name) : (competition.nameSr ?? competition.name),
    date: competition.date,
    level: competition.level,
    location: competition.location,
    href: `/takmicenja/${competition.id}`,
  }));
  const customUpcoming = customUpcomingRows
    .filter((row) => !row.date || row.date > today)
    .map((row) => ({ id: -row.id, name: row.text, date: row.date ?? today, level: "custom", location: null, href: row.href }));
  const upcoming = [...futureUpcoming, ...customUpcoming].sort((a, b) => a.date.localeCompare(b.date));
  return { today, live, upcoming };
}

export async function getHomepageMain(scope: Scope) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const twoMonthsOut = new Date(`${today}T00:00:00Z`);
  twoMonthsOut.setUTCMonth(twoMonthsOut.getUTCMonth() + 2);
  const upcomingDeadline = twoMonthsOut.toISOString().slice(0, 10);
  const competitionScope = buildCompetitionScopeFilter(scope);
  const nationalityFilter = scope === 'srb' ? eq(shooters.nationality, 'SRB') : undefined;
  // Tri talasa upita (ranije ~7): svaki talas je jedan round-trip do baze.
  const [baseCandidateComps, cacheRows, upcoming, disciplineRows, focusOverrides] = await Promise.all([
    // Šira lista kandidata; konačni izbor 3 po prioritetu radi selectHomepageFocusCompetitions.
    db.select().from(competitions).where(and(sql`${competitions.date} <= ${today}`, sql`(EXISTS (SELECT 1 FROM ${results} WHERE ${results.competitionId} = ${competitions.id}) OR EXISTS (SELECT 1 FROM ${mixedTeamResults} WHERE ${mixedTeamResults.competitionId} = ${competitions.id}))`, competitionScope)).orderBy(desc(competitions.date)).limit(40),
    db.select({ shooterId: shooterFormaCache.shooterId, discCode: shooterFormaCache.disciplineCode, forma: shooterFormaCache.forma, trend: shooterFormaCache.trend, sampleSize: shooterFormaCache.sampleSize, peakCareer: shooterFormaCache.peakCareer, firstName: shooters.firstName, lastName: shooters.lastName, nationality: shooters.nationality, countryCode2: countries.code2 }).from(shooterFormaCache).innerJoin(shooters, eq(shooterFormaCache.shooterId, shooters.id)).leftJoin(countries, eq(countries.nocCode, shooters.nationality)).where(and(eq(shooters.verified, true), nationalityFilter, rankedFormaCacheFilter())),
    db.select().from(competitions).where(and(sql`${competitions.date} >= ${today} AND ${competitions.date} < ${upcomingDeadline}`, competitionScope)).orderBy(asc(competitions.date)).limit(10),
    db.select({ id: disciplines.id, code: disciplines.code }).from(disciplines),
    db.select({ competitionId: homepageFocusOverrides.competitionId, position: homepageFocusOverrides.position, hidden: homepageFocusOverrides.hidden, collapsed: homepageFocusOverrides.collapsed }).from(homepageFocusOverrides).where(eq(homepageFocusOverrides.scope, scope)),
  ]);
  // Zakačena takmičenja ne moraju biti među poslednjih 40 kandidata (ni imati rezultate) — dovuci ih posebno.
  const haveIds = new Set(baseCandidateComps.map((c) => c.id));
  const missingPinnedIds = focusOverrides.filter((o) => !o.hidden && o.position != null && !haveIds.has(o.competitionId)).map((o) => o.competitionId);
  const pinnedExtra = missingPinnedIds.length ? await db.select().from(competitions).where(inArray(competitions.id, missingPinnedIds)) : [];
  const candidateComps = [...baseCandidateComps, ...pinnedExtra];
  const focusOverrideById = new Map(focusOverrides.map((o) => [o.competitionId, o]));
  const disciplineCodes = new Map(disciplineRows.map((d) => [d.id, d.code]));
  const showSrbHighlight = scope === 'srb';
  const candidateIds = candidateComps.map((competition) => competition.id);
  const candidateCountryIds = [...new Set(candidateComps.map((competition) => competition.countryId).filter((id): id is number => id != null))];
  const topByDisc = Object.fromEntries(FORMA_DISC_CODES.map((code) => [code, cacheRows.filter((row) => row.discCode === code).sort((a, b) => Number(b.forma) - Number(a.forma)).slice(0, 5)])) as Record<typeof FORMA_DISC_CODES[number], typeof cacheRows>;
  const topIds = [...new Set(Object.values(topByDisc).flat().map((row) => row.shooterId))];
  const [scheduleCategories, resultCategories, countryRows, scoreRows] = await Promise.all([
    candidateIds.length ? db.selectDistinct({ competitionId: competitionSchedule.competitionId, category: competitionSchedule.category }).from(competitionSchedule).where(inArray(competitionSchedule.competitionId, candidateIds)) : [],
    candidateIds.length ? db.selectDistinct({ competitionId: results.competitionId, category: results.category }).from(results).where(inArray(results.competitionId, candidateIds)) : [],
    candidateCountryIds.length ? db.select({ id: countries.id, code2: countries.code2, nocCode: countries.nocCode }).from(countries).where(inArray(countries.id, candidateCountryIds)) : [],
    topIds.length
      ? db.select({ shooterId: results.shooterId, discCode: disciplines.code, qualTotal: results.qualTotal })
        .from(results)
        .innerJoin(competitions, eq(results.competitionId, competitions.id))
        .innerJoin(disciplines, eq(results.disciplineId, disciplines.id))
        .where(and(inArray(results.shooterId, topIds), inArray(disciplines.code, [...FORMA_DISC_CODES]), isNotNull(results.qualTotal)))
        .orderBy(desc(competitions.date))
      : [],
  ]);
  const categoriesById = new Map<number, Set<string>>();
  for (const row of [...scheduleCategories, ...resultCategories]) categoriesById.set(row.competitionId, (categoriesById.get(row.competitionId) ?? new Set()).add(row.category));
  const recentComps = selectHomepageFocusCompetitions(candidateComps, today, categoriesById, 3, focusOverrides);
  const countryById = new Map(countryRows.map((country) => [country.id, country]));
  const recentIds = recentComps.map((competition) => competition.id);
  // Jedan upit po tabeli za sva izabrana takmičenja (ne 3 po takmičenju — pool ima 5 konekcija).
  const [allSlots, allIndividualRows, allMixedRows, allEvents] = recentIds.length ? await Promise.all([
    db.select({ competitionId: competitionSchedule.competitionId, discCode: disciplines.code, disciplineId: competitionSchedule.disciplineId, stage: competitionSchedule.stage, category: competitionSchedule.category, startTime: competitionSchedule.startTime, endTime: competitionSchedule.endTime }).from(competitionSchedule).innerJoin(disciplines, eq(competitionSchedule.disciplineId, disciplines.id)).where(inArray(competitionSchedule.competitionId, recentIds)).orderBy(asc(competitionSchedule.startTime), asc(competitionSchedule.id)),
    db.select({ competitionId: results.competitionId, competitionEventId: results.competitionEventId, shooterId: results.shooterId, disciplineId: results.disciplineId, category: results.category, firstName: shooters.firstName, lastName: shooters.lastName, clubName: clubs.name, nationality: shooters.nationality, countryCode2: countries.code2, elimRound: results.elimRound, elimRank: results.elimRank, elimTotal: results.elimTotal, qualRank: results.qualRank, qualTotal: results.qualTotal, qualRemark: results.qualRemark, elimRemark: results.elimRemark, finalRemark: results.finalRemark, finalRank: results.finalRank, finalTotal: results.finalTotal }).from(results).innerJoin(shooters, eq(results.shooterId, shooters.id)).leftJoin(clubs, eq(results.clubId, clubs.id)).leftJoin(countries, eq(countries.nocCode, shooters.nationality)).where(inArray(results.competitionId, recentIds)).orderBy(asc(results.id)),
    db.select({ competitionId: mixedTeamResults.competitionId, competitionEventId: mixedTeamResults.competitionEventId, disciplineId: mixedTeamResults.disciplineId, category: mixedTeamResults.category, nocCode: mixedTeamResults.nocCode, countryCode2: countries.code2, shooter1Name: mixedTeamResults.shooter1Name, shooter2Name: mixedTeamResults.shooter2Name, qualRank: mixedTeamResults.qualRank, qualTotal: mixedTeamResults.qualTotal, finalRank: mixedTeamResults.finalRank, finalTotal: mixedTeamResults.finalTotal }).from(mixedTeamResults).leftJoin(countries, eq(countries.nocCode, mixedTeamResults.nocCode)).where(inArray(mixedTeamResults.competitionId, recentIds)).orderBy(asc(mixedTeamResults.id)),
    db.select({ id: competitionEvents.id, competitionId: competitionEvents.competitionId, name: competitionEvents.name, date: competitionEvents.date }).from(competitionEvents).where(inArray(competitionEvents.competitionId, recentIds)),
  ]) : [[], [], [], []] as const;
  // Discipline u kojima takmičenje deli olimpijske kvote (samo te dobijaju krugove na kartici).
  const quotaRows = recentIds.length ? await db.select({ competitionId: olympicQuotaAllocations.competitionId, disciplineId: olympicQuotaAllocations.disciplineId }).from(olympicQuotaAllocations).where(and(inArray(olympicQuotaAllocations.competitionId, recentIds), eq(olympicQuotaAllocations.games, "LA2028"))) : [];
  const quotaKeys = new Set(quotaRows.map((row) => `${row.competitionId}:${disciplineCodes.get(row.disciplineId)}`));
  const recent = recentComps.map((competition) => {
    const slots = allSlots.filter((row) => row.competitionId === competition.id);
    // ESC Solo (pogoci) nema mesto u top-3 pored ISSF skorova.
    const individualRows = allIndividualRows.filter((row) => row.competitionId === competition.id && !isEscSoloCode(disciplineCodes.get(row.disciplineId)));
    const mixedRows = allMixedRows.filter((row) => row.competitionId === competition.id);
    type Entry = { id: string; firstName: string; lastName: string; clubName: string | null; nationality: string | null; countryCode2: string | null; rank: number; total: number; round: number | null; rpo?: boolean; remark?: string };
    // A discipline/category can have multiple "qual" schedule rows at different
    // times (e.g. SPW: precizna + brza paljba are separate time slots but share
    // one combined qual ranking) — collapse to one slot per (discipline,
    // category, stage-kind) so the same phase isn't rendered twice.
    const events = allEvents.filter((row) => row.competitionId === competition.id);
    const effectiveSlots = slotsPerMatch(competition, events, slots, individualRows, mixedRows, disciplineCodes);
    // Partije (relays) iste kvalifikacione liste su jedna zajednička rang lista: spajaju se u jednu
    // fazu koja je "u toku" ako je bilo koja partija u toku (raspon = prva početak … poslednja kraj).
    const slotGroups = new Map<string, typeof effectiveSlots>();
    for (const s of effectiveSlots) {
      const key = `${s.disciplineId}|${s.category}|${s.eventId}|${s.stage.startsWith("qual") ? "qual" : s.stage}`;
      slotGroups.set(key, [...(slotGroups.get(key) ?? []), s]);
    }
    const nowForSlots = new Date();
    const dedupedSlots = [...slotGroups.values()].map((group) => {
      // Elim redovi se čuvaju pojedinačno: svaki je termin jedne runde (vidi isElimRoundLive).
      const elimSlots = group[0].stage === "elimination" ? group : null;
      if (group.length === 1) return { ...group[0], elimSlots, isLive: isTickerSlotLive(group[0], nowForSlots) };
      const ends = group.map((s) => getTickerSlotEnd(s));
      return {
        ...group[0],
        elimSlots,
        startTime: new Date(Math.min(...group.map((s) => s.startTime.getTime()))),
        endTime: ends.some((e) => e == null) ? null : new Date(Math.max(...ends.map((e) => e!.getTime()))),
        isLive: group.some((s) => isTickerSlotLive(s, nowForSlots)),
      };
    });
    const rawPhases = dedupedSlots.flatMap((slot) => {
      const isLive = slot.isLive;
      const stageKind = slot.stage.startsWith("qual") ? "qual" : slot.stage;
      const individual = individualRows.flatMap((row): Entry[] => {
        if (row.disciplineId !== slot.disciplineId || row.category !== slot.category || row.competitionEventId !== slot.eventId) return [];
        const rank = stageKind === "elimination" ? row.elimRank : stageKind === "final" ? row.finalRank : row.qualRank;
        const total = stageKind === "elimination" ? row.elimTotal : stageKind === "final" ? row.finalTotal : row.qualTotal;
        const nationality = displayNoc(row.nationality);
        // DSQ/DNS/DNF nemaju plasman: ne ulaze u top-3, ali se srpski strelci i dalje izdvajaju sa oznakom.
        const rawRemark = stageKind === "elimination" ? row.elimRemark : stageKind === "final" ? row.finalRemark : row.qualRemark;
        const remark = rawRemark && ["DSQ", "DNS", "DNF"].includes(rawRemark.toUpperCase()) ? rawRemark.toUpperCase() : undefined;
        if (remark) return [{ id: `shooter:${row.shooterId}`, firstName: row.firstName, lastName: row.lastName, clubName: row.clubName ?? null, nationality, countryCode2: nationality === "AIN" ? "AIN" : row.countryCode2 ?? null, rank: 0, total: Number(total ?? 0), round: stageKind === "elimination" ? row.elimRound : null, remark }];
        return rank != null && total != null ? [{ id: `shooter:${row.shooterId}`, firstName: row.firstName, lastName: row.lastName, clubName: row.clubName ?? null, nationality, countryCode2: nationality === "AIN" ? "AIN" : row.countryCode2 ?? null, rank, total: Number(total), round: stageKind === "elimination" ? row.elimRound : null, rpo: stageKind === "qual" && row.qualRemark === "RPO" }] : [];
      });
      const mixed = stageKind === "elimination" ? [] : mixedRows.flatMap((row): Entry[] => {
        if (row.disciplineId !== slot.disciplineId || row.category !== slot.category || row.competitionEventId !== slot.eventId) return [];
        const rank = stageKind === "final" ? row.finalRank : row.qualRank;
        const total = stageKind === "final" ? row.finalTotal : row.qualTotal;
        const names = [row.shooter1Name, row.shooter2Name]
          .filter((name): name is string => Boolean(name))
          .map((name) => {
            const { firstName, lastName } = splitDisplayName(name);
            return firstName ? `${lastName} ${firstName.charAt(0)}.` : lastName;
          })
          .join(" / ");
        const nocCode = displayNoc(row.nocCode)!;
        return rank != null && total != null ? [{ id: `team:${row.nocCode}:${names}`, firstName: "", lastName: names || nocCode, clubName: null, nationality: nocCode, countryCode2: nocCode === "AIN" ? "AIN" : row.countryCode2 ?? NOC_LIST.find((country) => country.noc === nocCode)?.alpha2 ?? null, rank, total: Number(total), round: null }] : [];
      });
      // Elimination relays are separate rankings (each relay advances its own
      // shooters), so every relay becomes its own phase instead of one merged list.
      const eliminationRounds = [...new Set(individual.map((e) => e.round))].sort((a, b) => (a ?? 0) - (b ?? 0));
      const rounds = stageKind === "elimination" && eliminationRounds.length ? eliminationRounds : [null];
      return rounds.flatMap((round, roundIndex) => {
      const allEntries = [...individual.filter((e) => e.round === round), ...mixed].sort((a, b) => a.rank - b.rank);
      const entries = allEntries.filter((e) => !e.remark);
      // Faza u toku se prikazuje i bez rezultata (klijent pokazuje "LIVE · rezultati uskoro");
      // faza koja nije u toku samo ako ima uvezene rezultate (npr. prva partija gotova, druga tek sledi).
      if (!isLive && !allEntries.length) return [];
      const top3 = entries.slice(0, 3);
      const shown = new Set(top3.map((entry) => entry.id));
      // Srpski strelci se izdvajaju samo kad ih je u disciplini najviše SRB_HIGHLIGHT_MAX; više od toga je
      // masovno učešće (državno prvenstvo, mlađi turniri) i lista bi preplavila karticu.
      const srbEntries = [...entries, ...allEntries.filter((e) => e.remark)].filter((entry) => entry.nationality === "SRB");
      const srbHighlights = showSrbHighlight && srbEntries.length <= SRB_HIGHLIGHT_MAX ? srbEntries.filter((entry) => !shown.has(entry.id)) : [];
      const phaseLive = stageKind === "elimination" ? isElimRoundLive(slot.elimSlots, roundIndex, rounds.length, isLive, nowForSlots) : isLive;
      const { elimSlots: _elimSlots, ...phaseSlot } = slot;
      return [{ ...phaseSlot, isLive: phaseLive, hasSrb: allEntries.some((entry) => entry.nationality === "SRB"), discCode: slot.discCode, stage: slot.stage, elimRound: round, isJunior: slot.category !== "senior", top3, srbHighlights }];
      });
    });

    // One discipline (each age category and each separate match counted separately) is one homepage
    // item — qual/elimination/final all stack inside it instead of each
    // phase competing separately for one of the top-4 slots.
    const phaseGroups = new Map<string, typeof rawPhases>();
    for (const phase of rawPhases) {
      const key = `${phase.discCode}|${phase.category}|${phase.eventId}`;
      phaseGroups.set(key, [...(phaseGroups.get(key) ?? []), phase]);
    }
    const groups = [...phaseGroups.values()].map((phases) => {
      // The group's newest/current phase determines its position; Serbian
      // relevance is applied only when choosing the four displayed groups.
      const representative = phases.toSorted(comparePhaseRecency)[0];
      return {
        discCode: representative.discCode,
        stage: representative.stage,
        isJunior: representative.isJunior,
        category: representative.category,
        eventId: representative.eventId,
        isLive: phases.some((p) => p.isLive),
        hasSrb: phases.some((p) => p.hasSrb),
        startTime: representative.startTime,
        endTime: representative.endTime,
        phases: [...phases].sort((a, b) => stageOrder(a.stage) - stageOrder(b.stage)),
      };
    });
    const discResults = selectHomepageCurrentPhases(groups, scope, now).map((group) => {
      // Once qualification results exist, elimination is redundant except for a
      // Serbian shooter who appeared in E but has no qualification result.
      const visiblePhases = selectHomepageDisplayPhases(group.phases, scope);
      const stateOf = (phase?: (typeof group.phases)[number]) => phase && { isLive: phase.isLive, hasResults: phase.top3.length > 0 };
      const markedNoFinal = competition.noFinalGroups.includes(noFinalKey(group.discCode, group.eventId, group.category));
      const sameList = (item: { discCode: string; category: string }) => item.discCode === group.discCode && item.category === group.category;
      // Naziv meča samo kad ista disciplina i kategorija ima više mečeva; "· 22.01." na kraju naziva se skida.
      const matchName = groups.filter(sameList).length > 1
        ? (events.find((event) => event.id === group.eventId)?.name ?? "1. meč").replace(/ · \d{2}\.\d{2}\.$/, "")
        : null;
      const medal = medalStage({
        markedNoFinal,
        discCode: group.discCode,
        level: competition.level,
        competitionOver: (competition.dateEnd ?? competition.date) < today,
        finalScheduled: effectiveSlots.some((s) => sameList(s) && s.eventId === group.eventId && s.stage === "final"),
        final: stateOf(group.phases.find((p) => p.stage === "final")),
        qual: stateOf(group.phases.find((p) => p.stage.startsWith("qual"))),
      });
      return {
      discCode: group.discCode,
      isJunior: group.isJunior,
      category: group.category,
      eventId: group.eventId,
      matchName,
      isLive: group.isLive,
      noFinal: isQualOnlyDiscipline(group.discCode) || (markedNoFinal && !group.phases.some((p) => p.stage === "final" && p.top3.length > 0)),
      awardsQuota: group.category === "senior" && quotaKeys.has(`${competition.id}:${group.discCode}`),
      phases: visiblePhases.map((phase) => ({
        stage: phase.stage,
        elimRound: phase.elimRound,
        category: phase.category,
        isLive: phase.isLive,
        awardsMedals: medal != null && (phase.stage === "final" ? medal === "final" : phase.stage.startsWith("qual") && medal === "qual"),
        qualTop3: phase.top3.map(({ firstName, lastName, clubName, nationality, countryCode2, total, rank, rpo }) => ({ firstName, lastName, clubName, nationality, countryCode2, qualTotal: total, qualRank: rank, rpo, finalTotal: null, finalRank: null })),
        srbHighlights: phase.srbHighlights.map(({ firstName, lastName, clubName, total, rank, round, remark }) => ({ firstName, lastName, clubName, qualRank: remark ? null : rank, qualTotal: total, finalRank: null, finalTotal: null, round, remark })),
      })),
      };
    });
    const country = competition.countryId != null ? countryById.get(competition.countryId) : undefined;
    return { ...competition, countryCode2: country?.code2 ?? null, nocCode: country?.nocCode ?? null, isLive: isCompetitionLive(competition.date, competition.dateEnd, today), collapsed: focusOverrideById.get(competition.id)?.collapsed ?? false, ...(honorsVisibleOnHomepage(competition.honorsHomepageUntil, today) && competition.honorsHomepageScopes.includes(scope) ? {} : { honors: [], honorsTitle: null, honorsTitleEn: null }), discResults };
  });
  const scores = groupTopFormaScores(scoreRows);
  const map = (row: (typeof cacheRows)[number]) => ({ shooterId: row.shooterId, firstName: row.firstName, lastName: row.lastName, nationality: displayNoc(row.nationality), countryCode2: displayNoc(row.nationality) === "AIN" ? "AIN" : row.countryCode2, formaScore: Number(row.forma), trend: row.trend ?? "stable", peak: row.peakCareer == null ? null : Number(row.peakCareer), entriesCount: row.sampleSize, recentScores: scores.get(`${row.shooterId}:${row.discCode}`) ?? [] });
  return { recent, upcoming, topForma: Object.fromEntries(FORMA_DISC_CODES.map((code) => [code, topByDisc[code].map(map)])) as Record<typeof FORMA_DISC_CODES[number], ReturnType<typeof map>[]> };
}

export type HomepageMainData = Awaited<ReturnType<typeof getHomepageMain>>;


"use client";

import { useState, useEffect, useCallback, useMemo, useRef, useTransition, Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, ChevronLeft, RefreshCw, X } from "lucide-react";
import type { QualDetail, FinalDetail, ElimDetail, AgeCategory } from "@shootermarkt/db/schema";
import { DISCIPLINE_META, isEscSoloCode, type RemarkDetails } from "@shootermarkt/db/pdf-import-types";
import { DISCIPLINE_DISPLAY_ORDER } from "@shootermarkt/db/discipline-names";
import { EscSoloResults } from "@/components/result-display/EscSoloResults";
import { NoSearchMatch, ResultSearch, matchesSearch, nocKeywords } from "@/components/result-display/ResultSearch";
import {
  CompetitionQualTable,
  type CompResultRow,
} from "@/components/result-display/CompetitionQualTable";
import {
  CompetitionFinalTable,
  type FinalResultRow,
} from "@/components/result-display/CompetitionFinalTable";
import {
  MixedTeamQualTable,
  isMatchFormat,
  matchTeams,
  type MixedTeamRow,
} from "@/components/result-display/MixedTeamQualTable";
import { TeamResultsTable } from "@/components/result-display/TeamResultsTable";
import type { TeamRow } from "@/lib/competition-teams";
import { startNavigationProgress, finishNavigationProgress } from "@/components/NavigationProgress";
import { isOlympicDiscipline } from "@/lib/olympic-disciplines";
import { isQualOnlyDiscipline, shouldShowFinalMedals, shouldShowQualMedals, type FinalSlot } from "@/lib/final-medals";
import { useLiveResults } from "@/hooks/use-live-results";
import { applyLive, needsRefresh, applyLiveMixed, mixedAsRows } from "@/lib/live-patch";
import { LiveShotsContext } from "@/components/result-display/ResultShots";
import { findLinkedGroup } from "@/lib/linked-group";
import { normalizeFinalDetailsForDisplay } from "@/lib/final-detail";
import { categoryLabel, localizeMatchName } from "@/lib/match-name";
import { disciplineFamily, filterOptions, matchesFilters, type Facets, type Family, type Filters, type Gender } from "@/lib/competition-result-filters";
import { todayKey } from "./ScheduleSection";
import { SheetInsightsProvider, type SheetForma, type SheetOtherResult } from "@/components/result-display/SheetInsights";

export type DisciplineGroup = {
  /** Jedinstven id bloka (ključ + kategorija kad je disciplina podeljena po mečevima) */
  id: string;
  /** Ključ izbora/URL-a: kod discipline, ili "ARM@12" za zaseban meč (competition_events) */
  key: string;
  code: string;
  name: string;
  /** Naziv zasebnog meča istog takmičenja (npr. memorijal drugog dana); null = glavno takmičenje */
  eventName: string | null;
  /** Oznaka bloka: naziv meča, uz kategoriju kad disciplina ima više mečeva */
  label: string | null;
  /** Datum meča (ISO "2026-01-22"), kad je poznat (event ili raspored) */
  date: string | null;
  /** Dani iz rasporeda sa fazama koje se tada pucaju; disciplina u više dana stoji pod svakim u pregledu po danima */
  scheduleDays?: Array<{ date: string; stages: string[] }>;
  apparatus: string | null;
  categories: Array<{
    category: AgeCategory;
    /** Relay: kad je stigao poslednji hitac faze (ISO); faza je UŽIVO još LIVE_FOR_MS od tada. */
    liveSince?: { qual?: string; final?: string };
    results: Array<{
      id: number;
      shooterId: number;
      firstName: string;
      lastName: string;
      birthYear: number | null;
      nationality: string | null;
      avatarUrl: string | null;
      clubName: string | null;
      clubNocCode: string | null;
      elimRound: number | null;
      elimTotal: number | null;
      elimRank: number | null;
      elimDetail: ElimDetail | null;
      elimRemark: string | null;
      qualTotal: string | null;
      qualRank: number | null;
      qualInners: number | null;
      qualified: boolean | null;
      qualDetail: QualDetail | null;
      qualRemark: string | null;
      finalTotal: string | null;
      finalRank: number | null;
      finalDetail: FinalDetail | null;
      finalRemark: string | null;
      remarkDetails: RemarkDetails | null;
      olympicQuota?: boolean;
      hasShots?: boolean;
    }>;
    /** Klupske ekipe iste discipline i kategorije (faza "Ekipno"). */
    teams?: TeamRow[];
  }>;
};

export type MixedTeamGroup = {
  /** Kod za izbor i link: "ARMT", ili "ARMT@<event>" za zaseban meč */
  key: string;
  code: string;
  /** Naziv zasebnog meča; null = glavni meč */
  eventName: string | null;
  category: AgeCategory;
  name: string;
  apparatus: string | null;
  /** Datum kvalifikacija iz rasporeda (ISO), kad postoji */
  date: string | null;
  teams: MixedTeamRow[];
};

type Stage = "elim" | "qual" | "final" | "team" | "gold" | "bronze";

const MATCH_LABELS: Record<string, Record<"gold" | "bronze", string>> = {
  sr: { gold: "Zlatni meč", bronze: "Bronzani meč" },
  en: { gold: "Gold Medal Match", bronze: "Bronze Medal Match" },
};

/** Mešoviti timovi: jedno finale, ili (do 2025) zasebni zlatni i bronzani meč. */
function mixedFinalStages(teams: MixedTeamRow[]): Array<"final" | "gold" | "bronze"> {
  if (!teams.some((t) => t.finalRank != null || t.finalTotal != null)) return [];
  if (!isMatchFormat(teams)) return ["final"];
  return (["gold", "bronze"] as const).filter((medal) => matchTeams(teams, medal).length > 0);
}

type Selection =
  | { kind: "individual"; disciplineCode: string; category: AgeCategory; stage: Stage; elimRound?: number }
  | { kind: "mixed"; disciplineCode: string; category: AgeCategory; stage: Stage; elimRound?: number };

interface Props {
  groups: DisciplineGroup[];
  mixedGroups: MixedTeamGroup[];
  competitionId: number;
  locale: string;
  competitionLevel?: string;
  /** IANA zona takmičenja — "Danas" se računa po njoj. */
  timezone?: string;
  /** Satnica finala (disciplina + kategorija) — medalje se prikazuju tek kad je finale gotovo. */
  finalSlots?: Array<FinalSlot & { disciplineCode: string; category: string }>;
  /** Satnica kvalifikacija: za discipline bez finala medalje se prikazuju tek kad su kvalifikacije gotove. */
  qualSlots?: Array<FinalSlot & { disciplineCode: string; category: string }>;
  /** Admin oznake "nema finala" (`noFinalKey`). */
  noFinalGroups?: string[];
  /** Prvi i poslednji dan takmičenja (ISO): dok traje pregled je po danima, posle po puška/pištolj. */
  dateFrom?: string;
  dateTo?: string | null;
  /** Da li je takmičenje završeno u trenutku renderovanja na serveru (klijent posle hidratacije računa po svojoj zoni). */
  endedOnServer?: boolean;
  /** Termini satnice (svi stage-ovi): dok neki traje, stranica se osvežava svakih 30 s. */
  liveWindows?: Array<{ startTime: string; endTime: string | null }>;
  /** Domaće takmičenje: rezultati stižu sa relay-a, hici uživo preko Realtime-a. */
  relay?: boolean;
  /** Forma po strelcu i disciplini ("shooterId|CODE") za detail sheet. */
  formaByKey?: Record<string, SheetForma>;
}

// ── Fade variants ─────────────────────────────────────────────────────────────

const fadeVariants = {
  hidden: { opacity: 0, y: 6 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.18, ease: "easeOut" as const } },
  exit:   { opacity: 0, y: -4, transition: { duration: 0.12, ease: "easeIn" as const } },
};

// ── Discipline names ──────────────────────────────────────────────────────────

const DISCIPLINE_NAMES: Record<string, { sr: string; en: string }> = {
  ARM:  { sr: "Vazdušna puška M",    en: "Air rifle M" },
  ARW:  { sr: "Vazdušna puška Ž",    en: "Air rifle W" },
  APM:  { sr: "Vazdušni pištolj M",  en: "Air pistol M" },
  APW:  { sr: "Vazdušni pištolj Ž",  en: "Air pistol W" },
  R3PM: { sr: "3×20 puška M",        en: "3×20 rifle M" },
  R3PW: { sr: "3×20 puška Ž",        en: "3×20 rifle W" },
  APMT: { sr: "10m pištolj miks",    en: "Air Pistol Mixed Team" },
  ARMT: { sr: "10m puška miks",      en: "Air Rifle Mixed Team" },
  SPW:  { sr: "Sport pištolj Ž",     en: "Sport pistol W" },
  SPM:  { sr: "Sport pištolj M",     en: "Sport pistol M" },
  RPRM: { sr: "MK ležeći M",         en: "50m prone M" },
  RPRW: { sr: "MK ležeći Ž",         en: "50m prone W" },
  FPM:  { sr: "Pištolj 50m M",       en: "50m pistol M" },
  FPW:  { sr: "Pištolj 50m Ž",       en: "50m pistol W" },
  RFPM: { sr: "Rapid Fire pištolj M", en: "Rapid fire pistol M" },
  STPM: { sr: "Standard pištolj M",  en: "Standard pistol M" },
  STPW: { sr: "Standard pištolj Ž",  en: "Standard pistol W" },
  R3P300M: { sr: "300m 3x20 M",      en: "300m 3x20 M" },
  R3P300W: { sr: "300m 3x20 Ž",      en: "300m 3x20 W" },
  RPR300M: { sr: "300m ležeći M",    en: "300m prone M" },
  RPR300W: { sr: "300m ležeći Ž",    en: "300m prone W" },
  STR300:  { sr: "300m standard puška", en: "300m standard rifle" },
  SOLOARM: { sr: "Vazdušna puška ESC Solo M", en: "Air rifle ESC Solo M" },
  SOLOARW: { sr: "Vazdušna puška ESC Solo Ž", en: "Air rifle ESC Solo W" },
  SOLOAPM: { sr: "Vazdušni pištolj ESC Solo M", en: "Air pistol ESC Solo M" },
  SOLOAPW: { sr: "Vazdušni pištolj ESC Solo Ž", en: "Air pistol ESC Solo W" },
  R3JM: { sr: "3×20 puška jr. M",    en: "3×20 rifle jr. M" },
  R3JW: { sr: "3×20 puška jr. Ž",    en: "3×20 rifle jr. W" },
};

// Keep the overview readable as a program, not as the order rows happened to
// arrive from separate individual and mixed-result queries.
const DISCIPLINE_ORDER = DISCIPLINE_DISPLAY_ORDER;
function disciplineOrder(code: string) {
  const index = DISCIPLINE_ORDER.indexOf(code);
  return index === -1 ? DISCIPLINE_ORDER.length : index;
}

// Dok takmičenje traje, pregled je po danima (discipline bez datuma idu u grupu puška/pištolj posle dana).
// Kad se završi, grupe su puška i pištolj (muški, ženski i miks iste discipline stoje zajedno), olimpijske prve.
const FAMILY_ORDER: Family[] = ["rifle", "pistol"];
const FAMILY_LABELS: Record<string, Record<Family, string>> = {
  sr: { rifle: "Puška", pistol: "Pištolj" },
  en: { rifle: "Rifle", pistol: "Pistol" },
};
// Olimpijske discipline (uključujući miks timove) idu pre neolimpijskih.
const nonOlympic = (code: string) => (isOlympicDiscipline(code) ? 0 : 1);
const ddmm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
function weekday(iso: string, locale: string, format: "long" | "short" = "long"): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale === "sr" ? "sr-Latn-RS" : "en-GB", { weekday: format });
}

function disciplineName(code: string, locale: string): string {
  const entry = DISCIPLINE_NAMES[code];
  if (!entry) return code;
  return locale === "en" ? entry.en : entry.sr;
}

const GENDER_LABELS: Record<string, Record<Gender, string>> = {
  sr: { M: "Muškarci", F: "Žene", X: "Miks" },
  en: { M: "Men", F: "Women", X: "Mixed" },
};
// Čipovi su kratki na oba jezika; puni nazivi (Kadet, Mlađi junior) stoje u podnaslovima.
const CATEGORY_CHIP: Record<Exclude<AgeCategory, "pionir">, string> = { kadet: "U16", mladji_junior: "U18", junior: "Junior", mladji_senior: "U23", senior: "Senior", master: "Master", open: "Open" };
const categoryChip = (category: AgeCategory, locale: string) => (category === "pionir" ? (locale === "en" ? "Pioneer" : "Pionir") : CATEGORY_CHIP[category]);

// ── Phase labels ──────────────────────────────────────────────────────────────

const PHASE_LABELS: Record<string, Record<string, string>> = {
  sr: { elim: "Eliminacije", qual: "Kvalifikacije", final: "Finale", team: "Ekipno" },
  en: { elim: "Elimination", qual: "Qualification", final: "Final", team: "Team" },
};

function eliminationRoundLabel(round: number, locale: string): string {
  return `${(PHASE_LABELS[locale] ?? PHASE_LABELS.en).elim} — relay ${round}`;
}

const NO_WINDOWS: NonNullable<Props["liveWindows"]> = [];

// ── Root ──────────────────────────────────────────────────────────────────────

// useSearchParams na ISR stranici traži Suspense. Fallback je isti prikaz bez izbora iz URL-a,
// pa tabela ostaje u statičkom HTML-u; izbor iz URL-a se primeni posle hidratacije.
/** U kvalifikacionoj listi: ima rezultat, ili (relay uživo) još nije počeo — tada stoji sa „–". */
const inQual = (r: { qualTotal: string | null; qualDetail: unknown }) =>
  r.qualTotal != null || (r.qualDetail != null && typeof r.qualDetail === "object" && "live" in r.qualDetail);

export function CompetitionResultsClient(props: Props) {
  const { groups, locale, formaByKey } = props;
  const insights = useMemo(() => {
    const en = locale === "en";
    // Svi nastupi svakog strelca na ovom takmičenju — sheet prikazuje one koji nisu otvoreni red.
    const byShooter = new Map<number, SheetOtherResult[]>();
    for (const g of groups) {
      const name = disciplineName(g.code, locale);
      for (const c of g.categories) {
        for (const r of c.results) {
          const label = [name, g.label, c.category !== "senior" ? categoryLabel(c.category, locale) : null].filter(Boolean).join(" · ");
          const entry: SheetOtherResult | null =
            r.finalRank != null || r.finalTotal != null ? { id: r.id, label: `${label} · ${en ? "Final" : "Finale"}`, total: r.finalTotal, rank: r.finalRank, stage: "final" }
            : r.qualTotal != null ? { id: r.id, label, total: r.qualTotal, rank: r.qualRank, stage: "qual" } : null;
          if (entry) byShooter.set(r.shooterId, [...(byShooter.get(r.shooterId) ?? []), entry]);
        }
      }
    }
    return { forma: formaByKey ?? {}, othersFor: (shooterId: number, excludeId: number) => (byShooter.get(shooterId) ?? []).filter((o) => o.id !== excludeId) };
  }, [groups, locale, formaByKey]);
  return (
    <SheetInsightsProvider value={insights}>
      <Suspense fallback={<CompetitionResultsView {...props} search="" />}>
        <CompetitionResultsWithSearch {...props} />
      </Suspense>
    </SheetInsightsProvider>
  );
}

function CompetitionResultsWithSearch(props: Props) {
  return <CompetitionResultsView {...props} search={useSearchParams().toString()} />;
}

function CompetitionResultsView({ groups, mixedGroups, competitionId, relay = false, locale, competitionLevel, timezone, finalSlots = [], qualSlots = [], noFinalGroups = [], liveWindows = NO_WINDOWS, dateFrom, dateTo, endedOnServer = false, search }: Props & { search: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const detailRef = useRef<HTMLDivElement>(null);
  // Filteri pregleda žive ovde da prežive otvaranje discipline i povratak.
  const [filters, setFilters] = useState<Filters>({});
  // Overview se unmount-uje dok je disciplina otvorena; pamtimo scroll da ga vratimo na izlazu.
  const overviewScroll = useRef<number | null>(null);

  const urlSelection = useMemo<Selection | null>(() => {
    const params = new URLSearchParams(search);
    const disciplineCode = params.get("disc");
    const stage = params.get("stage");
    if (!disciplineCode || (stage !== "elim" && stage !== "qual" && stage !== "final" && stage !== "team" && stage !== "gold" && stage !== "bronze")) return null;

    const round = Number(params.get("round"));
    const elimRound = stage === "elim" && Number.isInteger(round) && round > 0 ? round : undefined;

    const category = params.get("category") as AgeCategory | null;
    if (params.get("result") === "mixed") {
      // Linkovi bez kategorije (stariji) vode na senior.
      const mixedCategory = category ?? "senior";
      const mixed = findLinkedGroup(mixedGroups, disciplineCode, (group) => group.category === mixedCategory);
      return mixed ? { kind: "mixed", disciplineCode: mixed.key, category: mixedCategory, stage, elimRound } : null;
    }

    if (!category) return null;
    const linked = findLinkedGroup(groups, disciplineCode, (group) => group.categories.some((item) => item.category === category));
    return linked ? { kind: "individual", disciplineCode: linked.key, category, stage, elimRound } : null;
  }, [groups, mixedGroups, search]);
  const [selection, setSelection] = useState<Selection | null>(() => urlSelection);

  useEffect(() => {
    // Browser Back/Forward changes the URL outside of this component's click handlers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelection(urlSelection);
  }, [urlSelection]);

  const setSelectionUrl = useCallback((next: Selection | null, replace = false) => {
    const params = new URLSearchParams(search);
    ["result", "disc", "category", "stage", "round"].forEach((key) => params.delete(key));

    if (next) {
      params.set("result", next.kind);
      params.set("disc", next.disciplineCode);
      params.set("stage", next.stage);
      params.set("category", next.category);
      if (next.stage === "elim" && next.elimRound != null) params.set("round", String(next.elimRound));
    }

    const href = params.size > 0 ? `${pathname}?${params}` : pathname;
    // Samo URL: Next 16 sinhronizuje native history sa useSearchParams, a server se ne zove
    // (stranica je ISR i ne čita searchParams), pa nema čekanja ni pomeranja stranice.
    if (replace) window.history.replaceState(null, "", href);
    else window.history.pushState(null, "", href);
  }, [pathname, search]);

  // Live osvežavanje podataka radi u pozadini (transition ne blokira UI); samo gornja traka pokazuje da traje.
  const [refreshing, startRefresh] = useTransition();
  useEffect(() => {
    if (refreshing) startNavigationProgress();
    else finishNavigationProgress();
  }, [refreshing]);
  // router.refresh() ume da vrati stranicu na vrh; pamtimo poziciju i vraćamo je kad osvežavanje završi.
  const savedScroll = useRef<number | null>(null);
  const refreshing_ = useRef(false);
  useEffect(() => {
    refreshing_.current = refreshing;
    if (refreshing) return;
    const y = savedScroll.current;
    savedScroll.current = null;
    if (y == null) return;
    const restore = () => { if (Math.abs(window.scrollY - y) > 2) window.scrollTo({ top: y, behavior: "instant" }); };
    restore();
    const frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [refreshing]);
  const doRefresh = useCallback(() => {
    savedScroll.current = window.scrollY;
    startRefresh(() => router.refresh());
  }, [router]);

  // Poll umesto Supabase Realtime: pretplata na `results` je svakom posetiocu slala svaki izmenjeni red
  // (sa JSONB serijama) — za 60 strelaca i 50 posetilaca to je glavni Supabase egress tokom meča.
  // Live-fetch cron već briše keš ove stranice kad se rezultati promene, pa refresh dobija sveže iz ISR keša.
  // Bez satnice (relay sa domaćeg takmičenja): uživo je ceo dan takmičenja.
  const liveNoSchedule = useCallback(() => {
    const today = new Date().toLocaleDateString("sv-SE"); // lokalni YYYY-MM-DD
    return liveWindows.length === 0 && dateFrom != null && today >= dateFrom && today <= (dateTo ?? dateFrom);
  }, [liveWindows, dateFrom, dateTo]);
  useEffect(() => {
    const windows = liveWindows.map((w) => {
      const start = Date.parse(w.startTime);
      return { from: start - 5 * 60_000, to: (w.endTime ? Date.parse(w.endTime) : start + 3 * 3600_000) + 30 * 60_000 };
    });
    if (relay) return; // useLiveResults
    const poll = window.setInterval(() => {
      const now = Date.now();
      if (document.visibilityState === "visible" && (liveNoSchedule() || windows.some((w) => now >= w.from && now <= w.to))) doRefresh();
    }, 30_000); // pola ritma crona: novi upis stiže najkasnije ~30 s posle kraja obrade
    return () => window.clearInterval(poll);
  }, [relay, liveWindows, liveNoSchedule, doRefresh]);

  // Plutajuće dugme za osvežavanje prikazujemo dok takmičenje traje (ili uskoro počinje).
  const liveSpans = useMemo(() => liveWindows.map((w) => {
    const start = Date.parse(w.startTime);
    return { from: start - 30 * 60_000, to: (w.endTime ? Date.parse(w.endTime) : start + 3 * 3600_000) + 30 * 60_000 };
  }), [liveWindows]);
  const [isLive, setIsLive] = useState(false);
  useEffect(() => {
    const check = () => { const now = Date.now(); setIsLive(liveNoSchedule() || liveSpans.some((w) => now >= w.from && now <= w.to)); };
    check();
    const id = window.setInterval(check, 30_000);
    return () => window.clearInterval(id);
  }, [liveSpans, liveNoSchedule]);

  // Hici uživo se samo prikazuju preko učitanih redova; sve ostalo (izbor, pregled) radi sa sačuvanim.
  const liveDiscipline = selection ? (selection.kind === "mixed" ? mixedGroups : groups).find((g) => g.key === selection.disciplineCode)?.code ?? null : null;
  const { patches, connected } = useLiveResults({ enabled: relay && isLive, competitionId, discipline: liveDiscipline, onRefresh: doRefresh });
  const missing = useMemo(() => needsRefresh(selection?.kind === "mixed" ? mixedAsRows(mixedGroups) : groups, liveDiscipline, patches), [selection, groups, mixedGroups, liveDiscipline, patches]);
  useEffect(() => {
    if (!missing) return;
    // Baza se puni na 30 s; gledaoci se razmaknu da ne osveže svi odjednom.
    const id = window.setTimeout(doRefresh, 30_000 + Math.random() * 30_000);
    return () => window.clearTimeout(id);
  }, [missing, groups, mixedGroups, doRefresh]);
  const liveGroups = useMemo(() => applyLive(groups, liveDiscipline, patches), [groups, liveDiscipline, patches]);
  const liveMixed = useMemo(() => applyLiveMixed<MixedTeamRow, MixedTeamGroup>(mixedGroups, liveDiscipline, patches), [mixedGroups, liveDiscipline, patches]);
  const liveShots = useMemo(() => ({
    connected,
    // miks: po strelcu, jer član tima nema svoj rezultat
    byResult: selection?.kind === "mixed" ? new Map([...patches].map(([id, p]) => [id, p.shots])) : new Map(groups.filter((g) => g.code === liveDiscipline).flatMap((g) => g.categories).flatMap((c) => c.results)
      .flatMap((r) => { const p = patches.get(r.shooterId); return p ? [[r.id, p.shots] as const] : []; })),
  }), [connected, groups, selection, liveDiscipline, patches]);

  if (groups.length === 0 && mixedGroups.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-20 text-center">
        <p className="mx-auto text-sm font-medium text-[var(--muted)]">
          {locale === "en" ? "No results entered for this competition." : "Nema unetih rezultata za ovo takmičenje."}
        </p>
      </div>
    );
  }

  return (
    <>
    <AnimatePresence mode="wait" initial={false}>
      {selection === null ? (
        <motion.div key="overview" variants={fadeVariants} initial="hidden" animate="visible" exit="exit" onAnimationStart={(def) => {
          if (def !== "visible" || overviewScroll.current == null) return;
          window.scrollTo({ top: overviewScroll.current, behavior: "instant" });
          overviewScroll.current = null;
        }}>
          <CompetitionOverview
            timezone={timezone}
            lastDay={dateTo ?? dateFrom ?? null}
            endedOnServer={endedOnServer}
            groups={groups}
            mixedGroups={mixedGroups}
            locale={locale}
            filters={filters}
            onFiltersChange={setFilters}
            onSelectIndividual={(code, category, stage, elimRound) => {
              const next = { kind: "individual" as const, disciplineCode: code, category, stage, elimRound };
              overviewScroll.current = window.scrollY;
              setSelection(next);
              setSelectionUrl(next);
            }}
            onSelectMixed={(code, category, stage) => {
              const next = { kind: "mixed" as const, disciplineCode: code, category, stage };
              overviewScroll.current = window.scrollY;
              setSelection(next);
              setSelectionUrl(next);
            }}
          />
        </motion.div>
      ) : (
        <motion.div ref={detailRef} key="detail" variants={fadeVariants} initial="hidden" animate="visible" exit="exit" className="scroll-mt-24" onAnimationStart={(def) => { if (def === "visible" && !refreshing_.current) detailRef.current?.scrollIntoView({ block: "start" }); }}>
          <LiveShotsContext value={liveShots}>
          <CompetitionDetail
            groups={liveGroups}
            mixedGroups={liveMixed}
            mixedShots={relay}
            selection={selection}
            locale={locale}
            competitionLevel={competitionLevel}
            finalSlots={finalSlots}
            qualSlots={qualSlots}
            noFinalGroups={noFinalGroups}
            onBack={() => {
              setSelection(null);
              setSelectionUrl(null, true);
            }}
            onStageChange={(stage, elimRound) => {
              const next = { ...selection, stage: stage as Stage, elimRound };
              setSelection(next);
              setSelectionUrl(next, true);
            }}
          />
          </LiveShotsContext>
        </motion.div>
      )}
    </AnimatePresence>
    {/* Van motion.div-a: transform predaka bi pokvario fixed položaj. */}
    {selection !== null && isLive && <RefreshButton onRefresh={doRefresh} refreshing={refreshing} locale={locale} />}
    </>
  );
}

// ── Overview ──────────────────────────────────────────────────────────────────

function CompetitionOverview({
  timezone,
  lastDay,
  endedOnServer,
  groups,
  mixedGroups,
  locale,
  filters,
  onFiltersChange,
  onSelectIndividual,
  onSelectMixed,
}: {
  timezone?: string;
  lastDay: string | null;
  endedOnServer: boolean;
  groups: DisciplineGroup[];
  mixedGroups: MixedTeamGroup[];
  locale: string;
  filters: Filters;
  onFiltersChange: (filters: Filters) => void;
  onSelectIndividual: (code: string, category: AgeCategory, stage: Stage, elimRound?: number) => void;
  onSelectMixed: (code: string, category: AgeCategory, stage: "qual" | "final" | "gold" | "bronze") => void;
}) {
  const reduceMotion = useReducedMotion();
  // Lokalni "danas" tek posle hidratacije (server ne zna vremensku zonu posetioca)
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => setToday(todayKey(timezone)), [timezone]);
  // Po danima dok takmičenje traje; kad je završeno, po puška/pištolj. Pre hidratacije važi izračun servera.
  const ended = today != null && lastDay != null ? today > lastDay : endedOnServer;
  const byDay = !ended && groups.some((g) => g.date);
  // Današnji chip centriran u redu prečica (samo vodoravno, stranica se ne pomera)
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !today) return;
    // Danas, a ako takmičenje nema današnji dan: prvi sledeći, inače poslednji dan
    const days = Array.from(nav.querySelectorAll<HTMLElement>('a[href^="#sekcija-2"]'));
    const chip = days.find((a) => a.getAttribute("href")!.slice(9) >= today) ?? days[days.length - 1];
    if (!chip) return;
    const navRect = nav.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    nav.scrollLeft += chipRect.left - navRect.left - (navRect.width - chipRect.width) / 2;
  }, [today]);
  const todayLabel = locale === "en" ? "Today" : "Danas";
  const now = useNowMinute();
  const groupFacets = (g: DisciplineGroup): Facets => ({ family: disciplineFamily(g.code), categories: g.categories.map((c) => c.category), gender: DISCIPLINE_META[g.code as keyof typeof DISCIPLINE_META]?.gender ?? null });
  const mixedFacets = (g: MixedTeamGroup): Facets => ({ family: disciplineFamily(g.code), categories: [g.category], gender: "X" });
  const options = filterOptions([...groups.map(groupFacets), ...mixedGroups.map(mixedFacets)]);
  // Izabran uzrast sužava i redove kategorija unutar discipline.
  const shownGroups = groups
    .filter((g) => matchesFilters(groupFacets(g), filters))
    .map((g) => (filters.category ? { ...g, categories: g.categories.filter((c) => c.category === filters.category) } : g));
  const shownMixed = mixedGroups.filter((g) => matchesFilters(mixedFacets(g), filters));
  const items: Array<{ key: string; code: string; date: string | null; days?: Array<{ date: string; stages: string[] }>; live?: boolean; node: React.ReactNode }> = [
      // Individual disciplines
      ...shownGroups.map((g) => {
        const totalShooters = g.categories.reduce((count, category) => {
          const eliminationRows = category.results.filter((result) => result.elimRound != null);
          return count + (eliminationRows.length > 0
            ? eliminationRows.length
            : category.results.filter((result) => result.qualTotal != null).length);
        }, 0);
        const singleCat = g.categories.length === 1;
        const singleCatData = singleCat ? g.categories[0] : null;
        // Podeljeni blokovi (id ≠ key) već nose kategoriju u oznaci meča.
        const subCategory = g.id === g.key && singleCatData && (filters.category != null || singleCatData.category !== "senior") ? singleCatData.category : null;

        return { live: g.categories.some((c) => liveAt(c.liveSince?.qual, now) || liveAt(c.liveSince?.final, now)), key: g.id, code: g.code, date: g.date, days: g.scheduleDays, node: (
          <div>
            <div className="flex items-center gap-2.5 mb-2.5">
              <span
                className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold px-2 py-0.5 rounded"
                style={{ background: "var(--brand-primary)", color: "#fff", letterSpacing: "0.06em" }}
              >
                {g.code}
              </span>
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="text-base sm:text-lg font-bold text-[var(--ink)]">{disciplineName(g.code, locale)}</span>
                <MatchLabel group={g} className="text-sm sm:text-base font-semibold" categoryOnly />
                {subCategory && <span className="text-sm sm:text-base font-semibold text-[var(--brand-primary)]">{categoryLabel(subCategory, locale)}</span>}
                {g.date && !byDay && <span className="font-[family-name:var(--font-jetbrains-mono)] text-sm sm:text-base font-medium text-[var(--muted)]">{g.scheduleDays && g.scheduleDays.length > 1 ? `${ddmm(g.scheduleDays[0].date)} – ${ddmm(g.scheduleDays[g.scheduleDays.length - 1].date)}` : ddmm(g.date)}</span>}
              </span>
              <span className="shrink-0 text-[0.8rem] font-[family-name:var(--font-jetbrains-mono)] text-[var(--subtle)] ml-auto">
                {totalShooters} {locale === "en" ? "athletes" : "strelaca"}
              </span>
            </div>

            <div className="rounded-xl border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
              {singleCat && singleCatData ? (
                /* Single category: show phase rows directly */
                <SingleCatRows
                  catData={singleCatData}
                  locale={locale}
                  onSelect={(stage, elimRound) => onSelectIndividual(g.key, singleCatData.category, stage, elimRound)}
                />
              ) : (
                /* Multiple categories: category rows */
                g.categories.map((cat) => {
                  const hasFinal = cat.results.some((r) => r.finalRank != null || r.finalTotal != null);
                  const hasElim = cat.results.some((r) => r.elimRound != null);
                  const hasQual = cat.results.some(inQual);
                  return (
                    <button
                      key={cat.category}
                      onClick={() => onSelectIndividual(g.key, cat.category, hasQual ? "qual" : hasElim ? "elim" : "team")}
                      className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-sm font-semibold text-[var(--ink)] truncate">
                          {categoryLabel(cat.category, locale)}
                        </span>
                        <LivePhaseBadge since={[cat.liveSince?.qual, cat.liveSince?.final].filter(Boolean).sort().at(-1)} locale={locale} />
                        <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">
                          {cat.results.length}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {hasElim && <PhaseBadge label="E" elim />}
                        {hasQual && <PhaseBadge label="Q" active />}
                        {hasFinal && <PhaseBadge label="F" accent />}
                        {!!cat.teams?.length && <PhaseBadge label="T" team />}
                        <ChevronRight size={14} className="text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150 ml-0.5" aria-hidden="true" />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) };
      }),

      // Mixed team disciplines
      ...shownMixed.map((g) => ({ key: `${g.key}|${g.category}`, code: g.code, date: g.date, node: (
        <div>
          <div className="flex items-center gap-2.5 mb-2.5">
            <span
              className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-xs font-bold px-2 py-0.5 rounded"
              style={{ background: "var(--brand-primary)", color: "#fff", letterSpacing: "0.06em" }}
            >
              {g.code}
            </span>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <span className="text-base sm:text-lg font-bold text-[var(--ink)]">{disciplineName(g.code, locale)}</span>
              {(g.category !== "senior" || filters.category != null) && <span className="text-sm sm:text-base font-semibold text-[var(--brand-primary)]">{categoryLabel(g.category, locale)}</span>}
              {g.date && !byDay && <span className="font-[family-name:var(--font-jetbrains-mono)] text-sm sm:text-base font-medium text-[var(--muted)]">{ddmm(g.date)}</span>}
            </span>
            <span className="shrink-0 text-[0.8rem] font-[family-name:var(--font-jetbrains-mono)] text-[var(--subtle)] ml-auto">
              {g.teams.length} {locale === "en" ? "teams" : "timova"}
            </span>
          </div>

          <div className="rounded-xl border border-[var(--border)] overflow-hidden divide-y divide-[var(--border)]">
            <button
              onClick={() => onSelectMixed(g.key, g.category, "qual")}
              className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <PhaseBadge label="Q" active />
                <span className="text-sm font-semibold text-[var(--ink)]">{(PHASE_LABELS[locale] ?? PHASE_LABELS.en).qual}</span>
                <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">
                  {g.teams.length}
                </span>
              </div>
              <ChevronRight size={14} className="shrink-0 text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" />
            </button>
            {mixedFinalStages(g.teams).map((stage) => <button key={stage} onClick={() => onSelectMixed(g.key, g.category, stage)} className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"><div className="flex items-center gap-2.5 min-w-0"><PhaseBadge label={stage === "final" ? "F" : stage === "gold" ? "G" : "B"} accent /><span className="text-sm font-semibold text-[var(--ink)]">{stage === "final" ? (PHASE_LABELS[locale] ?? PHASE_LABELS.en).final : (MATCH_LABELS[locale] ?? MATCH_LABELS.en)[stage]}</span><span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">{stage === "final" ? g.teams.filter((t) => t.finalRank != null || t.finalTotal != null).length : matchTeams(g.teams, stage).length}</span></div><ChevronRight size={14} className="shrink-0 text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" /></button>)}
          </div>
        </div>
      ) })),
  ];

  // Disciplina koja se puca u više dana stoji pod svakim danom, sa oznakom faza tog dana (npr. "Precizna faza", "Brza faza + Finale").
  const phaseText = (stages: string[]) => {
    const lang = locale === "en"
      ? { qual: "Qualification", qual_rapid: "Rapid", qual_precision: "Precision", elimination: "Elimination", final: "Final" }
      : { qual: "Kvalifikacije", qual_rapid: "Brza faza", qual_precision: "Precizna faza", elimination: "Eliminacije", final: "Finale" };
    const order = ["qual_precision", "qual_rapid", "qual", "elimination", "final"];
    return order.filter((st) => stages.includes(st)).map((st) => lang[st as keyof typeof lang]).join(" + ");
  };
  const dayItems = items.flatMap((item) => {
    const days = item.days;
    if (!byDay || !days || days.length < 2) return [item];
    return days.map((d) => ({
      ...item,
      key: `${item.key}@${d.date}`,
      date: d.date,
      node: (
        <div>
          <p className="mb-1.5 text-[0.7rem] font-semibold uppercase tracking-wide text-[var(--muted)]">{phaseText(d.stages)}</p>
          {item.node}
        </div>
      ),
    }));
  });

  // Sekcija: dan (kad je pregled po danima i stavka ima datum), inače grupa disciplina. Unutar sekcije po kodu discipline.
  // Faze UŽIVO (Relay, do 15 min posle poslednjeg hica) privremeno stoje u sekciji na vrhu, da budu odmah dostupne.
  const sectionOf = (item: { code: string; date: string | null; live?: boolean }): string => (item.live ? LIVE_SECTION : byDay && item.date ? item.date : disciplineFamily(item.code));
  // uživo, pa dani (ISO) hronološki, pa grupe disciplina; "!" je u ASCII pre cifara, "~" posle
  const sectionRank = (key: string) => (key === LIVE_SECTION ? "!" : /^\d/.test(key) ? key : `~${FAMILY_ORDER.indexOf(key as Family)}`);
  const sections = [...new Set(dayItems.map(sectionOf))].sort((a, b) => (sectionRank(a) < sectionRank(b) ? -1 : 1));
  const familyLabels = FAMILY_LABELS[locale] ?? FAMILY_LABELS.en;

  const isDaySection = (section: string) => /^\d/.test(section);
  // Naslovi sekcija zavise od celog takmičenja, da filter ne ukloni kontekst.
  // Dan se naslovljava i kad je jedini, jer blokovi tada nemaju svoj datum.
  const allSections = [...new Set([...groups, ...mixedGroups].map(sectionOf))];
  const showHeadings = allSections.length > 1 || allSections.some(isDaySection) || sections.includes(LIVE_SECTION);
  const showDayNav = allSections.filter(isDaySection).length > 0 && allSections.length > 1;
  const daySections = sections.filter(isDaySection);
  const en = locale === "en";
  const hasFilterBar = Object.values(options).some((values) => values.length > 0);

  return (
    <div className="flex flex-col gap-10">
      {(hasFilterBar || (showDayNav && daySections.length > 0)) && (
        <div className="-mb-4 flex flex-col gap-2">
          {hasFilterBar && (
            <div className="flex flex-wrap gap-2">
              <FilterGroup label={en ? "Weapon" : "Oružje"} options={options.family} text={(f) => familyLabels[f]} value={filters.family} onChange={(family) => onFiltersChange({ ...filters, family })} />
              <FilterGroup label={en ? "Age category" : "Uzrasna kategorija"} options={options.category} text={(c) => categoryChip(c, locale)} value={filters.category} onChange={(category) => onFiltersChange({ ...filters, category })} />
              <FilterGroup label={en ? "Gender" : "Pol"} options={options.gender} text={(g) => (GENDER_LABELS[locale] ?? GENDER_LABELS.en)[g]} value={filters.gender} onChange={(gender) => onFiltersChange({ ...filters, gender })} />
            </div>
          )}
          {showDayNav && daySections.length > 0 && (
            // Prečice do dana: sidra (rade i bez JS-a), skrol bez menjanja URL-a
            <nav
              ref={navRef}
              aria-label={en ? "Jump to day" : "Skok na dan"}
              className="flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 [scrollbar-width:none]"
            >
              {daySections.map((section) => (
                <a
                  key={section}
                  href={`#sekcija-${section}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(`sekcija-${section}`)?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
                  }}
                  className="flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted)] transition-colors duration-150 hover:bg-[var(--bg)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand-primary)]"
                >
                  {section === today ? <span className="text-[var(--brand-primary)]">{todayLabel}</span> : weekday(section, locale, "short")}
                  <span className="font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] font-medium normal-case tracking-normal text-[var(--subtle)]">{ddmm(section)}</span>
                </a>
              ))}
            </nav>
          )}
        </div>
      )}
      {items.length === 0 && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-12 text-center">
          <p className="mx-auto text-sm text-[var(--muted)]">{en ? "No disciplines match these filters." : "Nema disciplina za izabrane filtere."}</p>
          <button type="button" onClick={() => onFiltersChange({})} className="mt-3 text-sm font-semibold text-[var(--brand-primary)] hover:underline">{en ? "Clear filters" : "Poništi filtere"}</button>
        </div>
      )}
      {sections.map((section) => {
        const sectionItems = dayItems
          .filter((item) => sectionOf(item) === section)
          // Olimpijske discipline prve.
          .sort((a, b) => nonOlympic(a.code) - nonOlympic(b.code) || disciplineOrder(a.code) - disciplineOrder(b.code));
        const isDay = /^\d/.test(section);
        return (
          <section key={section} id={`sekcija-${section}`} className="flex scroll-mt-24 flex-col gap-5" aria-label={isDay ? `${weekday(section, locale)} ${ddmm(section)}` : section === LIVE_SECTION ? (en ? "Live" : "Uživo") : familyLabels[section as Family]}>
            {showHeadings && (
              <h3 className="flex items-center gap-3 font-[family-name:var(--font-barlow-condensed)] font-extrabold uppercase text-[var(--ink)] text-2xl leading-none tracking-[-0.01em]">
                {isDay ? (
                  <>
                    <span className={section === today ? "text-[var(--brand-primary)]" : undefined}>{section === today ? todayLabel : weekday(section, locale)}</span>
                    <span className="font-[family-name:var(--font-jetbrains-mono)] text-[0.875rem] font-medium text-[var(--muted)] translate-y-px">{ddmm(section)}</span>
                  </>
                ) : section === LIVE_SECTION ? (
                  <span className="inline-flex items-center gap-2 text-[oklch(0.55_0.2_25)]"><span className="size-2 rounded-full bg-current animate-pulse" aria-hidden="true" />{en ? "Live" : "Uživo"}</span>
                ) : (
                  <span>{familyLabels[section as Family]}</span>
                )}
                <span className="h-px flex-1 bg-[var(--border)]" aria-hidden="true" />
              </h3>
            )}
            {sectionItems.map((item) => <div key={item.key}>{item.node}</div>)}
          </section>
        );
      })}
    </div>
  );
}

// ── Filter group ──────────────────────────────────────────────────────────────

/** Klik na izabranu vrednost poništava filter; X pored nje to i pokazuje. */
function FilterGroup<T extends string>({ label, options, text, value, onChange }: { label: string; options: T[]; text: (option: T) => string; value: T | undefined; onChange: (value: T | undefined) => void }) {
  if (options.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 [scrollbar-width:none]">
      {options.map((key) => {
        const active = value === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? undefined : key)}
            className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--brand-primary)] ${
              active ? "bg-[var(--brand-primary)] text-white" : "text-[var(--muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
            }`}
          >
            {text(key)}
            {active && <X size={13} strokeWidth={2.75} aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  );
}

// ── Single-category phase rows ────────────────────────────────────────────────

function SingleCatRows({
  catData,
  locale,
  onSelect,
}: {
  catData: DisciplineGroup["categories"][number];
  locale: string;
  onSelect: (stage: Stage, elimRound?: number) => void;
}) {
  const hasElim = catData.results.some((r) => r.elimRound != null);
  const hasQual = catData.results.some(inQual);
  const hasFinal = catData.results.some((r) => r.finalRank != null || r.finalTotal != null);

  // Collect distinct elim rounds sorted
  const elimRounds = hasElim
    ? [...new Set(catData.results.map((r) => r.elimRound).filter((r): r is number => r != null))].sort((a, b) => a - b)
    : [];

  return (
    <>
      {/* Elimination: one row per round */}
      {elimRounds.map((rnd) => {
        const count = catData.results.filter((r) => r.elimRound === rnd).length;
        return (
          <button
            key={`e${rnd}`}
            onClick={() => onSelect("elim", rnd)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <PhaseBadge label="E" elim />
              <span className="text-sm font-semibold text-[var(--ink)] truncate">
                {eliminationRoundLabel(rnd, locale)}
              </span>
              <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">
                {count}
              </span>
            </div>
            <ChevronRight size={14} className="text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" />
          </button>
        );
      })}

      {/* Qualification */}
      {hasQual && (
        <button
          onClick={() => onSelect("qual")}
          className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PhaseBadge label="Q" active />
            <span className="text-sm font-semibold text-[var(--ink)] truncate">
              {(PHASE_LABELS[locale] ?? PHASE_LABELS.en).qual}
            </span>
            <LivePhaseBadge since={catData.liveSince?.qual} locale={locale} />
            <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">
              {catData.results.filter((r) => r.qualTotal != null).length}
            </span>
          </div>
          <ChevronRight size={14} className="text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" />
        </button>
      )}

      {/* Final */}
      {hasFinal && (
        <button
          onClick={() => onSelect("final")}
          className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PhaseBadge label="F" accent />
            <span className="text-sm font-semibold text-[var(--ink)] truncate">
              {(PHASE_LABELS[locale] ?? PHASE_LABELS.en).final}
            </span>
            <LivePhaseBadge since={catData.liveSince?.final} locale={locale} />
          </div>
          <ChevronRight size={14} className="text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" />
        </button>
      )}

      {/* Team */}
      {!!catData.teams?.length && (
        <button
          onClick={() => onSelect("team")}
          className="w-full flex items-center justify-between gap-3 px-4 py-3.5 bg-[var(--surface)] hover:bg-[var(--surface-2)] transition-colors duration-150 group text-left"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PhaseBadge label="T" team />
            <span className="text-sm font-semibold text-[var(--ink)] truncate">
              {(PHASE_LABELS[locale] ?? PHASE_LABELS.en).team}
            </span>
            <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] text-[var(--muted)] leading-none self-center translate-y-px">
              {catData.teams.length}
            </span>
          </div>
          <ChevronRight size={14} className="text-[var(--subtle)] group-hover:text-[var(--ink)] transition-colors duration-150" aria-hidden="true" />
        </button>
      )}
    </>
  );
}

// ── Match label ───────────────────────────────────────────────────────────────

/** Kategorija crvena, naziv meča crn. Podeljen blok (id ≠ key) ima oznaku "Kategorija · meč".
 *  Pregled prikazuje samo kategoriju (categoryOnly): naziv meča je tamo interna informacija. */
function MatchLabel({ group, className, categoryOnly }: { group: DisciplineGroup; className: string; categoryOnly?: boolean }) {
  if (!group.label) return null;
  const parts = group.label.split(" · ");
  const category = group.id !== group.key ? parts.shift() : null;
  return (
    <>
      {category && <span className={`${className} text-[var(--brand-primary)]`}>{category}</span>}
      {!categoryOnly && parts.length > 0 && <span className={`${className} text-[var(--ink)]`}>{parts.join(" · ")}</span>}
    </>
  );
}

// ── Phase badge ───────────────────────────────────────────────────────────────

const LIVE_SECTION = "live";
/** Faza je UŽIVO dok hici stižu preko Relay-a, i još 15 min posle poslednjeg. */
const LIVE_FOR_MS = 15 * 60_000; // hici stižu bez prekida dok partija traje; pauza između partija je duža

/** Vreme na minut, tek posle hidratacije (server i klijent prvo crtaju isto). */
function useNowMinute(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, []);
  return now;
}
const liveAt = (since: string | undefined, now: number | null) => !!since && now != null && now - Date.parse(since) <= LIVE_FOR_MS;

function LivePhaseBadge({ since, locale }: { since?: string; locale: string }) {
  const now = useNowMinute();
  if (!liveAt(since, now)) return null;
  return (
    <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[0.62rem] font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)] text-[oklch(0.55_0.2_25)] bg-[color-mix(in_oklch,oklch(0.6_0.2_25)_12%,transparent)]">
      <span className="size-1.5 rounded-full bg-current animate-pulse" aria-hidden="true" />
      {locale === "en" ? "Live" : "Uživo"}
    </span>
  );
}

function PhaseBadge({
  label,
  active = false,
  accent = false,
  elim = false,
  team = false,
}: {
  label: string;
  active?: boolean;
  accent?: boolean;
  elim?: boolean;
  team?: boolean;
}) {
  if (elim || team) {
    const hue = team ? 300 : 30;
    return (
      <span
        className="inline-flex w-6 justify-center items-center px-2 py-0.5 rounded text-[0.7rem] font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)]"
        style={{
          background: `color-mix(in oklch, oklch(0.65 0.15 ${hue}) 12%, transparent)`,
          color: `oklch(0.55 0.15 ${hue})`,
          border: `1px solid color-mix(in oklch, oklch(0.65 0.15 ${hue}) 25%, transparent)`,
        }}
      >
        {label}
      </span>
    );
  }
  if (accent) {
    return (
      <span
        className="inline-flex w-6 justify-center items-center px-2 py-0.5 rounded text-[0.7rem] font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)]"
        style={{
          background: "color-mix(in oklch, var(--brand-accent) 12%, transparent)",
          color: "var(--brand-accent)",
          border: "1px solid color-mix(in oklch, var(--brand-accent) 22%, transparent)",
        }}
      >
        {label}
      </span>
    );
  }
  if (active) {
    return (
      <span
        className="inline-flex w-6 justify-center items-center px-2 py-0.5 rounded text-[0.7rem] font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)]"
        style={{
          background: "color-mix(in oklch, var(--success) 12%, transparent)",
          color: "var(--success)",
          border: "1px solid color-mix(in oklch, var(--success) 22%, transparent)",
        }}
      >
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex w-6 justify-center items-center px-2 py-0.5 rounded text-[0.7rem] font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)] bg-[var(--surface-2)] text-[var(--subtle)] border border-[var(--border)]">
      {label}
    </span>
  );
}

// ── Detail ────────────────────────────────────────────────────────────────────

function RefreshButton({ onRefresh, refreshing, locale }: { onRefresh: () => void; refreshing: boolean; locale: string }) {
  const label = locale === "en" ? "Refresh results" : "Osveži rezultate";
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={refreshing}
      aria-label={label}
      title={label}
      className={`fixed right-4 z-40 inline-flex size-12 items-center justify-center rounded-full border shadow-lg transition-[color,background-color,border-color,transform] duration-150 active:scale-95 disabled:cursor-default ${refreshing ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white" : "border-[var(--border)] bg-[var(--surface)] text-[var(--brand-primary)]"}`}
      style={{ bottom: "max(1rem, env(safe-area-inset-bottom))" }}
    >
      <RefreshCw size={20} aria-hidden="true" className={refreshing ? "animate-spin" : undefined} />
    </button>
  );
}

function CompetitionDetail({
  groups,
  mixedGroups,
  mixedShots,
  selection,
  locale,
  competitionLevel,
  finalSlots,
  qualSlots,
  noFinalGroups,
  onBack,
  onStageChange,
}: {
  groups: DisciplineGroup[];
  mixedGroups: MixedTeamGroup[];
  /** Mete za miks: pogotke imaju samo domaća takmičenja (sius-relay). */
  mixedShots: boolean;
  selection: Selection;
  locale: string;
  competitionLevel?: string;
  finalSlots: NonNullable<Props["finalSlots"]>;
  qualSlots: NonNullable<Props["qualSlots"]>;
  noFinalGroups: string[];
  onBack: () => void;
  onStageChange: (stage: string, elimRound?: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const en = locale === "en";
  // Pretraga strelca/nacije (kvalifikacije, eliminacije, miks); nova disciplina kreće od prazne.
  const [query, setQuery] = useState("");
  const [queryKey, setQueryKey] = useState(`${selection.disciplineCode}|${selection.category}`);
  if (queryKey !== `${selection.disciplineCode}|${selection.category}`) { setQueryKey(`${selection.disciplineCode}|${selection.category}`); setQuery(""); }
  // Sat za odluku o medaljama u finalu (finale se završava dok je stranica otvorena).
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const selectorTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const };

  if (selection.kind === "mixed") {
    const mixedGroup = mixedGroups.find((g) => g.key === selection.disciplineCode && g.category === selection.category);
    const finalStages = mixedGroup ? mixedFinalStages(mixedGroup.teams) : [];
    const mixedStage = selection.stage;
    const stageTeams = mixedGroup ? (mixedStage === "gold" || mixedStage === "bronze" ? matchTeams(mixedGroup.teams, mixedStage) : mixedGroup.teams) : [];
    const mixedSearchable = selection.stage === "qual";
    const shownTeams = mixedSearchable && query.trim()
      ? stageTeams.filter((t) => matchesSearch(query, t.shooter1Name, t.shooter2Name, t.clubName, nocKeywords(t.nocCode)))
      : stageTeams;
    const showMixedMedals = shouldShowFinalMedals(finalSlots.find((slot) => slot.disciplineCode === (mixedGroup?.code ?? selection.disciplineCode) && slot.category === selection.category), [], now)
      && !stageTeams.some((team) => team.shooter1FinalDetail?.live); // relay: finale još traje

    return (
      <div>
        <div className="flex flex-col items-start gap-2 mb-5 sm:flex-row sm:items-center sm:gap-3">
          <button
            onClick={onBack}
            className="shrink-0 flex items-center gap-1 text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] transition-colors duration-150"
            aria-label={locale === "en" ? "Back to disciplines" : "Nazad na pregled disciplina"}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            {locale === "en" ? "Back" : "Nazad"}
</button>
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <span
              className="font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] font-bold px-2 py-0.5 rounded shrink-0"
              style={{ background: "var(--brand-primary)", color: "#fff", letterSpacing: "0.06em" }}
            >
              {mixedGroup?.code ?? selection.disciplineCode}
            </span>
            <h3
              className="font-[family-name:var(--font-barlow-condensed)] font-bold text-[var(--ink)] uppercase truncate"
              style={{ fontSize: "1.5rem", letterSpacing: "-0.02em", lineHeight: 1.2 }}
            >
              {mixedGroup ? disciplineName(mixedGroup.code, locale) : ""}{selection.category !== "senior" && <> · <span className="text-[var(--brand-primary)]">{categoryLabel(selection.category, locale)}</span></>}{mixedGroup?.eventName && ` · ${localizeMatchName(mixedGroup.eventName, locale)}`}
            </h3>
          </div>
        </div>

        <div className="sm:flex sm:items-start sm:gap-3">
        {finalStages.length > 0 && (
          <div className="flex items-center gap-0.5 mb-5 p-1 bg-[var(--surface)] rounded-lg w-fit border border-[var(--border)] max-w-full overflow-x-auto">
            {(["qual", ...finalStages] as const).map((s) => (
              <button
                key={s}
                onClick={() => onStageChange(s)}
                className={`flex shrink-0 items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold uppercase tracking-wide transition-colors duration-150 ${
                  selection.stage === s ? "bg-[var(--bg)] text-[var(--ink)] shadow-sm" : "text-[var(--muted)] hover:text-[var(--ink)]"
                }`}
              >
                {s === "qual" ? (
                  <><PhaseBadge label="Q" active={selection.stage === "qual"} />{(PHASE_LABELS[locale] ?? PHASE_LABELS.en).qual}</>
                ) : (
                  <><PhaseBadge label={s === "final" ? "F" : s === "gold" ? "G" : "B"} accent={selection.stage === s} />{s === "final" ? (PHASE_LABELS[locale] ?? PHASE_LABELS.en).final : (MATCH_LABELS[locale] ?? MATCH_LABELS.en)[s]}</>
                )}
              </button>
            ))}
          </div>
        )}

        {mixedSearchable && stageTeams.length > 0 && <ResultSearch value={query} onChange={setQuery} en={en} count={shownTeams.length} total={stageTeams.length} className="mb-5 sm:ml-auto" />}
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={selection.stage} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.22 } }} exit={{ opacity: 0, transition: { duration: 0.16 } }}>
            {shownTeams.length === 0 && query.trim() ? <NoSearchMatch query={query} en={en} /> : <MixedTeamQualTable teams={shownTeams} apparatus={mixedGroup?.apparatus ?? null} disciplineCode={mixedShots ? mixedGroup?.code : undefined} stage={selection.stage === "qual" ? "qual" : "final"} showMedals={showMixedMedals} />}
          </motion.div>
        </AnimatePresence>
      </div>
    );
  }

  // Individual discipline
  const group = groups.find((g) => g.key === selection.disciplineCode && g.categories.some((c) => c.category === selection.category));
  const catGroup = group?.categories.find((c) => c.category === selection.category);
  const showCategory = (group?.categories.length ?? 0) > 1;

  const hasFinal = catGroup?.results.some((r) => r.finalRank != null || r.finalTotal != null) ?? false;
  const hasElim = catGroup?.results.some((r) => r.elimRound != null) ?? false;
  const hasQual = catGroup?.results.some(inQual) ?? false;

  // Distinct elimination rounds sorted
  const elimRounds = hasElim
    ? [...new Set(catGroup!.results.map((r) => r.elimRound).filter((r): r is number => r != null))].sort((a, b) => a - b)
    : [];

  // Current elim round shown in detail (default to first)
  const currentElimRound = selection.stage === "elim"
    ? (selection.elimRound ?? elimRounds[0])
    : elimRounds[0];

  const qualRows: CompResultRow[] =
    // Strelci koji su samo u eliminacijama (bez kvalifikacionog nastupa) ne idu u kval. listu.
    catGroup?.results.filter((r) => inQual(r) || r.qualRank != null || r.qualRemark != null).map((r) => ({
      id: r.id,
      shooterId: r.shooterId,
      firstName: r.firstName,
      lastName: r.lastName,
      birthYear: r.birthYear,
      clubDisplay: r.clubName ?? r.clubNocCode ?? "",
      nationality: r.nationality,
      avatarUrl: r.avatarUrl,
      qualTotal: r.qualTotal,
      qualRank: r.qualRank,
      qualInners: r.qualInners,
      qualified: r.qualified,
      qualDetail: r.qualDetail,
      remark: r.qualRemark,
      remarkDetails: r.remarkDetails?.qual ?? null,
      disciplineCode: group?.code ?? "",
      apparatus: group?.apparatus ?? null,
      olympicQuota: r.olympicQuota,
      hasShots: r.hasShots,
      shotStage: "qual" as const,
    })) ?? [];

  // Elim rows reuse CompetitionQualTable's row shape so both tables render identically
  const elimRows: CompResultRow[] =
    catGroup?.results
      .filter((r) => r.elimRound === currentElimRound)
      .map((r) => ({
        id: r.id,
        shooterId: r.shooterId,
        firstName: r.firstName,
        lastName: r.lastName,
        birthYear: r.birthYear,
        clubDisplay: r.clubName ?? r.clubNocCode ?? "",
        nationality: r.nationality,
        avatarUrl: r.avatarUrl,
        qualTotal: r.elimTotal != null ? String(r.elimTotal) : null,
        qualRank: r.elimRank,
        qualInners: r.elimDetail?.inners ?? null,
        // Elimination is a separate performance from qualification — no "Q"
        // (qualified-for-final) badge here, but its own remark now flows
        // through independently instead of being copied from qual.
        qualified: null,
        qualDetail: r.elimDetail,
        remark: r.elimRemark,
        remarkDetails: r.remarkDetails?.elim ?? null,
        disciplineCode: group?.code ?? "",
        apparatus: group?.apparatus ?? null,
        hasShots: r.hasShots,
        shotStage: "elim" as const,
      })) ?? [];

  const rawFinalRows: FinalResultRow[] =
    catGroup?.results
      // DSQ/DNS in the final has neither rank nor total — keep it visible via its remark.
      .filter((r) => r.finalRank != null || r.finalTotal != null || r.finalRemark != null)
      .map((r) => ({
        id: r.id,
        shooterId: r.shooterId,
        firstName: r.firstName,
        lastName: r.lastName,
        birthYear: r.birthYear,
        avatarUrl: r.avatarUrl,
        clubDisplay: r.clubName ?? r.clubNocCode ?? "",
        nationality: r.nationality,
        finalTotal: r.finalTotal,
        finalRank: r.finalRank,
        finalDetail: r.finalDetail,
        disciplineCode: group?.code ?? "",
        remark: r.finalRemark,
        remarkDetails: r.remarkDetails?.final ?? null,
        olympicQuota: r.olympicQuota,
        hasShots: r.hasShots,
      })) ?? [];
  // Stara finala (samo zbirovi serija) → isti prikaz kao live: Klečeći/Ležeći… ili S1, S2, 11–12…
  const finalRowsByRank = [...rawFinalRows].sort((a, b) => (a.finalRank ?? Infinity) - (b.finalRank ?? Infinity));
  const displayDetails = normalizeFinalDetailsForDisplay(group?.code ?? "", finalRowsByRank.map((r) => r.finalDetail));
  const finalRows: FinalResultRow[] = finalRowsByRank.map((r, i) => ({ ...r, finalDetail: displayDetails[i] as FinalResultRow["finalDetail"] }));
  const finalSlot = selection.kind === "individual"
    ? finalSlots.find((slot) => slot.disciplineCode === selection.disciplineCode && slot.category === selection.category)
    : undefined;
  const showFinalMedals = shouldShowFinalMedals(
    finalSlot,
    [...finalRows].sort((a, b) => (a.finalRank ?? Infinity) - (b.finalRank ?? Infinity)).map((r) => r.finalDetail),
    now,
  );

  // Bez finala (format discipline ili admin oznaka): medalje u tabeli kvalifikacija, kad su kvalifikacije završene.
  const showQualMedals = selection.kind === "individual"
    && (isQualOnlyDiscipline(selection.disciplineCode.split("@")[0])
      || (!hasFinal && noFinalGroups.includes(`${selection.disciplineCode}|${selection.category}`)))
    && shouldShowQualMedals(qualSlots.filter((slot) => slot.disciplineCode === selection.disciplineCode && slot.category === selection.category), now);

  const teamRows = catGroup?.teams ?? [];

  // Build stage toggle options in correct order: Elim → Qual → Final → Team
  type StageOption = { key: Stage; label: string; shortLabel: string; badge: React.ReactNode };
  const phaseL = PHASE_LABELS[locale] ?? PHASE_LABELS.en;
  const stageOptions: StageOption[] = [
    ...(hasElim ? [{ key: "elim" as Stage, label: phaseL.elim, shortLabel: "Elim.", badge: <PhaseBadge label="E" elim={selection.stage === "elim"} /> }] : []),
    ...(hasQual ? [{ key: "qual" as Stage, label: phaseL.qual, shortLabel: locale === "en" ? "Qual." : "Kval.", badge: <PhaseBadge label="Q" active={selection.stage === "qual"} /> }] : []),
    ...(hasFinal ? [{ key: "final" as Stage, label: phaseL.final, shortLabel: phaseL.final, badge: <PhaseBadge label="F" accent={selection.stage === "final"} /> }] : []),
    ...(teamRows.length ? [{ key: "team" as Stage, label: phaseL.team, shortLabel: phaseL.team, badge: <PhaseBadge label="T" accent={selection.stage === "team"} /> }] : []),
  ];

  // ESC Solo nema Q/E/F tabove: jedna stranica sa mečevima i obe kvalifikacije.
  const isSolo = isEscSoloCode(group?.code ?? selection.disciplineCode);

  // If the selected stage no longer applies (e.g. qual hasn't started yet), fall back to a valid one
  const effectiveStage: Stage = stageOptions.some((o) => o.key === selection.stage)
    ? selection.stage
    : (stageOptions[0]?.key ?? "qual");

  const searchable = !isSolo && effectiveStage !== "final";
  const stageRows = effectiveStage === "elim" ? elimRows : qualRows;
  const rowMatches = (r: CompResultRow) => matchesSearch(query, r.firstName, r.lastName, r.clubDisplay, nocKeywords(r.nationality));
  const searching = searchable && query.trim() !== "";
  const shownElimRows = searching ? elimRows.filter(rowMatches) : elimRows;
  const shownQualRows = searching ? qualRows.filter(rowMatches) : qualRows;
  const shownTeamRows = searching ? teamRows.filter((team) => matchesSearch(query, team.teamName, ...team.members.flatMap((m) => [m.name, m.firstName, m.lastName]))) : teamRows;
  const [searchCount, searchTotal] = effectiveStage === "team" ? [shownTeamRows.length, teamRows.length]
    : [(effectiveStage === "elim" ? shownElimRows : shownQualRows).length, stageRows.length];

  return (
    <div>
      {/* ── Detail header ───────────────────────────────────────── */}
      <div className="flex flex-col items-start gap-2 mb-5 sm:flex-row sm:items-center sm:gap-3">
        <button
          onClick={onBack}
          className="shrink-0 flex items-center gap-1 text-xs font-semibold text-[var(--muted)] hover:text-[var(--ink)] transition-colors duration-150"
          aria-label={locale === "en" ? "Back to disciplines" : "Nazad na pregled disciplina"}
        >
          <ChevronLeft size={14} aria-hidden="true" />
          {locale === "en" ? "Back" : "Nazad"}
        </button>

        <div className="min-w-0 flex items-center gap-2 flex-wrap">
          <span
            className="font-[family-name:var(--font-jetbrains-mono)] text-[0.68rem] font-bold px-2 py-0.5 rounded shrink-0"
            style={{ background: "var(--brand-primary)", color: "#fff", letterSpacing: "0.06em" }}
          >
            {isEscSoloCode(group?.code ?? selection.disciplineCode) ? "ESC" : group?.code ?? selection.disciplineCode}
          </span>
          <h3
            className="font-[family-name:var(--font-barlow-condensed)] font-bold text-[var(--ink)] uppercase"
            style={{ fontSize: "1.5rem", letterSpacing: "-0.02em", lineHeight: 1.2 }}
          >
            {disciplineName(group?.code ?? selection.disciplineCode, locale)}
          </h3>
          {group && <MatchLabel group={group} className="text-base sm:text-lg font-semibold" />}
          {group?.date && (
            <span className="font-[family-name:var(--font-jetbrains-mono)] text-base font-medium text-[var(--muted)]">{ddmm(group.date)}</span>
          )}
          {showCategory && (
            <span className="text-lg sm:text-xl font-[family-name:var(--font-barlow-condensed)] font-semibold uppercase tracking-wide text-[var(--brand-primary)]">
              {categoryLabel(selection.category, locale)}
            </span>
          )}
        </div>
      </div>

      {/* ── Stage toggle + pretraga (desktop: pretraga desno od selektora) ── */}
      <div className="sm:flex sm:items-start sm:gap-3">
      {!isSolo && (stageOptions.length > 1 || (effectiveStage === "elim" && elimRounds.length > 1)) && (
        <div className={`mb-4 flex w-full flex-col items-start sm:inline-flex sm:w-auto ${elimRounds.length > 1 ? "min-h-[5rem]" : ""}`}>
          {stageOptions.length > 1 && (
            <div className={`${stageOptions.length === 4 ? "grid-cols-4" : stageOptions.length === 3 ? "grid-cols-3" : "grid-cols-2"} grid w-full items-center gap-0.5 border border-[var(--border)] bg-[var(--surface)] p-1 sm:flex sm:w-auto ${effectiveStage === "elim" && elimRounds.length > 1 ? "rounded-t-lg rounded-br-lg rounded-bl-none" : "rounded-lg"}`}>
              {stageOptions.map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => onStageChange(opt.key, opt.key === "elim" ? currentElimRound : undefined)}
                  aria-label={opt.label}
                  className={`relative flex min-w-0 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-semibold uppercase tracking-wide transition-colors duration-150 sm:px-4 ${
                    effectiveStage === opt.key
                      ? "text-[var(--ink)]"
                      : "text-[var(--muted)] hover:text-[var(--ink)]"
                  }`}
                >
                  {effectiveStage === opt.key && (
                    <motion.span
                      layoutId="active-stage-selector"
                      aria-hidden="true"
                      className="absolute inset-0 rounded-md bg-[var(--bg)] shadow-sm"
                      transition={selectorTransition}
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-1.5">
                    {opt.badge}
                    <span className="sm:hidden">{opt.key === "qual" && stageOptions.length === 2 ? opt.label : opt.shortLabel}</span>
                    <span className="hidden sm:inline">{opt.label}</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          <AnimatePresence initial={false}>
            {effectiveStage === "elim" && elimRounds.length > 1 && (
              <motion.div
                initial={reducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? undefined : {
                  opacity: 0,
                  y: -8,
                  transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                }}
                transition={selectorTransition}
                className={`${stageOptions.length > 1 ? "-mt-px rounded-br-lg rounded-bl-lg border-t-0" : "rounded-lg"} flex w-fit items-center gap-0.5 border border-[var(--border)] bg-[var(--surface)] p-1`}
              >
                {elimRounds.map((rnd) => (
                  <button
                    key={rnd}
                    onClick={() => onStageChange("elim", rnd)}
                    className={`relative px-3 py-1.5 rounded-md text-xs font-semibold uppercase tracking-wide transition-colors duration-150 ${
                      currentElimRound === rnd
                        ? "text-[var(--ink)]"
                        : "text-[var(--muted)] hover:text-[var(--ink)]"
                    }`}
                  >
                    {currentElimRound === rnd && (
                      <motion.span
                        layoutId="active-elim-round-selector"
                        aria-hidden="true"
                        className="absolute inset-0 rounded-md bg-[var(--bg)] shadow-sm"
                        transition={selectorTransition}
                      />
                    )}
                    <span className="relative z-10">Relay {rnd}</span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {searchable && searchTotal > 0 && <ResultSearch value={query} onChange={setQuery} en={en} count={searchCount} total={searchTotal} className="mb-4 sm:ml-auto" />}
      </div>

      {/* ── Table ────────────────────────────────────────────────── */}
      {isSolo ? (
        <EscSoloResults results={catGroup?.results ?? []} disciplineCode={group?.code ?? selection.disciplineCode} locale={locale} />
      ) : (
      <AnimatePresence mode="wait" initial={false}>
        {effectiveStage === "elim" ? (
          <motion.div
            key={`elim-${currentElimRound}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.22 } }}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
          >
            {searching && shownElimRows.length === 0 ? <NoSearchMatch query={query} en={en} /> : <CompetitionQualTable results={shownElimRows} competitionLevel={competitionLevel} />}
          </motion.div>
        ) : effectiveStage === "qual" ? (
          <motion.div
            key="qual"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.22 } }}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
          >
            {searching && shownQualRows.length === 0 ? <NoSearchMatch query={query} en={en} /> : <CompetitionQualTable results={shownQualRows} competitionLevel={competitionLevel} showMedals={showQualMedals} />}
          </motion.div>
        ) : effectiveStage === "team" ? (
          <motion.div
            key="team"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.22 } }}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
          >
            {searching && shownTeamRows.length === 0 ? <NoSearchMatch query={query} en={en} /> : <TeamResultsTable teams={shownTeamRows} />}
          </motion.div>
        ) : (
          <motion.div
            key="final"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: { duration: 0.22 } }}
            exit={{ opacity: 0, transition: { duration: 0.16 } }}
          >
            <CompetitionFinalTable results={finalRows} competitionLevel={competitionLevel} showMedals={showFinalMedals} />
          </motion.div>
        )}
      </AnimatePresence>
      )}
    </div>
  );
}

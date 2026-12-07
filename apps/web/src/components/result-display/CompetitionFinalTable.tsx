"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useLocale } from "next-intl";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Link } from "@/i18n/navigation";
import type { FinalDetail } from "@shootermarkt/db/schema";
import { NOC_LIST } from "@/components/ui/NocDropdown";
import { displayNoc } from "@shootermarkt/db/noc-list";
import { useRowFlash } from "./useRowFlash";
import { ShooterAvatar } from "./ShooterAvatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { SheetInsights } from "./SheetInsights";
import { FinalRaceChart } from "./FinalRaceChart";
import { finalStandings, gapsToLeader } from "@/lib/final-race";
import { ResultShots } from "./ResultShots";
import { HitCircles, useFinalHits } from "./HitCircles";
import { isHitFinal } from "@/lib/shot-series";
import { SheetCells, SheetFrame, SheetPanelSlot, SheetPerson, SheetPersonDesktop, SheetSection, SheetStats } from "./ResultSheet";
import { useIsDesktop } from "@/hooks/use-is-desktop";
import { MedalIcon, MEDAL_COLOR } from "./MedalIcon";
import { OlympicQuotaBadge, OlympicQuotaNote } from "./OlympicQuotaBadge";
import { RemarkBadge, RemarkLegend, assignRemarkCodes, remarkLabel, remarkText, type RemarkLegendItem } from "./RemarkBadge";
import type { StageRemarks } from "@shootermarkt/db/pdf-import-types";

export type FinalResultRow = {
  id: number;
  shooterId: number;
  firstName: string;
  lastName: string;
  birthYear: number | null;
  avatarUrl: string | null;
  clubDisplay: string;
  nationality: string | null;
  finalTotal: string | null;
  finalRank: number | null;
  finalDetail: FinalDetail | null;
  disciplineCode?: string;
  remark: string | null | undefined;
  remarkDetails?: StageRemarks | null;
  /** Finalom osvojena olimpijska kvota (LA 2028). */
  olympicQuota?: boolean;
  /** Rezultat iz SIUS-a — može imati pojedinačne pogotke (meta). */
  hasShots?: boolean;
};

interface Props {
  results: FinalResultRow[];
  /** world/olympic/continental (ISSF-level) fields — no clubs, only national teams. */
  competitionLevel?: string;
  /** false dok finale traje — prva tri mesta bez zlatnog/srebrnog/bronzanog kruga. */
  showMedals?: boolean;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      className="shrink-0 text-[var(--subtle)]"
      style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 180ms ease" }}
    >
      <path d="M2.5 5l4.5 4 4.5-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// cumulative: vrednost kolone je već zbir do te serije (SIUS/ISSF finale), ne rezultat same serije.
type Column = { header: string; getValue: (r: FinalResultRow) => number | null; fmt: (v: number) => string; cumulative?: boolean; /** Faza finala; kolone iste faze dobijaju jedan naslov u zaglavlju (desktop). */ group?: "stage1" | "stage2" };

const STAGE_LABELS: Record<string, Record<"stage1" | "stage2", string>> = {
  sr: { stage1: "Faza 1", stage2: "Faza 2 – eliminacija" },
  en: { stage1: "Stage 1", stage2: "Stage 2 – Elimination" },
};

/** Kolone iste faze spajaju se u jedan naslov preko svih svojih kolona (npr. RFPM: Faza 1 = S1–S3, Faza 2 = ostale). */
function groupColumnsByStage(columns: Column[], locale: string): Array<{ label: string; span: number }> {
  const labels = STAGE_LABELS[locale] ?? STAGE_LABELS.en;
  const groups: Array<{ label: string; span: number }> = [];
  for (const col of columns) {
    const label = labels[col.group!];
    const last = groups[groups.length - 1];
    if (last?.label === label) last.span += 1;
    else groups.push({ label, span: 1 });
  }
  return groups;
}

/**
 * Po koloni: glavna vrednost = rezultat serije (ili hica), pomoćna = kumulativni zbir do tada.
 * Za kumulativne kolone rezultat serije je razlika prema prethodnoj koloni.
 */
function seriesCells(columns: Column[], r: FinalResultRow) {
  let running = 0;
  let sawNull = false;
  let previous: number | null = 0;
  return columns.map((col) => {
    const val = col.getValue(r);
    if (col.cumulative) {
      const sub = val != null && previous != null ? Math.round((val - previous) * 10) / 10 : null;
      previous = val;
      return { header: col.header, main: sub != null ? col.fmt(sub) : "", sub: val != null ? col.fmt(val) : "" };
    }
    if (val == null) sawNull = true;
    else running += val;
    return { header: col.header, main: val != null ? col.fmt(val) : "", sub: sawNull ? "" : col.fmt(running) };
  });
}

/** Kartice serija finala jednog strelca (oznaka, vrednost, kumulativ) — isti obračun kao tabela finala; za stranicu strelca. */
export function finalCellsFor(finalDetail: FinalDetail, disciplineCode: string) {
  const row = { finalDetail, disciplineCode } as FinalResultRow;
  return seriesCells(buildColumns([row]), row).filter((cell) => cell.main);
}

const decimalFmt = (v: number) => v.toFixed(1);
const intFmt = (v: number) => Math.round(v).toString();

// Nazivi serija finala se čuvaju na srpskom; na engleskom se prevode stavovi trostava.
const POSITION_LABELS_EN: Record<string, string> = { "Klečeći": "Kneeling", "Ležeći": "Prone", "Stojeći": "Standing" };
export const localizeSeriesLabel = (label: string, locale: string) =>
  locale === "en" ? label.replace(/^(Klečeći|Ležeći|Stojeći)/, (word) => POSITION_LABELS_EN[word] ?? word) : label;
/** Kratke oznake stava za uske kartice serija na telefonu ("Stojeći 1" → "Stoj. 1"). */
const SHORT_POSITION: Record<string, Record<string, string>> = {
  sr: { "Klečeći": "Kleč.", "Ležeći": "Lež.", "Stojeći": "Stoj." },
  en: { "Klečeći": "Kneel.", "Ležeći": "Prone", "Stojeći": "Stand." },
};
export const shortSeriesLabel = (label: string, locale: string) =>
  label.replace(/^(Klečeći|Ležeći|Stojeći)/, (word) => SHORT_POSITION[locale === "en" ? "en" : "sr"][word] ?? word);

/** Susedne kolone "Stojeći 1", "Stojeći 2" → jedan naslov "Stojeći" preko obe (desktop zaglavlje). */
function groupColumnHeaders(headers: string[]): Array<{ label: string; span: number }> {
  const groups: Array<{ label: string; span: number }> = [];
  for (const header of headers) {
    const base = header.match(/^(.+) \d+$/)?.[1];
    const last = groups[groups.length - 1];
    if (base && last?.label === base) last.span += 1;
    else groups.push({ label: base ?? header, span: 1 });
  }
  return groups;
}

function buildColumns(rows: FinalResultRow[]): Column[] {
  const withDetail = rows.find((r) => r.finalDetail);
  const format = withDetail?.finalDetail?.format;
  if (!format) return [];

  if (format === "ar_ap_10m") {
    const maxPhase2 = Math.max(0, ...rows.map((r) => (r.finalDetail?.format === "ar_ap_10m" ? r.finalDetail.phase2.shots.length : 0)));
    const cols: Column[] = [0, 1].map((si) => ({
      header: `S${si + 1}`,
      fmt: decimalFmt,
      // Serija koja još nije gađana (finale u toku) → "—", ne 0.0.
      getValue: (r) => (r.finalDetail?.format === "ar_ap_10m" && r.finalDetail.phase1.series[si]?.length ? r.finalDetail.phase1.series[si].reduce((a, b) => a + b, 0) : null),
    }));
    for (let i = 0; i < maxPhase2; i++) {
      cols.push({
        header: `F${i + 1}`,
        fmt: decimalFmt,
        getValue: (r) => (r.finalDetail?.format === "ar_ap_10m" ? r.finalDetail.phase2.shots[i] ?? null : null),
      });
    }
    return cols;
  }

  if (format === "3x20_mk" || format === "3x40_mk") {
    const maxPhase2 = Math.max(0, ...rows.map((r) => (r.finalDetail && "phase2" in r.finalDetail ? r.finalDetail.phase2.shots.length : 0)));
    const cols: Column[] = (["kneeling", "prone", "standing"] as const).map((pos, i) => ({
      header: ["Klečeći", "Ležeći", "Stojeći"][i],
      fmt: withDetail?.finalDetail?.format === "3x40_mk" ? decimalFmt : intFmt,
      // Stav koji još nije gađan (finale u toku) ima zbir 0 → "—".
      getValue: (r) => (r.finalDetail && (r.finalDetail.format === "3x20_mk" || r.finalDetail.format === "3x40_mk") ? r.finalDetail.phase1[pos].total || null : null),
    }));
    for (let i = 0; i < maxPhase2; i++) {
      cols.push({
        header: `F${i + 1}`,
        fmt: withDetail?.finalDetail?.format === "3x40_mk" ? decimalFmt : intFmt,
        getValue: (r) => (r.finalDetail && (r.finalDetail.format === "3x20_mk" || r.finalDetail.format === "3x40_mk") ? r.finalDetail.phase2.shots[i] ?? null : null),
      });
    }
    return cols;
  }

  // bulletin: pick whichever array is populated (shots > series > cumulative)
  const kind: "shots" | "series" | "cumulative" | null = rows.some((r) => r.finalDetail?.format === "bulletin" && r.finalDetail.shots?.length)
    ? "shots"
    : rows.some((r) => r.finalDetail?.format === "bulletin" && r.finalDetail.series?.length)
      ? "series"
      : rows.some((r) => r.finalDetail?.format === "bulletin" && r.finalDetail.cumulative?.length)
        ? "cumulative"
        : null;
  if (!kind) return [];

  // 25m finala (brza paljba, sport pištolj): broje se pogoci (serije od 5 hitaca), iako je izvor označio decimalni zapis.
  const isRapidFire = rows.some((r) => r.disciplineCode === "RFPM");
  const isHitCount = rows.some((r) => isHitFinal(r.disciplineCode)) || (withDetail?.finalDetail?.format === "bulletin" && withDetail.finalDetail.scoring === "hit_count");
  const fmt = isHitCount ? intFmt : decimalFmt;
  const maxLen = Math.max(0, ...rows.map((r) => (r.finalDetail?.format === "bulletin" ? r.finalDetail[kind]?.length ?? 0 : 0)));
  const labelPrefix = kind === "shots" ? "H" : kind === "series" || isHitCount ? "S" : "F";
  const cols: Column[] = [];
  for (let i = 0; i < maxLen; i++) {
    cols.push({
      header: (withDetail?.finalDetail?.format === "bulletin" ? withDetail.finalDetail.seriesLabels?.[i] : undefined) ?? `${labelPrefix}${i + 1}`,
      fmt,
      getValue: (r) => (r.finalDetail?.format === "bulletin" ? r.finalDetail[kind]?.[i] ?? null : null),
      cumulative: kind === "cumulative",
      // RFPM (ISSF 6.17.4): Faza 1 su prve tri serije (parovi), eliminacija počinje posle treće.
      group: isRapidFire ? (i < 3 ? "stage1" : "stage2") : undefined,
    });
  }
  return cols;
}

// Fixed pixel widths — see CompetitionQualTable for why CSS Grid (not a real
// <table>) is required.
const RANK_W = "44px";
/** Panel otvoren: uža kolona ranka (nema avatara između ranka i imena). */
const PANEL_RANK_W = "36px";
const AVATAR_W = "40px";
// Ime dobija sav slobodan prostor; klub/NOC je uzak, da ne pravi prazan razmak do serija.
const NAME_W = "minmax(160px, 1fr)";
const NOC_W = "72px";
const CLUB_W = "minmax(96px, 180px)";
const TOTAL_W = "68px";
const REMARK_W = "32px";

const NOC_ONLY_LEVELS = new Set(["world", "olympic", "continental"]);

const headerCellCls = "px-3 py-3 text-[0.7rem] font-semibold uppercase tracking-wider text-[var(--muted)] flex items-center bg-[var(--surface)] border-b border-[var(--border)]";
const narrowHeaderCellCls = "px-1 py-3 text-[0.7rem] font-semibold uppercase tracking-wider text-[var(--muted)] flex items-center bg-[var(--surface)] border-b border-[var(--border)]";

export function CompetitionFinalTable({ results, competitionLevel, showMedals = true }: Props) {
  const locale = useLocale();
  const en = locale === "en";
  const clubHeaderLabel = NOC_ONLY_LEVELS.has(competitionLevel ?? "") ? "NOC" : en ? "Club / NOC" : "Klub / NOC";
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const reducedMotion = useReducedMotion();
  const [sheetId, setSheetId] = useState<number | null>(null);
  const desktop = useIsDesktop();
  // Širina kartice tabele — kad je panel otvoren, kolone serija se računaju tako da stanu bez horizontalnog skrola.
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardW, setCardW] = useState(0);
  const panelWanted = desktop && sheetId != null;
  useEffect(() => {
    if (!panelWanted) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSheetId(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panelWanted]);
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !panelWanted) return;
    const ro = new ResizeObserver(([entry]) => setCardW(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [panelWanted]);

  const sorted = [...results]
    .filter((r) => r.finalRank != null || r.finalTotal != null)
    .sort((a, b) => {
      if (a.finalRank == null && b.finalRank == null) return 0;
      if (a.finalRank == null) return 1;
      if (b.finalRank == null) return -1;
      return a.finalRank - b.finalRank;
    });
  const flashing = useRowFlash(sorted.map((r) => [r.id, `${r.finalTotal}|${r.finalRank}|${r.remark}|${JSON.stringify(r.finalDetail)}`] as const));

  // 25m finale na pogotke bez sačuvanog redosleda pogodaka (SIUS) učitava ga iz API-ja hitaca.
  const loadedHits = useFinalHits(sorted
    .filter((r) => isHitFinal(r.disciplineCode) && r.hasShots && r.finalDetail?.format === "bulletin" && !r.finalDetail.shotsByStage?.length)
    .map((r) => ({ id: r.id, version: JSON.stringify(r.finalDetail) })));

  const remarkCodes = assignRemarkCodes(sorted.map((r) => remarkText(r.remark, r.remarkDetails)));
  const remarkLegend: RemarkLegendItem[] = sorted
    .map((r, idx) => (remarkCodes[idx] ? { code: remarkCodes[idx]!, remark: remarkText(r.remark, r.remarkDetails)!, label: `${r.lastName} ${r.firstName}` } : null))
    .filter((item): item is RemarkLegendItem => item != null);

  if (sorted.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-16 text-center">
        <p className="text-sm text-[var(--muted)]">{en ? "No final results." : "Nema finalnih rezultata."}</p>
      </div>
    );
  }

  const isHitCountFinal = sorted.some((result) => isHitFinal(result.disciplineCode) || (result.finalDetail?.format === "bulletin" && result.finalDetail.scoring === "hit_count"));
  /** Pogoci se prikazuju kao ceo broj ("28", ne "28.0"). */
  const totalText = (total: string | null) => (total != null && isHitCountFinal ? String(Math.round(parseFloat(total))) : total);
  const columns = buildColumns(sorted);
  const hasDetail = columns.length > 0;
  const panelOpen = desktop && sheetId != null && sorted.some((r) => r.id === sheetId);
  /** Ćelije serija; `hits` samo kad se redosled pogodaka slaže sa objavljenim rezultatom serije. */
  const cellsFor = (r: FinalResultRow) => {
    const bySeries = isHitFinal(r.disciplineCode) && r.finalDetail?.format === "bulletin"
      ? r.finalDetail.shotsByStage?.length ? r.finalDetail.shotsByStage : loadedHits.get(r.id)
      : undefined;
    return seriesCells(columns, r).map((cell, i) => {
      const hits = bySeries?.[i];
      return { ...cell, hits: hits?.length && cell.main === String(hits.reduce((sum, hit) => sum + hit, 0)) ? hits : null };
    });
  };
  const hasCircles = sorted.some((r) => cellsFor(r).some((cell) => cell.hits));
  // Stanje finala: razlika do strelca iznad (uvek), a dok traje ko bi sad ispao i ko je već ispao.
  const live = !showMedals;
  const standings = finalStandings(
    sorted[0].disciplineCode ?? "",
    sorted.map((r) => {
      const subs = hasDetail ? seriesCells(columns, r).map((c) => c.sub) : [];
      const shot = subs.indexOf("");
      return (shot < 0 ? subs : subs.slice(0, shot)).map(parseFloat);
    }),
    live,
  );
  const rowState = (idx: number) => standings[idx].danger ? "danger" : standings[idx].eliminated ? "out" : live ? "live" : undefined;
  const inlineColumns = columns;

  // Panel otvoren: fiksni delovi (rank, ime ≥100, zbir, remark) pa ostatak ravnomerno na serije — do 38px, uz sitniji font.
  const fitW = panelOpen && cardW > 0 && inlineColumns.length ? Math.floor((cardW - 36 - 100 - 68 - 32) / inlineColumns.length) : 46;
  const seriesW = panelOpen ? Math.max(38, Math.min(46, fitW)) : 52;
  const compactSeries = panelOpen && seriesW < 46;
  const SERIES_COL_W = `${seriesW}px`;
  const isNocOnly = NOC_ONLY_LEVELS.has(competitionLevel ?? "");
  const clubColW = isNocOnly ? NOC_W : CLUB_W;
  // RFPM: kolone su podeljene u fazu 1 i fazu 2; naslov faze je centriran preko svojih kolona.
  const stagedColumns = inlineColumns.some((col) => col.group);
  // Faze: serije unutar faze su zbijenije, a između faze 1 i faze 2 je veći razmak (dodatna širina prve kolone faze 2;
  // vrednosti su poravnate udesno, pa se višak vidi kao razmak levo od nje).
  const STAGE_GAP = 20;
  // Krugovi (5 × 5px) traže nešto širu kolonu faze (RFPM).
  const stageW = Math.max(34, seriesW - 12) + (hasCircles ? 4 : 0);
  const colWidth = (col: Column, i: number) =>
    stagedColumns ? `${stageW + (col.group === "stage2" && inlineColumns[i - 1]?.group === "stage1" ? STAGE_GAP : 0)}px` : SERIES_COL_W;
  // Pomak sredine vrednosti (udesno poravnate) od sredine naslova faze: pola kolone − unutrašnji razmak − pola cifre (+ pola razmaka za fazu 2).
  const valueCenterShift = (groupIndex: number) =>
    Math.max(0, Math.round((stagedColumns ? stageW : seriesW) / 2 + (groupIndex > 0 ? STAGE_GAP / 2 : 0) - (compactSeries ? 2 : 6) - 5));
  const headerGroups = stagedColumns
    ? groupColumnsByStage(inlineColumns, locale)
    : groupColumnHeaders(inlineColumns.map((col) => localizeSeriesLabel(col.header, locale)));
  // Panel otvoren: tabela je uža, pa avatar i klub/NOC (panel ih već prikazuje) nestaju, a Σ i remark ostaju zalepljeni desno.
  const gridTemplateColumns = (panelOpen ? [PANEL_RANK_W, "minmax(100px, 1fr)", ...inlineColumns.map(colWidth), TOTAL_W, REMARK_W] : [RANK_W, AVATAR_W, NAME_W, clubColW, ...inlineColumns.map(colWidth), TOTAL_W, REMARK_W])
    .filter(Boolean)
    .join(" ");
  // Kolona remarka (28px) drži i dug remark ("WR WRJ") u dva reda; kolona imena ostaje 110px+.
  const mobileGridTemplateColumns = hasDetail
    ? "36px 36px minmax(110px, 1fr) fit-content(80px) 56px 28px 16px"
    : "36px 36px minmax(110px, 1fr) fit-content(80px) 56px 28px";

  const allExpanded = hasDetail && sorted.every((r) => expanded.has(r.id));
  const toggleAll = () => {
    setExpanded(allExpanded ? new Set() : new Set(sorted.map((r) => r.id)));
  };
  const toggleRow = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const sheet = (() => {
    const si = sheetId == null ? -1 : sorted.findIndex((r) => r.id === sheetId);
    const sr = si >= 0 ? sorted[si] : null;
    const mark = sr ? remarkLabel(sr.remark, sr.remarkDetails, remarkCodes[si]) : null;
    const body = sr && (
      <SheetFrame profileHref={`/strelci/${sr.shooterId}`} en={en} headerSpace={44} header={<SheetPersonDesktop profileHref={`/strelci/${sr.shooterId}`} firstName={sr.firstName} lastName={sr.lastName} avatarUrl={sr.avatarUrl} birthYear={sr.birthYear} nationality={sr.nationality} clubDisplay={sr.clubDisplay} en={en} />}
                onPrev={si > 0 ? () => setSheetId(sorted[si - 1].id) : undefined}
                onNext={si < sorted.length - 1 ? () => setSheetId(sorted[si + 1].id) : undefined}>
                <div className="sm:hidden"><SheetPerson firstName={sr.firstName} lastName={sr.lastName} avatarUrl={sr.avatarUrl} birthYear={sr.birthYear} nationality={sr.nationality} clubDisplay={sr.clubDisplay} en={en} /></div>
                <SheetStats items={[
                  { label: en ? "Rank" : "Mesto", value: sr.finalRank ?? "—" },
                  { label: isHitCountFinal ? (en ? "Hits" : "Hitovi") : (en ? "Total" : "Ukupno"), value: totalText(sr.finalTotal) ?? "—" },
                  ...(mark ? [{ label: en ? "Remark" : "Napomena", value: <RemarkBadge size="lg" remark={mark} code={remarkCodes[si]} details={sr.remarkDetails} label={`${sr.firstName} ${sr.lastName}`} className="" /> }] : []),
                ]} />
                {sr.olympicQuota && <OlympicQuotaNote name={`${sr.firstName} ${sr.lastName}`} noc={sr.nationality ? displayNoc(sr.nationality) : null} disciplineCode={sr.disciplineCode} />}
                {hasDetail && (
                  <SheetSection>
                    <SheetCells cells={seriesCells(columns, sr).filter((c) => c.main).map((c) => ({ label: localizeSeriesLabel(c.header, locale), main: c.main, sub: c.sub || undefined, best: false }))} />
                  </SheetSection>
                )}
                {sr.hasShots && sr.disciplineCode && (
                  <SheetSection><ResultShots resultId={sr.id} disciplineCode={sr.disciplineCode} locale={en ? "en" : "sr"} stage="final" /></SheetSection>
                )}
                {sr.disciplineCode && <SheetInsights shooterId={sr.shooterId} code={sr.disciplineCode} resultId={sr.id} en={en} />}
              </SheetFrame>
    );
    return { sr, body };
  })();

  // Tok finala za sve strelce: zaostatak za vođstvom posle svakog koraka (kumulativi su poravnati po koloni).
  const raceRows = hasDetail ? sorted.filter((r) => r.finalDetail) : [];
  const raceGaps = gapsToLeader(raceRows.map((r) => ({ id: r.id, cumulative: seriesCells(columns, r).map((c) => (c.sub ? parseFloat(c.sub) : null)) })));
  const raceSteps = columns.slice(0, raceGaps[0]?.gaps.length ?? 0).map((c) => shortSeriesLabel(localizeSeriesLabel(c.header, locale), locale));
  const raceTitles = columns.slice(0, raceSteps.length).map((c) => {
    const t = localizeSeriesLabel(c.header, locale);
    return /^\d+[–-]\d+$/.test(t) ? `${en ? "Shots" : "Hici"} ${t}` : t;
  });
  // Osa na telefonu: stav → početno slovo ("Stojeći 1" → "S1"), raspon hitaca → poslednji hitac ("11–12" → "12");
  // posle stavova pojedinačni hici "S1".. su samo brojevi, da se ne mešaju sa "S1" stojećeg. Pun naziv je u kartici ispod grafika.
  const positional = raceTitles.some((t) => /^\p{L}{3,}(?: \d+)?$/u.test(t));
  const raceCompact = raceTitles.map((t) => {
    const pos = t.match(/^(\p{L})\p{L}{2,}(?: (\d+))?$/u);
    if (pos) return pos[1].toUpperCase() + (pos[2] ?? "");
    const range = t.match(/\d+[–-](\d+)$/);
    if (range) return range[1];
    const single = t.match(/^S(\d+)$/);
    return single && positional ? single[1] : t;
  });
  const raceLines = raceRows.map((r, i) => {
    const noc = r.nationality ? displayNoc(r.nationality) : null;
    return {
      id: r.id, rank: r.finalRank, label: r.lastName, gaps: raceGaps[i].gaps,
      noc, alpha2: noc ? NOC_LIST.find((x) => x.noc === noc)?.alpha2 ?? null : null,
      cells: seriesCells(columns, r).map((c) => ({ main: c.main, sub: c.sub })),
    };
  });

  return (
    <div className="flex items-start">
    <div className="min-w-0 flex-1">
    <div ref={cardRef} className={`min-w-0 flex-1 rounded-xl border border-[var(--border)] ${panelOpen ? "overflow-x-auto" : "overflow-hidden"}`}>
      {hasDetail && (
        // Traka iznad tabele: legenda krugova levo (i na desktopu), "prikaži sve serije" desno (samo telefon).
        <div className={`flex items-center justify-between gap-3 px-3 py-2 border-b border-[var(--border)] bg-[var(--surface)] ${hasCircles ? "" : "sm:hidden"}`}>
          {hasCircles ? (
            <p className="flex items-center gap-3 text-xs text-[var(--subtle)]">
              {([[1, en ? "hit" : "pogodak"], [0, en ? "miss" : "promašaj"]] as const).map(([hit, label]) => (
                <span key={hit} className="inline-flex items-center gap-1"><span aria-hidden="true"><HitCircles hits={[hit]} en={en} /></span>{label}</span>
              ))}
            </p>
          ) : <span />}
          <button
            type="button"
            onClick={toggleAll}
            className="sm:hidden flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-wide text-[var(--muted)] hover:text-[var(--ink)] transition-colors"
          >
            {allExpanded ? (en ? "Hide series" : "Sakrij serije") : (en ? "Show all series" : "Prikaži sve serije")}
            <ChevronIcon open={allExpanded} />
          </button>
        </div>
      )}
      <div>
        <div
          role="table"
          className={`text-sm grid [grid-template-columns:var(--mobile-grid)] sm:[grid-template-columns:var(--desktop-grid)] ${panelOpen ? "w-max min-w-full" : ""}`}
          style={{ "--mobile-grid": mobileGridTemplateColumns, "--desktop-grid": gridTemplateColumns } as CSSProperties}
        >
          <div role="row" style={{ display: "contents" }}>
            <div role="columnheader" className={`${headerCellCls} justify-center`}>#</div>
            <div role="columnheader" className={`${headerCellCls} ${panelOpen ? "hidden" : ""}`} aria-hidden="true" />
            <div role="columnheader" className={headerCellCls}>{en ? "Shooter" : "Strelac"}</div>
            <div role="columnheader" className={`${headerCellCls} ${panelOpen ? "hidden" : "!pl-5"}`}><span className="sm:hidden">NOC</span><span className="max-sm:hidden">{clubHeaderLabel}</span></div>
            {hasDetail && headerGroups.map((group, i) => (
              <div
                key={i}
                role="columnheader"
                className={`hidden sm:flex ${headerCellCls} ${group.span > 1 ? (stagedColumns ? "justify-center" : "justify-center !pl-5 !pr-1.5") : "justify-end !pl-1.5 !pr-0.5"} whitespace-nowrap`}
                // Vrednosti u kolonama su poravnate udesno, pa se naslov faze pomera udesno da stoji na sredini vrednosti ispod.
                style={group.span > 1 ? { gridColumn: `span ${group.span}`, ...(stagedColumns ? { paddingLeft: valueCenterShift(i) * 2, paddingRight: 0 } : {}) } : undefined}
              >
                {group.label}
              </div>
            ))}
            <div role="columnheader" className={`${headerCellCls} justify-end whitespace-nowrap ${panelOpen ? "sticky right-8 z-[1]" : ""}`}>
              {isHitCountFinal ? (en ? "Hits" : "Hitovi") : "Σ"}
            </div>
            <div role="columnheader" className={`${narrowHeaderCellCls} ${panelOpen ? "sticky right-0 z-[1]" : ""}`} aria-hidden="true" />
            {hasDetail && <div role="columnheader" className={`${narrowHeaderCellCls} sm:hidden`} aria-hidden="true" />}
          </div>

          {sorted.map((r, idx) => {
            const isExpanded = expanded.has(r.id);
            const isLastRow = idx === sorted.length - 1;
            const state = rowState(idx);
            const gap = standings[idx].gap;
            // Red iznad okvira "pred ispadanjem" bez svoje donje linije, da se ne dupla sa crtkanom.
            const showBottomBorder = isExpanded || (!isLastRow && rowState(idx + 1) !== "danger");
            // Pred ispadanjem: ceo red u crtkanom crvenom okviru (gornja i donja ivica na svakoj ćeliji, bočne na krajnjim). Ispali: posivljeni.
            const stateCls = "group-data-[state=out]:opacity-50 group-data-[state=danger]:border-y group-data-[state=danger]:border-dashed group-data-[state=danger]:border-[var(--danger)]";
            const cellCls = `px-3 py-2.5 text-sm flex items-center transition-colors ${stateCls} ${showBottomBorder ? "border-b border-[var(--border)]" : ""}`;
            const narrowCellCls = `px-1 py-2.5 text-sm flex items-center transition-colors ${stateCls} ${showBottomBorder ? "border-b border-[var(--border)]" : ""}`;
            return (
              <div key={r.id} role="rowgroup" style={{ display: "contents" }}>
                <div
                  role="row"
                  data-state={state}
                  data-sel={panelOpen && sheetId === r.id}
                  className={`group ${hasDetail || desktop ? "cursor-pointer" : ""} ${flashing.has(r.id) ? "result-row-flash" : ""}`}
                  style={{ display: "contents" }}
                  onClick={desktop ? () => setSheetId(sheetId === r.id ? null : r.id) : hasDetail ? () => toggleRow(r.id) : undefined}
                >
                  {/* Rank */}
                  <div className={`${cellCls} max-sm:!px-1 ${panelOpen ? "sm:!px-0.5" : "sm:!px-1.5"} justify-center group-data-[state=danger]:border-l font-[family-name:var(--font-jetbrains-mono)] tabular-nums group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    {r.finalRank != null ? (
                      showMedals && MEDAL_COLOR[r.finalRank] ? (
                        <MedalIcon rank={r.finalRank} />
                      ) : (
                        <span className="text-[var(--muted)]">{r.finalRank}</span>
                      )
                    ) : (
                      <span className="text-[var(--subtle)]">—</span>
                    )}
                  </div>

                  {/* Avatar */}
                  <div className={`${narrowCellCls} ${panelOpen ? "hidden" : ""} justify-center group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    <ShooterAvatar firstName={r.firstName} lastName={r.lastName} avatarUrl={r.avatarUrl} />
                  </div>

                  {/* Name — mobile: last name and first name each fixed to their own
                      line, so every row is exactly 2 lines regardless of name length.
                      Desktop has room to run it all inline. */}
                  <div className={`${cellCls} ${panelOpen ? "sm:!pl-1" : ""} min-w-0 group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    <Link
                      href={`/strelci/${r.shooterId}`}
                      data-no-progress
                      onClick={(e) => {
                        e.stopPropagation();
                        // Mobile: ime otvara bottom sheet; desktop ostaje običan link.
                        if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) { e.preventDefault(); setSheetId(desktop && sheetId === r.id ? null : r.id); }
                      }}
                      className={`flex min-w-0 flex-col ${panelOpen ? "" : "sm:flex-row sm:items-center sm:gap-1.5"} leading-tight py-0.5 group/name`}
                    >
                      {panelOpen ? (
                        // Panel otvoren: godište ispod imena, da kolona imena bude uža.
                        <>
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="max-w-full shrink-0 truncate font-medium text-[var(--ink)] group-hover/name:text-[var(--brand-primary)] transition-colors">{r.lastName}</span>
                            <span className="min-w-0 truncate text-sm text-[var(--muted)]">{r.firstName}</span>
                          </span>
                          {r.birthYear != null && <span className="text-[0.65rem] font-[family-name:var(--font-jetbrains-mono)] text-[var(--subtle)] tabular-nums">{r.birthYear}</span>}
                        </>
                      ) : (
                        <>
                          <span className="max-w-full shrink-0 truncate font-medium text-[var(--ink)] group-hover/name:text-[var(--brand-primary)] transition-colors">
                            {r.lastName}
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 truncate text-sm text-[var(--muted)]">
                            <span className="truncate">{r.firstName}</span>
                            {r.birthYear != null && (
                              <span className="shrink-0 text-[0.65rem] font-[family-name:var(--font-jetbrains-mono)] text-[var(--subtle)] tabular-nums">
                                {r.birthYear}
                              </span>
                            )}
                          </span>
                        </>
                      )}
                    </Link>
                    {r.olympicQuota && <OlympicQuotaBadge name={`${r.firstName} ${r.lastName}`} noc={r.nationality ? displayNoc(r.nationality) : null} disciplineCode={r.disciplineCode} />}
                  </div>

                  {/* Club / NOC */}
                  <div className={`${cellCls} ${panelOpen ? "hidden" : ""} max-sm:!px-1 min-w-0 group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    <div className="flex items-center gap-2 min-w-0">
                      {r.nationality && (() => {
                        const noc = displayNoc(r.nationality);
                        const alpha2 = NOC_LIST.find((n) => n.noc === noc)?.alpha2;
                        return (
                          <span className="shrink-0 flex items-center gap-1 font-[family-name:var(--font-jetbrains-mono)] text-[0.65rem] font-semibold px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--ink)]">
                            {alpha2 && (
                              <span
                                className={`fi fi-${alpha2.toLowerCase()}`}
                                style={{ width: "14px", height: "10px", borderRadius: "1px", display: "inline-block", flexShrink: 0 }}
                              />
                            )}
                            {noc}
                          </span>
                        );
                      })()}
                      {/* Naziv kluba samo na desktopu i van međunarodnih takmičenja; na mobilnom stoji u detaljima (bottom sheet). */}
                      {!isNocOnly && r.clubDisplay && (
                        <span className="text-[var(--muted)] text-xs truncate max-sm:hidden">
                          {r.clubDisplay}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Series values — desktop only; row fits every series in-line so no expand is needed.
                      Cumulative running total stacked below each series value, widening the row. */}
                  {hasDetail && cellsFor(r).map((cell, i) => (
                    <div
                      key={i}
                      className={`hidden sm:flex ${cellCls} ${compactSeries ? "!px-0.5" : "!px-1.5"} flex-col items-end justify-center gap-0.5 group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}
                    >
                      {cell.hits ? (
                        // Kao ISSF: zbir do te serije, ispod hici; rezultat serije se čita iz krugova.
                        <>
                          <span className={`font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--muted)] ${compactSeries ? "text-xs" : "text-sm"}`}>{cell.sub}</span>
                          <HitCircles hits={cell.hits} en={en} />
                        </>
                      ) : (
                        <>
                          <span className={`font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--muted)] ${compactSeries ? "text-xs" : "text-sm"}`}>{cell.main}</span>
                          <span className={`font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--subtle)] ${compactSeries ? "text-[0.65rem]" : "text-xs"}`}>{cell.sub}</span>
                        </>
                      )}
                    </div>
                  ))}

                  {/* Final total */}
                  <div className={`${cellCls} sm:!pr-1 ${panelOpen ? "sticky right-8 z-[1] bg-[var(--bg)] shadow-[-8px_0_8px_-8px_oklch(0_0_0/0.18)]" : ""} max-sm:!px-1 flex-col !items-end justify-center font-[family-name:var(--font-jetbrains-mono)] font-bold text-sm tabular-nums text-[var(--ink)] group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    {totalText(r.finalTotal) ?? (
                      <span className="font-normal text-[var(--subtle)]">—</span>
                    )}
                    {gap != null && (
                      <span title={en ? "behind the shooter above" : "iza strelca iznad"} className="text-[0.65rem] font-normal leading-none text-[var(--subtle)]">
                        {gap === 0 ? "0" : `−${isHitCountFinal ? intFmt(gap) : decimalFmt(gap)}`}
                      </span>
                    )}
                  </div>

                  {/* Remark — e.g. SO (shoot-off decided who's out of the final) */}
                  <div className={`${narrowCellCls} max-sm:!px-0.5 max-sm:[&_button]:text-[0.7rem] max-sm:[&_button]:leading-[1.1] max-sm:[&_button]:whitespace-normal max-sm:[&_button]:shrink max-sm:[&_button]:min-w-0 max-sm:[&_button]:max-w-full max-sm:[&_button]:text-center max-sm:[&_span]:text-[0.7rem] max-sm:[&_span]:leading-[1.1] max-sm:[&_span]:whitespace-normal max-sm:[&_span]:shrink max-sm:[&_span]:min-w-0 max-sm:[&_span]:max-w-full max-sm:[&_span]:text-center ${panelOpen ? "sticky right-0 z-[1] bg-[var(--bg)]" : ""} ${hasDetail ? "sm:group-data-[state=danger]:border-r" : "group-data-[state=danger]:border-r"} justify-center group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))]`}>
                    {remarkLabel(r.remark, r.remarkDetails, remarkCodes[idx]) && <RemarkBadge remark={remarkLabel(r.remark, r.remarkDetails, remarkCodes[idx])!} code={remarkCodes[idx]} details={r.remarkDetails} label={`${r.lastName} ${r.firstName}`} className="" />}
                  </div>

                  {/* Expand chevron — mobile only, rightmost column; desktop shows series inline instead */}
                  {hasDetail && (
                    <div className={`${narrowCellCls} max-sm:!px-0.5 group-data-[state=danger]:border-r justify-center group-hover:bg-[var(--surface-2)] group-data-[sel=true]:bg-[color-mix(in_oklch,var(--brand-primary)_8%,var(--bg))] sm:hidden`}>
                      <ChevronIcon open={isExpanded} />
                    </div>
                  )}
                </div>

                {/* Expanded series detail — mobile only; desktop shows series inline in the row */}
                <AnimatePresence initial={false}>
                  {hasDetail && isExpanded && (
                    <motion.div
                      key={`series-${r.id}`}
                      role="row"
                      initial={reducedMotion ? false : { height: 0, opacity: 0, y: -4 }}
                      animate={{ height: "auto", opacity: 1, y: 0 }}
                      exit={reducedMotion ? undefined : { height: 0, opacity: 0, transition: { duration: 0.18 } }}
                      transition={{ duration: reducedMotion ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}
                      style={{ gridColumn: "1 / -1" }}
                      className={`min-h-0 px-3 overflow-hidden sm:hidden ${isLastRow ? "" : "border-b border-[var(--border)]"}`}
                    >
                      {/* auto-fit: kad sve kartice staju u jedan red, razvlače se preko cele širine; kad se
                          prelamaju, nepun poslednji red zadržava istu širinu kartica kao redovi iznad.
                          3.25rem + gap-x-1: finale od 9 kartica (S1, S2 + 7 parova) staje u 2 reda (5 + 4) na 360–390px. */}
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-x-1 gap-y-2 py-2.5">
                        {cellsFor(r).filter((cell) => cell.main).map((cell, i) => (
                          <div key={i} className="flex min-w-0 flex-col gap-1">
                            <span title={localizeSeriesLabel(cell.header, locale)} className="max-w-full truncate whitespace-nowrap text-center text-[0.6rem] font-semibold uppercase text-[var(--subtle)]">{shortSeriesLabel(cell.header, locale)}</span>
                            <div className="flex min-w-0 flex-col items-center rounded-md bg-[var(--surface)] px-1 py-1.5 ring-1 ring-[var(--border)]">
                              <span className="font-[family-name:var(--font-jetbrains-mono)] text-sm font-semibold tabular-nums text-[var(--ink)]">{cell.hits ? cell.sub : cell.main}</span>
                              {cell.hits
                                ? <span className="flex h-4 items-center"><HitCircles hits={cell.hits} en={en} /></span>
                                : <span className="font-[family-name:var(--font-jetbrains-mono)] text-[0.7rem] tabular-nums text-[var(--subtle)]">{cell.sub || "\u00a0"}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                      {r.hasShots && r.disciplineCode && (
                        <ResultShots resultId={r.id} disciplineCode={r.disciplineCode} locale={locale} toggle="show" stage="final" />
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      </div>
      <RemarkLegend items={remarkLegend} />
      <BottomSheet open={sheet.sr != null && !desktop} onClose={() => setSheetId(null)} label={sheet.sr ? `${sheet.sr.firstName} ${sheet.sr.lastName}` : ""}>
        {sheet.body}
      </BottomSheet>
    </div>
    {raceSteps.length >= 3 && raceLines.length >= 2 && (
      <section className="mt-4 rounded-xl border border-[var(--border)] p-3 sm:p-4">
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
          {en ? "Final race" : "Tok finala"} <span className="font-normal normal-case tracking-normal text-[var(--subtle)]">· {en ? "gap to the leader" : "zaostatak za vođstvom"}</span>
        </h3>
        <FinalRaceChart steps={raceSteps} compactSteps={raceCompact} stepTitles={raceTitles} lines={raceLines} highlightId={sheet.sr?.id ?? null} onSelect={(id) => setSheetId((cur) => (cur === id ? null : id))} en={en} />
      </section>
    )}
    </div>
    <SheetPanelSlot open={panelOpen && sheet.sr != null} label={sheet.sr ? `${sheet.sr.firstName} ${sheet.sr.lastName}` : ""} onClose={() => setSheetId(null)} en={en}>{sheet.body}</SheetPanelSlot>
    </div>
  );
}

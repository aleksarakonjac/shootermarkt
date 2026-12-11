"use client";

import { Fragment, type ReactNode, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { SheetCells, SheetGroup, SheetPerson, SheetStats } from "./ResultSheet";
import { useParams } from "next/navigation";
import type { ElimDetail, QualDetail, FinalDetail } from "@shootermarkt/db/schema";
import { escSoloPlacement, qualHasDecimals, type AgeCategory, type RemarkDetails } from "@shootermarkt/db/pdf-import-types";
import { categoryLabel } from "@/lib/match-name";
import { DISCIPLINE_DISPLAY_ORDER, disciplineName } from "@shootermarkt/db/discipline-names";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useScopedHref } from "@/hooks/use-scoped-href";
import { ResultDetailPanel, SeriesChips, finalSeriesValues } from "./ResultDetailPanel";
import { RemarkBadge } from "./RemarkBadge";

const MEDAL_COLOR: Record<number, string> = {
  1: "oklch(0.75 0.14 85)",
  2: "oklch(0.75 0.01 85)",
  3: "oklch(0.60 0.10 55)",
};

function formatCompetitionDate(date: string, dateEnd: string | null) {
  const [year, month, day] = date.split("-");
  if (!dateEnd || dateEnd === date) return `${day}.${month}.${year}.`;
  const [endYear, endMonth, endDay] = dateEnd.split("-");
  if (year === endYear && month === endMonth) return `${day}.-${endDay}.${month}.${year}.`;
  if (year === endYear) return `${day}.${month}.-${endDay}.${endMonth}.${year}.`;
  return `${day}.${month}.${year}.-${endDay}.${endMonth}.${endYear}.`;
}

type MixedSlot = { series: number[]; inners?: number | null; total: number };

export type ResultRowData = {
  id: number;
  /** Jedinstven ključ reda: "r:<results.id>", "m:<mixed_team_results.id>" ili "t:<team_results.id>" (id-jevi se preklapaju). */
  rowKey: string;
  kind: "individual" | "mixed" | "team" | "esc";
  /** Rezultat iz SIUS importa — može imati pojedinačne pogotke (meta u detaljima). */
  hasShots?: boolean;
  /** Klupska ekipa: naziv i članovi; qualRank/qualTotal reda su ekipni. */
  teamName?: string | null;
  teamMembers?: { shooterId: number | null; name: string; series: number[]; total: number; inners: number | null }[];
  /** Mešoviti tim: partner ("Ž. Petrović"). */
  partnerName?: string | null;
  /** Mešoviti tim: puno ime partnera i strelca (desktop), kratko ime strelca (telefon), id partnera za link. */
  partnerFullName?: string | null;
  partnerId?: number | null;
  /** Mešoviti tim: podaci partnera za bottom sheet. */
  partnerProfile?: { firstName: string; lastName: string; avatarUrl: string | null; birthYear: number | null; nationality: string | null } | null;
  ownName?: string | null;
  ownFullName?: string | null;
  /** Mešoviti tim: serije ovog strelca i partnera. */
  mixedDetail?: { own: MixedSlot | null; partner: MixedSlot | null } | null;
  competitionId: number;
  qualTotal: string | null;
  qualRank: number | null;
  qualInners: number | null;
  /** Status napomena kvalifikacija (DSQ/DNS/DNF…). */
  qualRemark?: string | null;
  qualified: boolean | null;
  elimTotal: number | null;
  elimRank: number | null;
  elimRound: number | null;
  elimDetail: ElimDetail | null;
  finalTotal: string | null;
  finalRank: number | null;
  /** Oznake faza (shoot-off meča, kazne, rekordi). */
  remarkDetails?: RemarkDetails | null;
  competitionName: string;
  competitionDate: string;
  competitionDateEnd: string | null;
  competitionLocation: string | null;
  competitionCountry: string | null;
  competitionCountryCode2: string | null;
  disciplineCode: string;
  category?: string | null;
  /** Zaseban meč istog takmičenja (npr. memorijal drugog dana) */
  competitionEventId?: number | null;
  eventName?: string | null;
  qualDetail: QualDetail | null;
  finalDetail: FinalDetail | null;
};

const KIND_ORDER: Record<ResultRowData["kind"], number> = { individual: 0, mixed: 1, team: 2, esc: 3 };
const disciplineIndex = (code: string) => {
  const index = DISCIPLINE_DISPLAY_ORDER.indexOf(code);
  return index === -1 ? DISCIPLINE_DISPLAY_ORDER.length : index;
};

/** Unutar takmičenja: pojedinačno (po programu) → mešoviti tim → klupska ekipa → ESC. Stabilno za redosled takmičenja. */
export function sortHistoryRows(rows: ResultRowData[]): ResultRowData[] {
  return [...rows].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || disciplineIndex(a.disciplineCode) - disciplineIndex(b.disciplineCode));
}


/** R3P varijanta iz broja serija: 3x20 ima 2 serije po stavu (6 ukupno), 3x40 ima 4 (12). */
function r3pVariant(detail: QualDetail | null): "3x20" | "3x40" | undefined {
  if (!detail) return undefined;
  if ("kneeling" in detail) return detail.kneeling.series.length <= 2 ? "3x20" : "3x40";
  if ("series" in detail) return detail.series.length <= 6 ? "3x20" : "3x40";
  return undefined;
}

const rowName = (r: ResultRowData, locale: string) => disciplineName(r.disciplineCode, locale, { variant: r3pVariant(r.qualDetail) });

function MedalOrRank({ rank, locale }: { rank: number | null; locale: string }) {
  if (rank == null) return null;
  return MEDAL_COLOR[rank]
    ? <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-bold text-white" style={{ background: MEDAL_COLOR[rank] }} aria-label={`${locale === "en" ? "Place" : "Mesto"} ${rank}`}>{rank}</span>
    : <span className="text-[0.65rem] text-[var(--subtle)]">#{rank}</span>;
}

/** Kratak niz za red istorije: serije kvalifikacije, K1/K2 za Solo, sopstvene serije za mix. Stringovi su oznake. */
function rowSeries(r: ResultRowData): (number | string)[] {
  if (r.kind === "mixed") return r.mixedDetail?.own?.series ?? [];
  const d = r.qualDetail;
  if (!d) return [];
  if ("format" in d) return ["K1", d.part1.total ?? "—", ...(d.part2 ? ["K2", d.part2.total ?? "—"] : [])];
  if ("series" in d) return d.series;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return [...d.kneeling.series, ...d.prone.series, ...d.standing.series].map(sum);
}

/** ESC Solo: 1 hit, 2–4 hita, 5+ hitova (21 hit, 22 hita…). */
function hitsLabel(n: number, en: boolean): string {
  if (en) return n === 1 ? "hit" : "hits";
  const d = n % 10, dd = n % 100;
  if (d === 1 && dd !== 11) return "hit";
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return "hita";
  return "hitova";
}

/** Kratko ime na telefonu, puno na desktopu. */
function PersonName({ short, full }: { short: string; full?: string | null }) {
  if (!full || full === short) return <>{short}</>;
  return <><span className="sm:hidden">{short}</span><span className="max-sm:hidden">{full}</span></>;
}

/** Član miks tima: ime + zbir u zaglavlju, serije u karticama — isto kao prošireni red na stranici takmičenja. */
function MemberSeries({ label, series, total, inners, fmt }: { label: ReactNode; series: number[]; total: number | null; inners?: number | null; fmt: (v: number) => string }) {
  return (
    <div className="min-w-0">
      <p className="mb-1.5 flex items-center justify-between gap-3 font-[family-name:var(--font-barlow-condensed)] text-xs font-semibold uppercase tracking-wider text-[var(--muted)] sm:justify-start sm:text-sm">
        <span className="min-w-0 truncate">{label}</span>
        {total != null && <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-sm font-bold normal-case tabular-nums text-[var(--ink)]">{fmt(total)}{inners != null && ` ${inners}×`}</span>}
      </p>
      <SeriesChips groups={[{ label: "", values: series }]} fmt={fmt} />
    </div>
  );
}

function SeriesLine({ label, series, total, inners }: { label: ReactNode; series: number[]; total: number | null; inners?: number | null }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="w-24 shrink-0 truncate sm:w-48 font-[family-name:var(--font-barlow-condensed)] text-xs font-semibold uppercase tracking-wider text-[var(--muted)] sm:text-sm">{label}</span>
      <span className="flex flex-wrap gap-x-3 font-[family-name:var(--font-jetbrains-mono)] text-base tabular-nums text-[var(--muted)] sm:text-lg">{series.map((v, i) => <span key={i}>{v}</span>)}</span>
      {total != null && <span className="font-[family-name:var(--font-jetbrains-mono)] text-base font-bold tabular-nums text-[var(--ink)] sm:text-lg">{total}{inners != null && <span className="ml-0.5 text-xs font-normal text-[var(--muted)]">{inners}×</span>}</span>}
    </div>
  );
}

export function ResultsHistoryTable({ results, allLabel = "Sve", locale = "sr", toolbar, emptyContent }: { results: ResultRowData[]; allLabel?: string; locale?: string; toolbar?: ReactNode; emptyContent?: ReactNode }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [partnerSheet, setPartnerSheet] = useState<ResultRowData | null>(null);
  const [selectedDisc, setSelectedDisc] = useState<string | null>(null);
  const scopedHref = useScopedHref();
  const params = useParams();
  const activeLocale = typeof params?.locale === "string" ? params.locale : "sr";
  const reducedMotion = useReducedMotion();
  const selectorLayoutId = useId();
  const en = locale === "en";

  const availableDiscs = Array.from(new Set(results.map((r) => r.disciplineCode))).sort((a, b) => disciplineIndex(a) - disciplineIndex(b));
  const showFilter = availableDiscs.length > 1;
  const discLabel = (code: string) => rowName(results.find((r) => r.disciplineCode === code)!, locale);

  const sorted = [...results].reverse();
  const filtered = selectedDisc ? sorted.filter((r) => r.disciplineCode === selectedDisc) : sorted;
  const groupedResults = Array.from(filtered.reduce((groups, result) => {
    const group = groups.get(result.competitionId) ?? [];
    group.push(result);
    groups.set(result.competitionId, group);
    return groups;
  }, new Map<number, ResultRowData[]>()).values()).map(sortHistoryRows);

  const filterButton = (key: string | null, label: string) => (
    <button
      key={key ?? "all"}
      onClick={() => setSelectedDisc(key)}
      className={`relative shrink-0 overflow-hidden whitespace-nowrap rounded px-2.5 py-1 font-[family-name:var(--font-barlow-condensed)] text-[11px] font-extrabold uppercase tracking-wider transition-colors ${
        selectedDisc === key ? "text-[var(--bg)]" : "bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--ink)]"
      }`}
    >
      {selectedDisc === key && <motion.span layoutId={`results-history-filter-${selectorLayoutId}`} className="absolute inset-0 rounded bg-[var(--ink)]" transition={{ duration: reducedMotion ? 0 : 0.18, ease: "easeOut" }} />}
      <span className="relative">{label}</span>
    </button>
  );

  return (
    <div className="rounded-xl border border-[var(--border)]">
      {(showFilter || toolbar) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-3 sm:flex-nowrap sm:gap-1.5 sm:px-4">
          {/* Telefon: čipovi u svom redu, alati (pretraga, datum) ispod; desktop: jedan red. */}
          {showFilter && <div className="flex w-full min-w-0 flex-nowrap gap-1 overflow-x-auto [scrollbar-width:none] sm:w-auto sm:gap-1.5">
            {filterButton(null, allLabel)}
            {availableDiscs.map((code) => filterButton(code, discLabel(code)))}
          </div>}
          {toolbar}
        </div>
      )}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={selectedDisc ?? "all"}
          initial={reducedMotion ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? undefined : { opacity: 0, y: -4 }}
          transition={{ duration: reducedMotion ? 0 : 0.16, ease: "easeOut" }}
        >
        <table className="w-full table-fixed text-sm">
          <tbody>
            {groupedResults.length === 0 && emptyContent && <tr><td className="px-4 py-16 text-center text-sm text-[var(--muted)]">{emptyContent}</td></tr>}
            {groupedResults.map((group, groupIndex) => {
              const first = group[0]!;
              return (
                <Fragment key={`${first.competitionId}:${first.rowKey}`}>
                  <tr>
                    <td className={`px-3 pb-1 pt-3 sm:px-4 ${groupIndex > 0 ? "border-t border-[var(--border)]" : ""}`}>
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                        <span className="min-w-0 break-words text-base font-semibold leading-snug text-[var(--ink)] sm:text-sm">{first.competitionName}</span>
                        <span className="whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-[0.65rem] font-normal text-[var(--subtle)] sm:text-xs">{formatCompetitionDate(first.competitionDate, first.competitionDateEnd)}{first.competitionLocation && !first.competitionName.toLocaleLowerCase().includes(first.competitionLocation.toLocaleLowerCase()) && ` · ${first.competitionLocation}`}{first.competitionCountry && " · "}{first.competitionCountryCode2 && <span className={`fi fi-${first.competitionCountryCode2.toLowerCase()} inline-block mx-1`} style={{ width: "14px", height: "10px", borderRadius: "1px" }} />}{first.competitionCountry}</span>
                      </div>
                    </td>
                  </tr>
                  {group.map((r, rowIndex) => {
                    const isLast = rowIndex === group.length - 1;
                    const isExpanded = expanded === r.rowKey;
                    const isSolo = r.kind === "esc";
                    const isMixed = r.kind === "mixed";
                    const isTeam = r.kind === "team";
                    const canExpand = isMixed
                      ? r.mixedDetail?.own != null || r.mixedDetail?.partner != null
                      : isTeam ? !!r.teamMembers?.length
                      : r.elimDetail != null || r.elimTotal != null || r.qualDetail != null || (r.finalDetail != null && finalSeriesValues(r.finalDetail) != null);
                    const qualDecimals = qualHasDecimals(r.disciplineCode);
                    const finalDecimals = !isSolo && (r.disciplineCode.startsWith("AR") || r.disciplineCode.startsWith("R3P") || r.disciplineCode.startsWith("AP"));
                    const showInners = !isSolo && r.disciplineCode !== "ARM" && r.disciplineCode !== "ARW" && r.disciplineCode !== "ARMT";
                    const fmtQual = (v: string) => qualDecimals ? parseFloat(v).toFixed(1) : Math.round(parseFloat(v)).toString();
                    const fmtSeries = (v: number) => (qualDecimals && !isSolo ? v.toFixed(1) : Math.round(v).toString());
                    const fmtFinal = (v: string) => finalDecimals ? parseFloat(v).toFixed(1) : Math.round(parseFloat(v)).toString();
                    const showElimInsteadOfQual = r.qualTotal == null && r.elimTotal != null;
                    const ageLabel = r.category && r.category !== "senior" ? categoryLabel(r.category as AgeCategory, en ? "en" : "sr") : null;
                    const extra = isMixed
                      ? (r.partnerName ? `${en ? "with" : "sa"} ${r.partnerName}` : null)
                      : isTeam ? r.teamName : isSolo ? "ESC Challenge" : null;
                    const soloFinal = isSolo && r.finalDetail && "opponentTotal" in r.finalDetail ? r.finalDetail : null;
                    const placement = isSolo ? escSoloPlacement(r) : null;
                    // Q / QG / QB iz poslednje odstreljane Solo kvalifikacije
                    const soloPart = isSolo && r.qualDetail && "format" in r.qualDetail ? r.qualDetail.part2 ?? r.qualDetail.part1 : null;
                    const soloMark = soloPart?.remark && /^Q[GB]?$/.test(soloPart.remark) ? soloPart.remark : null;
                    const RowTag = canExpand ? "button" : "div";
                    const statusMark = r.qualRemark && /^(DSQ|DNS|DNF)$/.test(r.qualRemark) ? r.qualRemark : null;
                    const shootOff = r.remarkDetails?.final?.shootOff ? " SO" : "";
                    // Druga linija na telefonu samo kad ima šta da pokaže (dodatak ili finale/meč).
                    const hasFinalCell = isTeam || (isSolo ? placement != null || r.finalTotal != null : r.finalTotal != null || r.finalRank != null);
                    const hasLine2 = Boolean(extra || ageLabel || hasFinalCell);
                    const phaseHref = (stage: "elim" | "qual" | "final" | "team") => `/${activeLocale}${scopedHref(`/takmicenja/${r.competitionId}?result=individual&disc=${r.competitionEventId ? `${r.disciplineCode}@${r.competitionEventId}` : r.disciplineCode}&category=${r.category ?? "senior"}&stage=${stage}${stage === "elim" && r.elimRound != null ? `&round=${r.elimRound}` : ""}`)}`;

                    return (
                      <Fragment key={r.rowKey}>
                        <tr>
                          <td className={`px-1.5 sm:px-2 ${isLast && !isExpanded ? "pb-2.5 sm:pb-3" : ""}`}>
                            <RowTag
                              {...(canExpand ? { type: "button" as const, onClick: () => setExpanded(isExpanded ? null : r.rowKey), "aria-expanded": isExpanded } : {})}
                              className={`grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 rounded-md px-1.5 py-1.5 text-left transition-colors sm:grid-cols-[minmax(0,1fr)_minmax(0,9rem)_7.5rem_11rem] sm:px-2 lg:grid-cols-[minmax(0,13.5rem)_minmax(0,7.5rem)_minmax(0,1fr)_9rem_11rem] lg:gap-x-5 lg:py-2 ${canExpand ? "cursor-pointer hover:bg-[var(--surface-2)]" : "cursor-default"} ${isExpanded ? "bg-[var(--surface-2)]" : ""}`}
                            >
                              <span className="order-1 min-w-0 font-medium leading-snug text-[var(--ink)]">{rowName(r, locale)}{isTeam && <span className="ml-2 inline-flex rounded bg-[var(--brand-primary)] px-1.5 py-0.5 align-middle text-[0.65rem] font-bold uppercase leading-none tracking-wide text-white">{en ? "Team" : "Ekipno"}</span>}</span>
                              <span className="order-3 min-w-0 truncate text-[0.7rem] text-[var(--muted)] sm:order-2 sm:text-xs">
                                {[extra, ageLabel].filter(Boolean).join(" · ")}
                              </span>
                              {/* Desktop: serije kvalifikacije u sredini reda umesto praznog prostora */}
                              <span data-testid="row-series" className="hidden min-w-0 items-baseline gap-x-1.5 overflow-hidden whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-[0.7rem] tabular-nums text-[var(--subtle)] lg:order-2 lg:flex">
                                {rowSeries(r).map((v, i) => <span key={i} className={typeof v === "string" && isNaN(Number(v)) ? "text-[0.6rem] font-semibold uppercase tracking-wide" : ""}>{typeof v === "string" && isNaN(Number(v)) ? v : fmtSeries(Number(v))}</span>)}
                              </span>
                              <span className="order-2 flex items-baseline justify-end gap-1 whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-base tabular-nums sm:order-3 sm:text-sm">
                                {r.qualTotal != null
                                  ? <span className="font-semibold text-[var(--ink)]">{isSolo ? `${fmtQual(r.qualTotal)} ${hitsLabel(Math.round(parseFloat(r.qualTotal)), en)}` : fmtQual(r.qualTotal)}{showInners && r.qualInners != null && <span className="ml-0.5 text-[0.65rem] font-normal text-[var(--muted)]">{r.qualInners}×</span>}</span>
                                  : showElimInsteadOfQual
                                    ? <span className="font-semibold text-[var(--ink)]">{Math.round(r.elimTotal!)}<span className="ml-1 inline-flex rounded bg-amber-100 px-1 py-px font-[family-name:var(--font-barlow-condensed)] text-[0.6rem] font-bold leading-none text-amber-800">E</span></span>
                                    : statusMark ? null : <span className="text-[var(--subtle)]">—</span>}
                                {statusMark && (canExpand
                                  ? <span className={`font-bold uppercase tracking-wide ${statusMark === "DSQ" ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}>{statusMark}</span>
                                  : <RemarkBadge remark={statusMark} details={r.remarkDetails?.qual} label={r.competitionName} className="text-[0.8rem]" />)}
                                <span className="text-[0.65rem] text-[var(--subtle)]">{isSolo && r.finalRank == null ? "" /* ispao pre meča: plasman stoji kao "N. mesto" */ : isTeam ? "" /* ekipni plasman stoji desno, sa medaljom */ : r.qualRank != null ? `#${r.qualRank}` : r.elimRank != null ? `#${r.elimRank}` : ""}</span>
                                {soloMark && <span className="text-[0.65rem] font-bold text-[var(--brand-primary)]">{soloMark}</span>}
                                {canExpand && !hasLine2 && <ChevronDown size={14} className={`shrink-0 self-center text-[var(--muted)] transition-transform duration-200 sm:hidden ${isExpanded ? "rotate-180" : ""}`} aria-hidden="true" />}
                              </span>
                              <span className={`order-4 ${hasLine2 ? "flex" : "max-sm:hidden sm:flex"} items-center justify-end gap-1.5 whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-[0.7rem] tabular-nums text-[var(--muted)] sm:text-xs`}>
                                {isTeam ? (
                                  <MedalOrRank rank={r.qualRank} locale={locale} />
                                ) : isSolo ? (
                                  soloFinal && r.finalTotal != null
                                    ? <><MedalOrRank rank={r.finalRank} locale={locale} /><span>{en ? "match" : "meč"} {Math.round(parseFloat(r.finalTotal))} : {soloFinal.opponentTotal ?? "—"}{shootOff}</span></>
                                    : placement != null ? <span>{en ? `place ${placement}` : `${placement}. mesto`}</span> : null
                                ) : r.finalTotal != null || r.finalRank != null ? (
                                  <><span className="text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--subtle)]">{en ? "Final" : "Finale"}</span>{r.finalTotal != null && <span>{fmtFinal(r.finalTotal)}</span>}<MedalOrRank rank={r.finalRank} locale={locale} /></>
                                ) : null}
                                {canExpand && <ChevronDown size={14} className={`shrink-0 text-[var(--muted)] transition-transform duration-200 ${hasLine2 ? "" : "max-sm:hidden"} ${isExpanded ? "rotate-180" : ""}`} aria-hidden="true" />}
                              </span>
                            </RowTag>
                          </td>
                        </tr>
                        {canExpand && (
                          <tr aria-hidden={!isExpanded}>
                            <td className="p-0">
                              <div className={`grid transition-[grid-template-rows] duration-200 ease-out ${isExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                                <div className="overflow-hidden">
                                  {isMixed ? (
                                    <div className="flex flex-col gap-3 border-t border-[var(--border)] bg-[var(--surface)] px-3 pb-3 pt-2 sm:flex-row sm:flex-wrap sm:gap-x-10 sm:px-4">
                                      {r.mixedDetail?.own && <MemberSeries fmt={fmtSeries} label={r.ownName ? <PersonName short={r.ownName} full={r.ownFullName} /> : en ? "Shooter" : "Strelac"} series={r.mixedDetail.own.series} total={r.mixedDetail.own.total} inners={showInners ? r.mixedDetail.own.inners : null} />}
                                      {r.mixedDetail?.partner && <MemberSeries fmt={fmtSeries} label={r.partnerName
                                        ? r.partnerId != null
                                          ? <button type="button" onClick={() => setPartnerSheet(r)} className="max-w-full truncate uppercase tracking-wider underline decoration-[var(--border-strong)] underline-offset-2 transition-colors hover:text-[var(--ink)] hover:decoration-current"><PersonName short={r.partnerName} full={r.partnerFullName} /></button>
                                          : <PersonName short={r.partnerName} full={r.partnerFullName} />
                                        : "Partner"} series={r.mixedDetail.partner.series} total={r.mixedDetail.partner.total} inners={showInners ? r.mixedDetail.partner.inners : null} />}
                                    </div>
                                  ) : isTeam ? (
                                    <div className="flex flex-col gap-3 border-t border-[var(--border)] bg-[var(--surface)] px-3 pb-3 pt-2 sm:px-4">
                                      {r.teamMembers?.map((m, i) => <MemberSeries key={i} fmt={fmtSeries} series={m.series} total={m.total} inners={showInners ? m.inners : null}
                                        label={m.shooterId ? <Link href={`/${activeLocale}${scopedHref(`/strelci/${m.shooterId}`)}`} className="underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--ink)]">{m.name}</Link> : m.name} />)}
                                      <Link href={phaseHref("team")} className="w-fit text-sm font-semibold text-[var(--brand-primary)] hover:underline">{en ? "Team standings" : "Ekipni plasman"}</Link>
                                    </div>
                                  ) : isSolo && r.qualDetail && "format" in r.qualDetail ? (
                                    <div className="space-y-2.5 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3.5">
                                      <SeriesLine label={en ? "Qual. 1" : "Kval. 1"} series={r.qualDetail.part1.series} total={r.qualDetail.part1.total} />
                                      {r.qualDetail.part2 && <SeriesLine label={en ? "Qual. 2" : "Kval. 2"} series={r.qualDetail.part2.series} total={r.qualDetail.part2.total} />}
                                      {soloFinal?.series && <SeriesLine label={r.finalRank != null && r.finalRank <= 2 ? (en ? "Gold medal match" : "Meč za zlato") : r.finalRank != null && r.finalRank <= 4 ? (en ? "Bronze medal match" : "Meč za bronzu") : en ? "Match" : "Meč"} series={soloFinal.series} total={r.finalTotal != null ? Math.round(parseFloat(r.finalTotal)) : null} />}
                                    </div>
                                  ) : (
                                    <ResultDetailPanel qualDetail={r.qualDetail} elimDetail={r.elimDetail} elimTotal={r.elimTotal} elimRank={r.elimRank} qualRank={r.qualRank} qualScore={r.qualTotal != null ? fmtQual(r.qualTotal) : null} disciplineCode={r.disciplineCode} locale={locale} finalDetail={r.finalDetail} finalScore={r.finalTotal != null ? fmtFinal(r.finalTotal) : null} finalRank={r.finalRank} hasDecimals={qualDecimals} inners={showInners ? r.qualInners : null} eliminationHref={phaseHref("elim")} qualificationHref={phaseHref("qual")} finalHref={phaseHref("final")} resultId={r.kind === "individual" && r.hasShots ? r.id : undefined} />
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        </motion.div>
      </AnimatePresence>
      <PartnerSheet row={partnerSheet} onClose={() => setPartnerSheet(null)} locale={locale} profileHref={partnerSheet?.partnerId != null ? `/${activeLocale}${scopedHref(`/strelci/${partnerSheet.partnerId}`)}` : null} />
    </div>
  );
}

/** Mešoviti tim: partner u bottom sheet-u — njegove serije u ovom meču + link na profil. */
function PartnerSheet({ row, onClose, locale, profileHref }: { row: ResultRowData | null; onClose: () => void; locale: string; profileHref: string | null }) {
  const en = locale === "en";
  const p = row?.partnerProfile;
  const slot = row?.mixedDetail?.partner;
  const decimals = row ? qualHasDecimals(row.disciplineCode) : false;
  const fmt = (v: number) => (decimals ? v.toFixed(1) : String(Math.round(v)));
  const best = slot?.series.length ? Math.max(...slot.series) : null;
  return (
    <BottomSheet open={row != null} onClose={onClose} label={row?.partnerFullName ?? row?.partnerName ?? "Partner"}>
      {row && (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4 pt-1">
            {p ? <SheetPerson firstName={p.firstName} lastName={p.lastName} avatarUrl={p.avatarUrl} birthYear={p.birthYear} nationality={p.nationality} en={en} />
              : <h2 className="pr-10 text-xl font-semibold text-[var(--ink)]">{row.partnerFullName ?? row.partnerName}</h2>}
            <p className="mt-3 text-sm text-[var(--muted)]">{rowName(row, locale)} · {row.competitionName}</p>
            <SheetStats items={[
              { label: en ? "Team rank" : "Mesto tima", value: row.finalRank ?? row.qualRank ?? "—" },
              { label: en ? "Team total" : "Zbir tima", value: row.qualTotal != null ? (decimals ? parseFloat(row.qualTotal).toFixed(1) : Math.round(parseFloat(row.qualTotal))) : "—" },
              { label: en ? "Partner" : "Partner", value: slot ? fmt(slot.total) : "—" },
            ]} />
            {slot && slot.series.length > 0 && (
              <div className="mt-4">
                <SheetGroup label={en ? "Series" : "Serije"} subtotal={fmt(slot.total)} sub={slot.inners != null && !row.disciplineCode.startsWith("AR") ? `${slot.inners}×` : undefined}>
                  <SheetCells cells={slot.series.map((v, i) => ({ label: `S${i + 1}`, main: fmt(v), best: v === best }))} />
                </SheetGroup>
              </div>
            )}
          </div>
          {profileHref && (
            <div className="shrink-0 border-t border-[var(--border)] px-5 py-3">
              <Link href={profileHref} className="flex h-11 items-center justify-center rounded-lg bg-[var(--brand-primary)] px-4 text-base font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-primary)]">
                {en ? "Shooter profile" : "Profil strelca"}
              </Link>
            </div>
          )}
        </>
      )}
    </BottomSheet>
  );
}

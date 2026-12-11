"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useLocale } from "next-intl";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Link } from "@/i18n/navigation";
import { SheetCells, SheetDots, SheetFacts, SheetFrame, SheetGroup, SheetPanelSlot, SheetPerson, SheetPersonDesktop, SheetSection, SheetStats } from "./ResultSheet";
import { useIsDesktop } from "@/hooks/use-is-desktop";
import { SheetInsights } from "./SheetInsights";
import { ResultShots } from "./ResultShots";
import type { ShotStage } from "@shootermarkt/db/schema";
import { ShooterAvatar } from "./ShooterAvatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import type { QualDetail, PositionsQualDetail } from "@shootermarkt/db/schema";
import { NOC_LIST } from "@/components/ui/NocDropdown";
import { displayNoc } from "@shootermarkt/db/noc-list";
import { MedalIcon, MEDAL_COLOR } from "./MedalIcon";
import { OlympicQuotaBadge, OlympicQuotaNote } from "./OlympicQuotaBadge";
import { RemarkBadge, RemarkLegend, assignRemarkCodes, remarkLabel, remarkText, type RemarkLegendItem } from "./RemarkBadge";
import { useRowFlash } from "./useRowFlash";
import { isSportPistolCode, isThreePositionCode, isUnrankedRemark, qualHasDecimals, type StageRemarks } from "@shootermarkt/db/pdf-import-types";

const POSITION_LABELS = ["Klečeći", "Ležeći", "Stojeći"] as const;
const POSITION_LABELS_EN = ["Kneeling", "Prone", "Standing"] as const;
type PositionLabels = readonly [string, string, string];
const POSITION_KEYS = ["kneeling", "prone", "standing"] as const;

// Disciplines whose flat `series` array is really several fixed-size phases
// shot back to back. Shown as labeled groups in the expanded series detail,
// even before any series data has arrived (live results fill values in as
// the match progresses).
type FlatGroup = { label: string; count: number };
const FLAT_GROUPS_BY_DISCIPLINE: Array<{ match: (code: string) => boolean; groups: FlatGroup[] }> = [
  { match: isThreePositionCode, groups: [
    { label: "Klečeći", count: 2 },
    { label: "Ležeći", count: 2 },
    { label: "Stojeći", count: 2 },
  ] },
  // Standardni pištolj: po dve serije na 150 s, 20 s i 10 s.
  { match: (code) => code === "STPM" || code === "STPW", groups: [
    { label: "150 s", count: 2 },
    { label: "20 s", count: 2 },
    { label: "10 s", count: 2 },
  ] },
  // RFPM (ISSF prikaz): dve faze po tri serije (8 s, 6 s, 4 s).
  { match: (code) => code === "RFPM", groups: [
    { label: "Faza 1 · 8–6–4 s", count: 3 },
    { label: "Faza 2 · 8–6–4 s", count: 3 },
  ] },
  { match: isSportPistolCode, groups: [
    { label: "Precizno", count: 3 },
    { label: "Brzo", count: 3 },
  ] },
];

const FLAT_LABELS_EN: Record<string, string> = {
  "Klečeći": "Kneeling", "Ležeći": "Prone", "Stojeći": "Standing", "Precizno": "Precision", "Brzo": "Rapid",
  "Faza 1 · 8–6–4 s": "Stage 1 · 8–6–4 s", "Faza 2 · 8–6–4 s": "Stage 2 · 8–6–4 s",
};

function getFlatGroups(code: string | undefined, en = false): FlatGroup[] | null {
  if (!code) return null;
  const groups = FLAT_GROUPS_BY_DISCIPLINE.find((d) => d.match(code))?.groups ?? null;
  return en && groups ? groups.map((g) => ({ ...g, label: FLAT_LABELS_EN[g.label] ?? g.label })) : groups;
}

export type CompResultRow = {
  id: number;
  /** Osvojena olimpijska kvota (LA 2028). */
  olympicQuota?: boolean;
  shooterId: number;
  firstName: string;
  lastName: string;
  birthYear: number | null | undefined;
  clubDisplay: string;
  nationality: string | null;
  avatarUrl?: string | null;
  qualTotal: string | null;
  qualRank: number | null;
  qualInners: number | null;
  qualified: boolean | null;
  qualDetail: QualDetail | null;
  remark: string | null | undefined;
  remarkDetails?: StageRemarks | null;
  disciplineCode: string | undefined;
  apparatus: string | null;
  /** Rezultat iz SIUS-a — može imati pojedinačne pogotke (meta). */
  hasShots?: boolean;
  /** Koju fazu mete prikazati prvu (kval. ili eliminacije, ista tabela). */
  shotStage?: ShotStage;
};

export function QualifiedBadge({ size = "base" }: { size?: "base" | "lg" }) {
  const en = useLocale() === "en";
  return (
    <span
      className={`font-bold uppercase tracking-wide font-[family-name:var(--font-jetbrains-mono)] ${size === "lg" ? "text-xl" : "text-base"} shrink-0 leading-none`}
      style={{ color: "var(--success)" }}
      title={en ? "Qualified for the final" : "Kvalifikovan za finale"}
    >
      Q
    </span>
  );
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

interface Props {
  results: CompResultRow[];
  /** Discipline bez finala: prva tri mesta dobijaju zlatni, srebrni i bronzani krug (kad su kvalifikacije gotove). */
  showMedals?: boolean;
  /** world/olympic/continental (ISSF-level) fields — no clubs, only national teams. */
  competitionLevel?: string;
}

const NOC_ONLY_LEVELS = new Set(["world", "olympic", "continental"]);

// Fixed pixel widths for the (now few) non-flexible columns — a CSS Grid
// track's size is authoritative, unlike a real <table> under table-layout:auto.
const RANK_W = "52px";
// Ime dobija sav slobodan prostor; klub/NOC je uzak, da ne pravi prazan razmak do serija.
const NAME_W = "minmax(140px, 1fr)";
const NOC_W = "84px";
const CLUB_W = "minmax(96px, 180px)";
const TOTAL_W = "92px";
const REMARK_W = "minmax(44px, max-content)";

const headerCellCls = "px-2 py-3 text-[0.7rem] font-semibold uppercase tracking-wider text-[var(--muted)] sm:px-3 flex items-center bg-[var(--surface-2)] border-b border-[var(--border)]";

// One labeled block of series values inside the expanded detail row, e.g.
// "S1  105 106" or (grouped disciplines) "Klečeći  105 106".
// bestValue: sve serije jednake ovoj vrednosti se ističu (više jednakih najboljih → sve).
type DetailGroup = { label: string; values: Array<number | null>; bestValue: number | null };

function buildDetailGroups(
  r: CompResultRow,
  isPositionsType: boolean,
  flatGroups: FlatGroup[] | null,
  posSeriesCounts: Record<(typeof POSITION_KEYS)[number], number> | null,
  positionLabels: PositionLabels = POSITION_LABELS,
): DetailGroup[] {
  if (isPositionsType && posSeriesCounts) {
    const posDetail = r.qualDetail as PositionsQualDetail | null;
    return POSITION_KEYS.filter((pos) => posSeriesCounts[pos] > 0).map((pos) => {
      const series = posDetail?.[pos]?.series ?? [];
      const values = Array.from({ length: posSeriesCounts[pos] }).map((_, si) => {
        const shots = series[si];
        return shots ? shots.reduce((a, b) => a + b, 0) : null;
      });
      return { label: positionLabels[POSITION_KEYS.indexOf(pos)], values, bestValue: null };
    });
  }

  const seriesArr = r.qualDetail && "series" in r.qualDetail ? (r.qualDetail as { series: number[] }).series : [];
  const bestValue = seriesArr.length > 0 ? Math.max(...seriesArr) : null;

  if (flatGroups) {
    let offset = 0;
    return flatGroups.map((g) => {
      const values = seriesArr.slice(offset, offset + g.count);
      offset += g.count;
      return { label: g.label, values: values.length > 0 ? values : Array(g.count).fill(null), bestValue };
    });
  }

  // Ungrouped flat series — one mini-group per series so the visual language
  // (label above values) stays consistent whether or not the discipline groups.
  return seriesArr.map((v, i) => ({ label: `S${i + 1}`, values: [v], bestValue }));
}

// Short per-column headers for the desktop inline series columns — one column
// per individual series value (not per group), independent of any single row's
// data so the header stays stable while rows fill in live results.
function buildSeriesHeaders(
  results: CompResultRow[],
  isPositionsType: boolean,
  flatGroups: FlatGroup[] | null,
  posSeriesCounts: Record<(typeof POSITION_KEYS)[number], number> | null
): string[] {
  if (isPositionsType && posSeriesCounts) {
    return POSITION_KEYS.filter((pos) => posSeriesCounts[pos] > 0).flatMap((pos, pi) =>
      Array.from({ length: posSeriesCounts[pos] }, (_, i) => `${POSITION_LABELS[pi][0]}${i + 1}`)
    );
  }
  if (flatGroups) {
    return flatGroups.flatMap((g) => Array.from({ length: g.count }, (_, i) => `${g.label[0]}${i + 1}`));
  }
  const maxLen = Math.max(
    0,
    ...results.map((r) => (r.qualDetail && "series" in r.qualDetail ? (r.qualDetail as { series: number[] }).series.length : 0))
  );
  return Array.from({ length: maxLen }, (_, i) => `S${i + 1}`);
}

function flattenGroups(groups: DetailGroup[]): Array<{ value: number | null; isBest: boolean }> {
  return groups.flatMap((g) => g.values.map((v) => ({ value: v, isBest: v != null && v === g.bestValue })));
}

// Mobilni prikaz serija (auto-fit): jedan red se razvlači preko cele širine, a nepun poslednji
// red pri prelamanju zadržava istu širinu kartica kao redovi iznad.
const SERIES_GRID_CLS = "grid gap-1.5";
/** Rezerviše 3 ili 6 mesta po redu — jedna serija ne razvlači karticu na celu širinu reda. */
export const seriesGridStyle = (n: number): CSSProperties => ({ gridTemplateColumns: `repeat(${n <= 3 ? 3 : 6}, minmax(0, 1fr))` });
/** Grupisane serije (trostav 3×20 = 6) idu u jedan red dok staju; preko toga po grupi u svom redu. */
const ONE_ROW_MAX = 8;

/** `onSurface`: red je sivi (zebra) → kartica dobija svetlu pozadinu da se ne utopi u red. */
export function SeriesBox({ text, best, onSurface }: { text: string; best: boolean; onSurface: boolean }) {
  return (
    <span
      className={`flex min-w-0 items-center justify-center rounded-md px-1 py-1.5 font-[family-name:var(--font-jetbrains-mono)] text-sm tabular-nums ring-1 ${
        best
          ? "bg-[var(--surface-2)] font-semibold text-[var(--ink)] ring-[var(--border-strong)]"
          : `${onSurface ? "bg-[var(--bg)]" : "bg-[var(--surface)]"} text-[var(--muted)] ring-[var(--border)]`
      }`}
    >
      {text}
    </span>
  );
}

export function CompetitionQualTable({ results, competitionLevel, showMedals = false }: Props) {
  const locale = useLocale();
  const en = locale === "en";
  const positionLabels: PositionLabels = locale === "en" ? POSITION_LABELS_EN : POSITION_LABELS;
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const reducedMotion = useReducedMotion();
  const [sheetId, setSheetId] = useState<number | null>(null);
  const desktop = useIsDesktop();
  const panelWanted = desktop && sheetId != null;
  useEffect(() => {
    if (!panelWanted) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSheetId(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [panelWanted]);

  if (results.length === 0) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-16 text-center">
        <p className="text-sm text-[var(--muted)]">{en ? "No results for this event." : "Nema rezultata za ovu disciplinu."}</p>
      </div>
    );
  }

  const isAirRifle =
    results[0]?.apparatus === "air_rifle" ||
    (results[0]?.disciplineCode?.startsWith("AR") ?? false);
  const hasDecimals = isAirRifle || qualHasDecimals(results[0]?.disciplineCode);

  // Detect display type from first result with qualDetail
  const firstWithDetail = results.find((r) => r.qualDetail != null);
  const isPositionsType =
    firstWithDetail?.qualDetail != null && "kneeling" in firstWithDetail.qualDetail;
  const flatGroups = isPositionsType ? null : getFlatGroups(results[0]?.disciplineCode, en);
  const isSeriesType =
    flatGroups != null || (firstWithDetail?.qualDetail != null && "series" in firstWithDetail.qualDetail);
  const hasSeriesDetail = isPositionsType || isSeriesType;

  const posSeriesCounts = isPositionsType
    ? POSITION_KEYS.reduce((acc, pos) => {
        acc[pos] = Math.max(0, ...results.map((r) => (r.qualDetail as PositionsQualDetail | null)?.[pos]?.series.length ?? 0));
        return acc;
      }, {} as Record<(typeof POSITION_KEYS)[number], number>)
    : null;

  // Inner tens don't apply to air rifle; for other disciplines the column
  // sits to the right of the total, not the left.
  const showInners = !isAirRifle && results.some((r) => r.qualInners != null);
  const clubHeaderLabel = NOC_ONLY_LEVELS.has(competitionLevel ?? "") ? "NOC" : en ? "Club / NOC" : "Klub / NOC";

  const fmt = (v: number) =>
    hasDecimals ? v.toFixed(1) : Math.round(v).toString();

  // DSQ/DNS/DNF nisu rangirani (ni sa polovičnim ni sa punim skorom) — idu na dno, bez mesta.
  const rankOf = (r: CompResultRow) => (isUnrankedRemark(r.remark) ? null : r.qualRank);
  const sorted = [...results].sort((a, b) => {
    const ra = rankOf(a), rb = rankOf(b);
    if (ra == null && rb == null) return 0;
    if (ra == null) return 1;
    if (rb == null) return -1;
    return ra - rb;
  });

  // Relay: dok neko još puca, plasman je predviđen (lib/relay rankLive), pa uz strelca stoji koliko je ispalio.
  const liveOf = (r: CompResultRow) => (r.qualDetail && "live" in r.qualDetail ? r.qualDetail.live ?? null : null);
  const predicted = sorted.some((r) => liveOf(r) != null);

  const flashing = useRowFlash(sorted.map((r) => [r.id, `${r.qualTotal}|${r.qualRank}|${r.qualInners}|${r.remark}|${r.qualified}|${JSON.stringify(r.qualDetail)}`] as const));
  const remarkCodes = assignRemarkCodes(sorted.map((r) => remarkText(r.remark, r.remarkDetails)));
  const remarkLegend: RemarkLegendItem[] = sorted
    .map((r, idx) => (remarkCodes[idx] ? { code: remarkCodes[idx]!, remark: remarkText(r.remark, r.remarkDetails)!, label: `${r.lastName} ${r.firstName}` } : null))
    .filter((item): item is RemarkLegendItem => item != null);

  // Desktop: klik na red otvara sticky panel desno; tabela se sužava pa serije (koje panel već prikazuje) nestaju iz redova.
  const panelOpen = desktop && sheetId != null && sorted.some((r) => r.id === sheetId);
  const seriesHeaders = hasSeriesDetail ? buildSeriesHeaders(sorted, isPositionsType, flatGroups, posSeriesCounts) : [];
  const SERIES_COL_W = panelOpen ? "50px" : "60px";
  const isNocOnly = NOC_ONLY_LEVELS.has(competitionLevel ?? "");
  // Desktop zaglavlje: trostav i grupisane discipline dobijaju jedan naslov preko svojih kolona
  // (Klečeći / Ležeći / Stojeći), umesto K1, K2, L1…; obične serije ostaju S1, S2…
  const headerGroups: Array<{ label: string; span: number }> = !hasSeriesDetail
    ? []
    : isPositionsType && posSeriesCounts
      ? POSITION_KEYS.filter((pos) => posSeriesCounts[pos] > 0).map((pos) => ({ label: positionLabels[POSITION_KEYS.indexOf(pos)], span: posSeriesCounts[pos] }))
      : flatGroups
        ? flatGroups.map((g) => ({ label: g.label, span: g.count }))
        : seriesHeaders.map((label) => ({ label, span: 1 }));
  const clubColW = isNocOnly ? NOC_W : CLUB_W;
  // Trostav (klečeći/ležeći/stojeći), sport pištolj (precizno/brzo), standardni pištolj (150/20/10 s) i RFPM (dve faze): serije unutar grupe zbijene, a između grupa veći razmak
  // (dodatna širina prve kolone sledeće grupe; vrednosti su poravnate udesno, pa se višak vidi kao razmak levo od nje).
  const isGrouped = hasSeriesDetail && headerGroups.length > 1 && (isPositionsType || flatGroups != null);
  const GROUP_GAP = 20;
  const groupW = hasDecimals ? (panelOpen ? 50 : 56) : (panelOpen ? 38 : 42);
  const groupStarts = new Set<number>();
  headerGroups.reduce((col, g, gi) => { if (gi > 0) groupStarts.add(col); return col + g.span; }, 0);
  const colWidth = (_: unknown, i: number) => (isGrouped ? `${groupW + (groupStarts.has(i) ? GROUP_GAP : 0)}px` : SERIES_COL_W);
  // Pomak naslova grupe udesno da stoji na sredini vrednosti: pola kolone (+ pola razmaka za grupe posle prve) − desni razmak ćelije − pola cifara.
  const labelShift = (groupIndex: number) => Math.max(0, Math.round(groupW / 2 + (groupIndex > 0 ? GROUP_GAP / 2 : 0) - 6 - (hasDecimals ? 21 : 9)));
  const gridTemplateColumns = [RANK_W, NAME_W, clubColW, ...seriesHeaders.map(colWidth), TOTAL_W, REMARK_W]
    .filter(Boolean)
    .join(" ");
  const mobileGridTemplateColumns = hasSeriesDetail
    ? "40px minmax(120px, 1fr) fit-content(88px) 72px 30px 14px"
    : "40px minmax(120px, 1fr) fit-content(88px) 72px 34px";

  const allExpanded = hasSeriesDetail && sorted.every((r) => expanded.has(r.id));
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
    const ranked = sorted.filter((x) => !isUnrankedRemark(x.remark) && x.qualTotal != null);
    // Uživo zbirovi nisu uporedivi (neko puca prvu, neko poslednju seriju).
    const leaderTotal = ranked.length && !predicted ? Math.max(...ranked.map((x) => parseFloat(x.qualTotal!))) : null;
    const qualifiedTotals = ranked.filter((x) => x.qualified === true).map((x) => parseFloat(x.qualTotal!));
    const cutoffTotal = qualifiedTotals.length ? Math.min(...qualifiedTotals) : null;
    const body = sr && (
      <ShooterSheetBody
        r={sr}
        leaderTotal={leaderTotal}
        cutoffTotal={cutoffTotal}
        rank={isUnrankedRemark(sr.remark) ? null : sr.qualRank}
        groups={hasSeriesDetail ? buildDetailGroups(sr, isPositionsType, flatGroups, posSeriesCounts, positionLabels) : []}
        grouped={isPositionsType || flatGroups != null}
        fmt={fmt}
        showInners={showInners}
        code={remarkCodes[si]}
        en={en}
        onPrev={si > 0 ? () => setSheetId(sorted[si - 1].id) : undefined}
        onNext={si < sorted.length - 1 ? () => setSheetId(sorted[si + 1].id) : undefined}
      />
    );
    return { sr, body };
  })();

  return (
    <div className="flex items-start">
    <div className={`min-w-0 flex-1 rounded-xl border border-[var(--border)] ${panelOpen ? "overflow-x-auto" : "overflow-hidden"}`}>
      {hasSeriesDetail && (
        <div className="flex items-center justify-end px-3 py-2 border-b border-[var(--border)] bg-[var(--surface)] sm:hidden">
          <button
            type="button"
            onClick={toggleAll}
            className="flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-wide text-[var(--muted)] hover:text-[var(--ink)] transition-colors"
          >
            {allExpanded ? (en ? "Hide series" : "Sakrij serije") : (en ? "Show all series" : "Prikaži sve serije")}
            <ChevronIcon open={allExpanded} />
          </button>
        </div>
      )}
      <div>
        <div
          role="table"
          className="text-sm grid [grid-template-columns:var(--mobile-grid)] sm:[grid-template-columns:var(--desktop-grid)]"
          style={{ "--mobile-grid": mobileGridTemplateColumns, "--desktop-grid": gridTemplateColumns } as CSSProperties}
        >
          {/* Column header row */}
          <div role="row" style={{ display: "contents" }}>
            <div role="columnheader" className={`${headerCellCls} justify-end`}>#</div>
            <div role="columnheader" className={headerCellCls}>{en ? "Shooter" : "Strelac"}</div>
            <div role="columnheader" className={headerCellCls}><span className="sm:hidden">NOC</span><span className="max-sm:hidden">{clubHeaderLabel}</span></div>
            {headerGroups.map((group, i) => (
              <div
                key={i}
                role="columnheader"
                className={`hidden sm:flex ${headerCellCls} ${group.span > 1 ? "justify-center" : "justify-end"} whitespace-nowrap`}
                style={group.span > 1 ? { gridColumn: `span ${group.span}`, ...(isGrouped ? { paddingLeft: 6 + labelShift(i) * 2, paddingRight: 6 } : {}) } : undefined}
              >
                {group.label}
              </div>
            ))}
            <div role="columnheader" className={`${headerCellCls} justify-end`}>Σ</div>
            <div role="columnheader" className={headerCellCls} aria-hidden="true" />
            {hasSeriesDetail && <div role="columnheader" className={`${headerCellCls} sm:hidden`} aria-hidden="true" />}
          </div>

          {/* Body rows */}
          {sorted.map((r, idx) => {
            const isTopQual = r.qualified === true;
            const isOddRow = idx % 2 === 1;
            const isExpanded = expanded.has(r.id);
            const isLastRow = idx === sorted.length - 1;
            const rowBg = panelOpen && sheetId === r.id ? "color-mix(in oklch, var(--brand-primary) 8%, var(--bg))" : isOddRow ? "var(--surface)" : "var(--bg)";
            const showBottomBorder = !isLastRow || isExpanded;
            const cellCls = `px-2 py-2.5 text-sm sm:px-3 flex items-center transition-colors ${showBottomBorder ? "border-b border-[var(--border)]" : ""}`;
            const allGroups = hasSeriesDetail ? buildDetailGroups(r, isPositionsType, flatGroups, posSeriesCounts, positionLabels) : [];
            const seriesFlat = flattenGroups(allGroups);
            const detailGroups = isPositionsType || flatGroups ? allGroups : null;
            const detailGroupsTotal = seriesFlat.length;

            return (
              <div key={r.id} role="rowgroup" style={{ display: "contents" }}>
                <div
                  role="row"
                  className={`group ${hasSeriesDetail || desktop ? "cursor-pointer" : ""} ${flashing.has(r.id) ? "result-row-flash" : ""}`}
                  style={{ display: "contents" }}
                  onClick={desktop ? () => setSheetId(sheetId === r.id ? null : r.id) : hasSeriesDetail ? () => toggleRow(r.id) : undefined}
                >
                  {/* Rank */}
                  <div
                    className={`${cellCls} max-sm:!px-1.5 justify-end font-[family-name:var(--font-jetbrains-mono)] tabular-nums group-hover:bg-[var(--surface-2)]`}
                    style={{ background: rowBg }}
                  >
                    {rankOf(r) != null ? (
                      showMedals && MEDAL_COLOR[rankOf(r)!] ? (
                        <MedalIcon rank={rankOf(r)!} />
                      ) : (
                        <span className={rankOf(r)! <= 3 ? "font-bold text-[var(--ink)]" : "text-[var(--muted)]"}>
                          {rankOf(r)}
                        </span>
                      )
                    ) : (
                      <span className="text-[var(--subtle)]">—</span>
                    )}
                  </div>

                  {/* Name — mobile: last name and first name each fixed to their own
                      line, so every row is exactly 2 lines regardless of name length
                      (never lets natural text-wrap decide, which produced 2 or 3
                      lines inconsistently). Desktop has room to run it all inline. */}
                  <div className={`${cellCls} min-w-0 group-hover:bg-[var(--surface-2)]`} style={{ background: rowBg }}>
                    <Link
                      href={`/strelci/${r.shooterId}`}
                      data-no-progress
                      onClick={(e) => {
                        e.stopPropagation();
                        // Ime otvara detalje (mobilni sheet / desktop panel); profil je u njima. Cmd/Ctrl-klik i dalje otvara profil.
                        if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) { e.preventDefault(); setSheetId(desktop && sheetId === r.id ? null : r.id); }
                      }}
                      className="flex min-w-0 flex-col leading-tight py-0.5 group/name sm:flex-row sm:items-center sm:gap-1.5"
                    >
                      <span className="max-w-full shrink-0 truncate font-medium text-[var(--ink)] transition-colors group-hover/name:text-[var(--brand-primary)]">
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
                    </Link>
                    {r.olympicQuota && <OlympicQuotaBadge name={`${r.firstName} ${r.lastName}`} noc={r.nationality ? displayNoc(r.nationality) : null} disciplineCode={r.disciplineCode} />}
                  </div>

                  {/* Club / NOC */}
                  <div className={`${cellCls} group-hover:bg-[var(--surface-2)]`} style={{ background: rowBg }}>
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

                  {/* Series values — desktop only; row fits every series in-line so no expand is needed */}
                  {hasSeriesDetail && seriesHeaders.map((_, i) => {
                    const item = seriesFlat[i];
                    return (
                      <div
                        key={i}
                        className={`hidden sm:flex ${cellCls} ${isGrouped ? "!px-1.5" : ""} justify-end font-[family-name:var(--font-jetbrains-mono)] text-xs sm:text-sm tabular-nums group-hover:bg-[var(--surface-2)]`}
                        style={{ background: rowBg }}
                      >
                        {item?.value != null ? (
                          <span className={item.isBest ? "font-semibold text-[var(--ink)]" : "text-[var(--muted)]"}>
                            {fmt(item.value)}
                          </span>
                        ) : (
                          <span className="text-[var(--subtle)]">—</span>
                        )}
                      </div>
                    );
                  })}

                  {/* Total — inner tens shown inline, right after the number */}
                  <div
                    className={`${cellCls} justify-end gap-1.5 font-[family-name:var(--font-jetbrains-mono)] font-bold text-base tabular-nums text-[var(--ink)] group-hover:bg-[var(--surface-2)]`}
                    style={{ background: rowBg }}
                  >
                    {r.qualTotal != null
                      ? fmt(parseFloat(r.qualTotal))
                      : <span className="font-normal text-[var(--subtle)]">—</span>}
                    {showInners && r.qualInners != null && (
                      <span className="text-xs font-normal text-[var(--muted)]">
                        {r.qualInners}<span className="text-[0.6rem]">×</span>
                      </span>
                    )}
                  </div>

                  {/* Remark / Q badge — own narrow column, not inline with the total */}
                  <div className={`${cellCls} max-sm:!px-0 justify-center group-hover:bg-[var(--surface-2)]`} style={{ background: rowBg }}>
                    {r.remark ? (
                      <RemarkBadge remark={r.remark} code={remarkCodes[idx]} details={r.remarkDetails} label={`${r.lastName} ${r.firstName}`} className="" />
                    ) : (
                      <span className={`flex flex-col items-center gap-1 max-sm:[&_button]:text-xs max-sm:[&_span]:text-xs ${panelOpen ? "" : "sm:flex-row sm:gap-1.5"}`}>
                        {isTopQual && <QualifiedBadge />}
                        {liveOf(r) && (
                          <span className="whitespace-nowrap font-[family-name:var(--font-jetbrains-mono)] text-xs tabular-nums text-[var(--muted)]" title={locale === "en" ? "Shots fired" : "Ispaljeno hitaca"}>
                            {liveOf(r)!.shots}/{liveOf(r)!.of}
                          </span>
                        )}
                        {remarkLabel(null, r.remarkDetails, remarkCodes[idx]) && <RemarkBadge remark={remarkLabel(null, r.remarkDetails, remarkCodes[idx])!} code={remarkCodes[idx]} details={r.remarkDetails} label={`${r.lastName} ${r.firstName}`} className="" />}
                      </span>
                    )}
                  </div>

                  {/* Expand chevron — mobile only, rightmost column; desktop shows series inline instead */}
                  {hasSeriesDetail && (
                    <div className={`${cellCls} !px-0.5 justify-center group-hover:bg-[var(--surface-2)] sm:hidden`} style={{ background: rowBg }}>
                      <ChevronIcon open={isExpanded} />
                    </div>
                  )}
                </div>

                {/* Expanded series detail — mobile only; desktop shows series inline in the row */}
                <AnimatePresence initial={false}>
                  {hasSeriesDetail && isExpanded && (
                    <motion.div
                      key={`series-${r.id}`}
                      role="row"
                      initial={reducedMotion ? false : { height: 0, opacity: 0, y: -4 }}
                      animate={{ height: "auto", opacity: 1, y: 0 }}
                      exit={reducedMotion ? undefined : { height: 0, opacity: 0, transition: { duration: 0.18 } }}
                      transition={{ duration: reducedMotion ? 0 : 0.26, ease: [0.22, 1, 0.36, 1] }}
                      style={{ gridColumn: "1 / -1", background: rowBg }}
                      className={`min-h-0 px-3 overflow-hidden sm:hidden ${isLastRow ? "" : "border-b border-[var(--border)]"}`}
                    >
                      {/* Svaka serija u svojoj kartici; kartice popunjavaju ceo red (auto-fit).
                          Trostav / grupisane discipline zadržavaju naziv grupe (Klečeći, Ležeći…). */}
                      {detailGroups && detailGroupsTotal <= ONE_ROW_MAX ? (
                        // Sve grupe u jednom redu; naziv grupe (Klečeći…) iznad svojih serija.
                        <div className="grid gap-x-1.5 gap-y-1 py-2.5" style={{ gridTemplateColumns: `repeat(${detailGroupsTotal}, minmax(0, 1fr))` }}>
                          {detailGroups.map((g, gi) => (
                            <span key={`l${gi}`} className="truncate text-center text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--subtle)]" style={{ gridColumn: `span ${g.values.length}` }}>
                              {g.label}
                            </span>
                          ))}
                          {detailGroups.flatMap((g, gi) => g.values.map((v, vi) => (
                            <SeriesBox key={`${gi}-${vi}`} text={v != null ? fmt(v) : "—"} best={v != null && v === g.bestValue} onSurface={isOddRow} />
                          )))}
                        </div>
                      ) : detailGroups ? (
                        <div className="flex flex-col gap-2 py-2.5">
                          {detailGroups.map((g, gi) => (
                            <div key={gi} className="flex flex-col gap-1">
                              <span className="text-[0.6rem] font-semibold uppercase tracking-wide text-[var(--subtle)]">
                                {g.label}
                              </span>
                              <div className={SERIES_GRID_CLS} style={seriesGridStyle(g.values.length)}>
                                {g.values.map((v, vi) => (
                                  <SeriesBox key={vi} text={v != null ? fmt(v) : "—"} best={v != null && v === g.bestValue} onSurface={isOddRow} />
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className={`${SERIES_GRID_CLS} py-2.5`} style={seriesGridStyle(seriesFlat.length)}>
                          {seriesFlat.map((item, i) => (
                            <SeriesBox key={i} text={item.value != null ? fmt(item.value) : "—"} best={item.isBest} onSurface={isOddRow} />
                          ))}
                        </div>
                      )}
                      {/* Meta na zahtev: dugme dodatno raširi red i tek tada učita pogotke. */}
                      {r.hasShots && r.disciplineCode && (
                        <ResultShots resultId={r.id} disciplineCode={r.disciplineCode} locale={locale} toggle="show" stage={r.shotStage} />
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
      {predicted && (
        <p className="px-3 py-2 text-xs text-[var(--muted)]">
          {locale === "en" ? "Live: places are predicted from the average so far, until everyone finishes." : "Uživo: plasman je predviđen po dosadašnjem proseku, dok svi ne završe."}
        </p>
      )}
      <BottomSheet open={sheet.sr != null && !desktop} onClose={() => setSheetId(null)} label={sheet.sr ? `${sheet.sr.firstName} ${sheet.sr.lastName}` : ""}>
        {sheet.body}
      </BottomSheet>
    </div>
    <SheetPanelSlot open={panelOpen && sheet.sr != null} label={sheet.sr ? `${sheet.sr.firstName} ${sheet.sr.lastName}` : ""} onClose={() => setSheetId(null)} en={en}>{sheet.body}</SheetPanelSlot>
    </div>
  );
}

function ShooterSheetBody({ r, leaderTotal, cutoffTotal, rank, groups, grouped, fmt, showInners, code, en, onPrev, onNext }: {
  r: CompResultRow; leaderTotal: number | null; cutoffTotal: number | null; rank: number | null; groups: DetailGroup[]; grouped: boolean; fmt: (v: number) => string;
  showInners: boolean; code: string | null | undefined; en: boolean; onPrev?: () => void; onNext?: () => void;
}) {
  const fullName = `${r.firstName} ${r.lastName}`;
  const remarkMark = r.remark ?? remarkLabel(null, r.remarkDetails, code);
  const marks = (
    <span className="flex flex-wrap items-center justify-center gap-x-2">
      {r.qualified === true && <QualifiedBadge size="lg" />}
      {remarkMark ? <RemarkBadge size="lg" remark={remarkMark} code={code} details={r.remarkDetails} label={fullName} className="" /> : r.qualified !== true && "—"}
    </span>
  );
  const seriesGroups = grouped ? groups : [{ label: "", values: groups.flatMap((g) => g.values), bestValue: groups[0]?.bestValue ?? null }];
  const allValues = groups.flatMap((g) => g.values).filter((v): v is number => v != null);
  // Uživo: započeta serija (npr. 10.4 posle jednog hica) ne ulazi u prosek ni u tok.
  const live = r.qualDetail && "live" in r.qualDetail ? r.qualDetail.live : null;
  const doneValues = live ? allValues.slice(0, Math.floor(live.shots / 10)) : allValues;
  const total = r.qualTotal != null ? parseFloat(r.qualTotal) : null;
  const gap = (d: number) => (d === 0 ? "0" : `${d > 0 ? "+" : "\u2212"}${fmt(Math.abs(d))}`);
  const analysis = [
    { label: en ? "Avg" : "Prosek", value: doneValues.length ? (doneValues.reduce((a, b) => a + b, 0) / doneValues.length).toFixed(1) : "\u2014" },
    ...(total != null && leaderTotal != null ? [{ label: en ? "To 1st" : "Do prvog", value: total === leaderTotal ? "\u2014" : gap(total - leaderTotal) }] : []),
    ...(total != null && cutoffTotal != null ? [{ label: en ? "To final" : "Do finala", value: gap(total - cutoffTotal) }] : []),
  ];
  return (
    <SheetFrame profileHref={`/strelci/${r.shooterId}`} onPrev={onPrev} onNext={onNext} en={en} headerSpace={44} header={<SheetPersonDesktop profileHref={`/strelci/${r.shooterId}`} firstName={r.firstName} lastName={r.lastName} avatarUrl={r.avatarUrl} birthYear={r.birthYear} nationality={r.nationality} clubDisplay={r.clubDisplay} en={en} />}>
      <div className="sm:hidden">
        <SheetPerson firstName={r.firstName} lastName={r.lastName} avatarUrl={r.avatarUrl} birthYear={r.birthYear} nationality={r.nationality} clubDisplay={r.clubDisplay} en={en} />
      </div>
      <SheetStats items={[
        { label: en ? "Rank" : "Mesto", value: rank ?? "—" },
        { label: en ? "Total" : "Ukupno", value: r.qualTotal != null ? fmt(parseFloat(r.qualTotal)) : "—" },
        ...(showInners ? [{ label: "10×", value: r.qualInners ?? "—" }] : []),
        ...(r.qualified === true || remarkMark ? [{ label: showInners ? (en ? "Rem." : "Nap.") : en ? "Remark" : "Napomena", value: marks }] : []),
      ]} />
      {r.olympicQuota && <OlympicQuotaNote name={fullName} noc={r.nationality ? displayNoc(r.nationality) : null} disciplineCode={r.disciplineCode ?? undefined} />}
      {groups.length > 0 && (
        <SheetSection>
          {/* Grupisane serije (stavovi, faze) stoje u jednom redu, svaka grupa širine po broju svojih serija. */}
          <div className={grouped ? "flex gap-2" : "contents"}>
            {seriesGroups.map((g, gi) => {
              const filled = g.values.filter((v): v is number => v != null);
              const subtotal = grouped && filled.length ? fmt(Math.round(filled.reduce((a, b) => a + b, 0) * 10) / 10) : undefined;
              return (
                <div key={gi} className={grouped ? "min-w-0" : "contents"} style={grouped ? { flex: `${g.values.length} 1 0` } : undefined}>
                  <SheetGroup label={grouped ? g.label : undefined} subtotal={subtotal} compact={grouped}>
                    <SheetCells cols={grouped ? g.values.length : undefined}
                      cells={g.values.map((v, vi) => ({ label: grouped ? undefined : `S${vi + 1}`, main: v != null ? fmt(v) : "\u2014", best: v != null && v === g.bestValue }))} />
                  </SheetGroup>
                </div>
              );
            })}
          </div>
        </SheetSection>
      )}
      {doneValues.length >= 2 && (
        <SheetSection title={en ? "Series trend" : "Tok serija"}>
          <SheetDots values={doneValues} ariaLabel={en ? `Series values: ${doneValues.map(fmt).join(", ")}` : `Vrednosti serija: ${doneValues.map(fmt).join(", ")}`} />
          <SheetFacts items={analysis} />
        </SheetSection>
      )}
      {r.hasShots && r.disciplineCode && (
        <SheetSection><ResultShots resultId={r.id} disciplineCode={r.disciplineCode} locale={en ? "en" : "sr"} stage={r.shotStage} /></SheetSection>
      )}
      {r.disciplineCode && <SheetInsights shooterId={r.shooterId} code={r.disciplineCode} resultId={r.id} total={total} en={en} />}
    </SheetFrame>
  );
}

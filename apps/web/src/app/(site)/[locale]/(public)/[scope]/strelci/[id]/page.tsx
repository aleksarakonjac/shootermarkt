// ~39k strelaca × 2 jezika × 2 scope-a = stotine hiljada ISR stranica koje crawleri obilaze;
// svaki regen je ISR write (free tier 200k). Admin/import upisi ionako brišu keš odmah
// (revalidatePublicSite), pa je dnevni revalidate samo sigurnosna mreža.
export const revalidate = 86400;

import { countryNameSql } from "@/lib/country-name";
import { localizeMatchName } from "@/lib/match-name";
import { db } from "@shootermarkt/db";
import { shooters, results, competitions, competitionEvents, countries, disciplines, shooterFormaCache } from "@shootermarkt/db/schema";
import { eq, asc, sql } from "drizzle-orm";
import { notFound } from "next/navigation";
import { cache } from "react";
import type { Metadata } from "next";
import { ScopedLink } from "../../../components/ScopedLink";
import { ResultsHistoryTable } from "@/components/result-display/ResultsHistoryTable";
import { FormaChart } from "@/components/shooter/FormaChart";
import type { ChartPoint, FormaScore } from "@/components/shooter/FormaChart";
import { FormaScoreHeading } from "@/components/shooter/FormaScoreHeading";
import { CareerStats, type CareerStat } from "@/components/shooter/CareerStats";
import { computeAgeCategoryFromBirthYear, isEscSoloCode } from "@shootermarkt/db/pdf-import-types";
import { categoryLabel } from "@/lib/match-name";
import { NOC_LIST, displayNoc } from "@shootermarkt/db/noc-list";
import { getLocale, getTranslations } from "next-intl/server";
import { pageParams } from "@/i18n/page-params";
import { buildAlternates } from "@/i18n/alternates";
import type { Scope } from "@/lib/scope";
import { RelatedNewsSection } from "@/components/RelatedNewsSection";
import { ArrowRight } from "lucide-react";
import { ShooterAvatarLightbox } from "@/components/shooter/ShooterAvatarLightbox";
import { INVALID_REMARKS } from "@/lib/forma-query";
import { countFormaAppearances, FORMA_DISCIPLINE_CODES, FULL_MATCH_MIN_RATIO } from "@/lib/forma";
import { getShooterMixedRows } from "@/lib/shooter-mixed-results";
import { getShooterTeamRows } from "@/lib/shooter-team-results";
import { toIndividualHistoryRow } from "@/lib/shooter-results";

type Props = { params: Promise<{ locale: string; id: string; scope: Scope }> };

// Jedan upit po renderu: generateMetadata i stranica dele rezultat (React cache traje jedan request).
const getShooter = cache((id: number) => db.query.shooters.findFirst({ where: eq(shooters.id, id), with: { club: true } }));

// Prazan niz: ništa se ne prerenderuje u build-u, svaka stranica se renderuje na prvi zahtev
// i kešira (ISR, revalidate gore). Bez ovoga Next ovaj dinamički segment renderuje na svaki zahtev.
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await pageParams(params);
  const [shooter, locale] = await Promise.all([
    // Nenumerički id (npr. /strelci/abc) ide pravo na "nije pronađen" umesto greške u upitu.
    /^\d{1,9}$/.test(id) ? getShooter(parseInt(id)) : undefined,
    getLocale(),
  ]);
  const alternates = buildAlternates(locale, "srb", `/strelci/${id}`);
  if (!shooter) {
    const t = await getTranslations("shooters.profile");
    // Status ostaje 200 (loading.tsx počne streaming pre notFound()), pa noindex sprečava soft-404 u pretrazi.
    return { title: t("notFound"), alternates, robots: { index: false } };
  }
  return { title: `${shooter.lastName} ${shooter.firstName}`, alternates };
}

export default async function ShooterPage({ params }: Props) {
  const { id } = await pageParams(params);
  const locale = await getLocale();
  const t = await getTranslations("shooters");
  const tProfile = await getTranslations("shooters.profile");

  const shooterId = parseInt(id);
  if (!/^\d{1,9}$/.test(id)) notFound();

  const [shooter, shooterResults, cacheRows, mixedRows, teamRows] = await Promise.all([
    getShooter(shooterId),
    db
      .select({
        id: results.id,
        category: results.category,
        qualTotal: results.qualTotal,
        qualRank: results.qualRank,
        qualInners: results.qualInners,
        qualified: results.qualified,
        elimTotal: results.elimTotal,
        elimRank: results.elimRank,
        elimRound: results.elimRound,
        elimDetail: results.elimDetail,
        finalTotal: results.finalTotal,
        finalRank: results.finalRank,
        qualDetail: results.qualDetail,
        finalDetail: results.finalDetail,
        source: results.source,
      remarkDetails: results.remarkDetails,
        competitionId: competitions.id,
        competitionName: competitions.name,
        eventName: competitionEvents.name,
        competitionDate: sql<string>`coalesce(${competitionEvents.date}, ${competitions.date})`, // memorijal drugog dana ima svoj datum
        competitionDateEnd: competitions.dateEnd,
        competitionLocation: competitions.location,
        competitionCountry: countryNameSql(locale),
        competitionCountryCode2: countries.code2,
        competitionCountryNoc: countries.nocCode,
        competitionLevel: competitions.level,
        competitionEventType: competitions.eventType,
        qualRemark: results.qualRemark,
        competitionEventId: results.competitionEventId,
        disciplineCode: disciplines.code,
        disciplineId: disciplines.id,
        maxQualScore: disciplines.maxQualScore,
      })
      .from(results)
      .innerJoin(competitions, eq(results.competitionId, competitions.id))
      .leftJoin(competitionEvents, eq(results.competitionEventId, competitionEvents.id))
      .leftJoin(countries, eq(competitions.countryId, countries.id))
      .innerJoin(disciplines, eq(results.disciplineId, disciplines.id))
      .where(eq(results.shooterId, shooterId))
      .orderBy(asc(competitions.date)),
    db
      .select({
        disciplineCode: shooterFormaCache.disciplineCode,
        forma:          shooterFormaCache.forma,
        trend:          shooterFormaCache.trend,
        level:          shooterFormaCache.level,
        reliability:    shooterFormaCache.reliability,
        peakProximity:  shooterFormaCache.peakProximity,
        consistency:    shooterFormaCache.consistency,
        momentum:       shooterFormaCache.momentum,
        sampleSize:     shooterFormaCache.sampleSize,
        lowConfidence:  shooterFormaCache.lowConfidence,
        peakCareer:     shooterFormaCache.peakCareer,
        recent3Career:  shooterFormaCache.recent3Career,
        seasonAvg:      shooterFormaCache.seasonAvg,
        prevSeasonAvg:  shooterFormaCache.prevSeasonAvg,
        improvement:    shooterFormaCache.improvement,
        seasonCount:    shooterFormaCache.seasonCount,
        careerCount:    shooterFormaCache.careerCount,
      })
      .from(shooterFormaCache)
      .where(eq(shooterFormaCache.shooterId, shooterId)),
    getShooterMixedRows(shooterId),
    getShooterTeamRows(shooterId),
  ]);
  if (!shooter) notFound();

  const initials = `${shooter.firstName[0]}${shooter.lastName[0]}`;

  // ── Quick stats ──────────────────────────────────────────────────────────────
  // Redovi istorije (pojedinačni, ESC Solo, mešoviti tim, klupska ekipa) — za link "svi rezultati".
  const totalAppearances = shooterResults.length + mixedRows.length + teamRows.length;
  // Statistika "Nastupi" = samo nastupi koji ulaze u formu (bez Solo, mix, ležećeg, 300m…).
  const formaAppearances = countFormaAppearances(
    shooterResults.map((r) => ({ disciplineCode: r.disciplineCode, date: r.competitionDate, qualTotal: r.qualTotal, qualRemark: r.qualRemark, maxQualScore: r.maxQualScore })),
  );
  // ESC Solo (pogoci) se ne meša sa ISSF finalima ni sa najboljim skorom.
  const finalesCount = shooterResults.filter((r) => r.finalRank != null && !isEscSoloCode(r.disciplineCode)).length;

  // Peak samo iz forma (olimpijskih) disciplina — ležeći, 300m, standard i Solo ne ulaze.
  const peakResult = shooterResults
    .filter((r) => r.qualTotal != null && FORMA_DISCIPLINE_CODES.includes(r.disciplineCode))
    .reduce<{ score: number; code: string } | null>((best, r) => {
      const s = parseFloat(r.qualTotal!);
      return !best || s > best.score ? { score: s, code: r.disciplineCode } : best;
    }, null);

  // Istorija: pojedinačni + mešoviti redovi, hronološki (tabela sama okreće na najnovije).
  const historyRows = [...shooterResults.map(toIndividualHistoryRow), ...mixedRows, ...teamRows]
    .sort((a, b) => (a.competitionDate === b.competitionDate ? a.competitionId - b.competitionId : a.competitionDate < b.competitionDate ? -1 : 1));
  const activeSince = historyRows.length > 0 ? new Date(historyRows[0].competitionDate).getFullYear() : null;
  const recentCompetitionIds = new Set(
    [...historyRows].reverse().map((result) => result.competitionId).filter((id, index, ids) => ids.indexOf(id) === index).slice(0, 5),
  );
  const recentResults = historyRows.filter((result) => recentCompetitionIds.has(result.competitionId));

  // Trenutna uzrasna kategorija — uvek iz godine rođenja (ISSF standard), nezavisno
  // od kategorije zabeleženih rezultata (koja je istorijska, po konkretnom takmičenju).
  const birthYear = shooter.birthDate
    ? new Date(shooter.birthDate).getFullYear()
    : shooter.birthYear;
  const currentCategory = birthYear ? computeAgeCategoryFromBirthYear(birthYear) : null;

  // ── Chart data ───────────────────────────────────────────────────────────────
  // Isti filter kao forma (forma-query): bez nula i DNF/DNS/DSQ — tačke odgovaraju liniji forme.
  const isFormaResult = (r: (typeof shooterResults)[number]) =>
    FORMA_DISCIPLINE_CODES.includes(r.disciplineCode) &&
    r.qualTotal != null && parseFloat(r.qualTotal) > 0 && !INVALID_REMARKS.includes(r.qualRemark ?? "") &&
    parseFloat(r.qualTotal) >= parseFloat(r.maxQualScore) * FULL_MATCH_MIN_RATIO;
  const chartPoints: ChartPoint[] = shooterResults
    .filter(isFormaResult)
    .map((r) => ({
      date: r.competitionDate,
      score: parseFloat(r.qualTotal!),
      discipline: r.disciplineCode,
      competitionId: r.competitionId,
      competitionEventId: r.competitionEventId,
      competitionName: r.eventName ? `${r.competitionName} — ${localizeMatchName(r.eventName, locale)}` : r.competitionName,
      location: r.competitionLocation,
      countryCode2: r.competitionCountryCode2,
      nocCode: r.competitionCountryNoc,
      level: r.competitionLevel,
      eventType: r.competitionEventType,
      category: r.category,
    }));

  // Build discipline list from join data — avoids a separate query and uses correct DB values
  const chartDisciplines = (() => {
    const seen = new Map<string, number>();
    for (const r of shooterResults) {
      if (isFormaResult(r) && !seen.has(r.disciplineCode)) {
        seen.set(r.disciplineCode, parseFloat(r.maxQualScore));
      }
    }
    return Array.from(seen.entries()).map(([code, maxScore]) => ({ code, maxScore }));
  })();

  // ── Forma scores per discipline — from pre-computed cache ────────────────────
  const formaScores: Record<string, FormaScore | null> = Object.fromEntries(
    cacheRows.map((r) => {
      if (r.forma == null || r.level == null) return [r.disciplineCode, null];
      return [r.disciplineCode, {
        score:         Number(r.forma),
        trend:         r.trend ?? undefined,
        level:         Number(r.level),
        reliability:   r.reliability   != null ? Number(r.reliability)   : undefined,
        peakProximity: r.peakProximity != null ? Number(r.peakProximity) : undefined,
        consistency:   r.consistency   != null ? Number(r.consistency)   : undefined,
        momentum:      r.momentum      != null ? Number(r.momentum)      : undefined,
        sampleSize:    r.sampleSize,
        lowConfidence: r.lowConfidence,
      } as FormaScore];
    })
  );

  const showChart = chartPoints.length >= 2;
  const today = new Date().toISOString().slice(0, 10);

  // ── Career stats per discipline — from cache ──────────────────────────────────
  const DISC_NAMES: Record<string, { sr: string; en: string }> = {
    ARM:  { sr: "10m vazdušna puška · M",         en: "10m Air Rifle · Men" },
    ARW:  { sr: "10m vazdušna puška · Ž",         en: "10m Air Rifle · Women" },
    APM:  { sr: "10m vazdušni pištolj · M",        en: "10m Air Pistol · Men" },
    APW:  { sr: "10m vazdušni pištolj · Ž",        en: "10m Air Pistol · Women" },
    ARMT: { sr: "10m vazdušna puška · Mešoviti tim", en: "10m Air Rifle · Mixed Team" },
    APMT: { sr: "10m vazdušni pištolj · Mešoviti tim", en: "10m Air Pistol · Mixed Team" },
  };

  const cacheByCode = new Map(cacheRows.map((r) => [r.disciplineCode, r]));
  // Best-3 tekuće godine (ne karijere) — iz istih tačaka kao grafik.
  const currentYear = today.slice(0, 4);
  const best3Year = (code: string) => {
    const top = chartPoints
      .filter((p) => p.discipline === code && p.date.startsWith(currentYear))
      .map((p) => p.score)
      .sort((a, b) => b - a)
      .slice(0, 3);
    return top.length ? Math.round((top.reduce((a, b) => a + b, 0) / top.length) * 10) / 10 : null;
  };
  // Keep only disciplines that actually have results, in the same order
  const careerStats: CareerStat[] = chartDisciplines.flatMap(({ code }) => {
    const cache = cacheByCode.get(code);
    if (!cache) return [];
    return [{
      code,
      name: DISC_NAMES[code]?.[locale as "sr" | "en"] ?? DISC_NAMES[code]?.sr ?? code,
      careerCount: cache.careerCount,
      forma: cache.forma != null ? Number(cache.forma) : null,
      peak: cache.peakCareer != null ? Number(cache.peakCareer) : null,
      best3: best3Year(code),
      recent3: cache.recent3Career != null ? Number(cache.recent3Career) : null,
      season: cache.seasonAvg != null ? Number(cache.seasonAvg) : null,
      seasonCount: cache.seasonCount,
      improvement: cache.improvement != null ? Number(cache.improvement) : null,
      prevSeason: cache.prevSeasonAvg != null ? Number(cache.prevSeasonAvg) : null,
      trend: cache.trend as CareerStat["trend"],
    }];
  });

  // ── Country info ─────────────────────────────────────────────────────────────
  const displayedNoc = displayNoc(shooter.nationality);
  const nocEntry = displayedNoc
    ? NOC_LIST.find((n) => n.noc === displayedNoc)
    : null;

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-10">
      {/* Breadcrumb */}
      <nav className="flex items-center gap-2 text-xs text-[var(--muted)] mb-8">
        <ScopedLink href="/strelci" className="hover:text-[var(--ink)] transition-colors">
          {t("title")}
        </ScopedLink>
        <span className="text-[var(--subtle)]">/</span>
        <span className="text-[var(--ink)] font-medium">
          {shooter.lastName} {shooter.firstName}
        </span>
      </nav>

      {/* ── Hero ────────────────────────────────────────────────────────────── */}
      <div className="flex items-start gap-4 sm:gap-6 mb-5 pb-5 border-b border-[var(--border)]">
        {/* Avatar */}
        <div
          className="shrink-0"
        >
          {shooter.avatarUrl ? (
            <ShooterAvatarLightbox
              src={shooter.avatarUrl}
              alt={`${shooter.firstName} ${shooter.lastName}`}
            />
          ) : (
            <div
              className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl flex items-center justify-center font-[family-name:var(--font-barlow-condensed)] font-extrabold text-3xl text-white ring-1 ring-[var(--border)]"
              style={{ background: "var(--brand-primary)" }}
            >
              {initials}
            </div>
          )}
        </div>

        {/* Identity + stats */}
        <div className="flex-1 min-w-0 pt-1 flex items-start gap-4">
          <div className="flex-1 min-w-0">
            <h1
              data-vt="shooter-name"
              className="font-[family-name:var(--font-barlow-condensed)] font-extrabold uppercase text-[var(--ink)] leading-none mb-3 break-words"
              style={{ fontSize: "clamp(1.75rem, 5vw, 2.75rem)", letterSpacing: "-0.02em", viewTransitionName: "shooter-name" }}
            >
              {shooter.lastName}{" "}
              <span className="font-medium">{shooter.firstName}</span>
            </h1>

            {/* Compact meta */}
            <dl className="mt-2 flex max-w-full flex-wrap items-baseline gap-x-3 gap-y-1">
              {nocEntry && (
                <div className="flex min-w-0 items-center gap-1 text-sm">
                  <dt className="sr-only">{tProfile("nationality")}</dt>
                  <dd>
                    <ScopedLink
                      href={`/strelci?zemlja=${encodeURIComponent(displayedNoc!)}`}
                      className="flex items-center gap-1 text-[var(--ink)] transition-colors hover:text-[var(--brand-primary)]"
                    >
                    {nocEntry.alpha2 && (
                      <span className={`fi fi-${nocEntry.alpha2.toLowerCase()} shrink-0`} style={{ fontSize: "0.9em", borderRadius: 2 }} aria-hidden="true" />
                    )}
                    {displayedNoc}
                    </ScopedLink>
                  </dd>
                </div>
              )}
              {shooter.apparatus && (
                <div className="flex min-w-0 items-baseline gap-1 text-sm">
                  <dt className="text-[var(--subtle)] shrink-0">{tProfile("discipline")}:</dt>
                  <dd className="min-w-0 text-[var(--ink)]">
                    {shooter.apparatus === "rifle" || shooter.apparatus === "pistol" ? (
                      <ScopedLink
                        href={`/strelci?aparat=${shooter.apparatus}`}
                        className="transition-colors hover:text-[var(--brand-primary)]"
                      >
                        {shooter.apparatus === "rifle" ? t("aparatRifle") : t("aparatPistol")}
                      </ScopedLink>
                    ) : tProfile("bothApparatus")}
                  </dd>
                </div>
              )}
              {(shooter.birthDate || shooter.birthYear) && (
                <div className="flex min-w-0 items-baseline gap-1 text-sm">
                  <dt className="text-[var(--subtle)] shrink-0">{tProfile("birthYear")}:</dt>
                  <dd className="min-w-0 text-[var(--ink)]">
                    {shooter.birthDate
                      ? <><span className="sm:hidden">{new Date(shooter.birthDate).getFullYear()}</span><span className="hidden sm:inline">{`${new Date(shooter.birthDate).getFullYear()} (${shooter.birthDate.split("-").reverse().join(".")})`}</span></>
                      : shooter.birthYear}
                  </dd>
                </div>
              )}
              {currentCategory && (
                <div className="flex min-w-0 items-baseline gap-1 text-sm">
                  <dt className="text-[var(--subtle)] shrink-0">{locale === "en" ? "Category" : "Kategorija"}:</dt>
                  <dd className="min-w-0 text-[var(--ink)]">{categoryLabel(currentCategory, locale)}</dd>
                </div>
              )}
            </dl>
          </div>

          {/* Quick stats 2×2 — right of name */}
          {totalAppearances > 0 && (
            <div className="grid grid-cols-2 gap-px bg-[var(--border)] rounded-lg overflow-hidden border border-[var(--border)] shrink-0 hidden sm:grid">
              <div className="bg-[var(--bg)] px-3 py-2">
                <p className="text-[0.6rem] font-semibold uppercase tracking-wider text-[var(--subtle)] font-[family-name:var(--font-barlow-condensed)]">
                  {tProfile("statAppearances")}
                </p>
                <p className="font-[family-name:var(--font-jetbrains-mono)] font-semibold text-2xl leading-none tabular-nums text-[var(--ink)] mt-0.5">
                  {formaAppearances > 0 ? formaAppearances : <span className="text-[var(--subtle)]">—</span>}
                </p>
              </div>
              <div className="bg-[var(--bg)] px-3 py-2">
                <p className="text-[0.6rem] font-semibold uppercase tracking-wider text-[var(--subtle)] font-[family-name:var(--font-barlow-condensed)]">
                  {tProfile("statFinales")}
                </p>
                <p className="font-[family-name:var(--font-jetbrains-mono)] font-semibold text-2xl leading-none tabular-nums text-[var(--ink)] mt-0.5">
                  {finalesCount > 0 ? finalesCount : <span className="text-[var(--subtle)]">—</span>}
                </p>
              </div>
              <div className="bg-[var(--bg)] px-3 py-2">
                <p className="text-[0.6rem] font-semibold uppercase tracking-wider text-[var(--subtle)] font-[family-name:var(--font-barlow-condensed)]">
                  {tProfile("statPeak")}
                </p>
                <p className="font-[family-name:var(--font-jetbrains-mono)] font-semibold text-2xl leading-none tabular-nums text-[var(--ink)] mt-0.5">
                  {peakResult ? (
                    <>
                      {peakResult.score % 1 !== 0 ? peakResult.score.toFixed(1) : peakResult.score}
                      <span className="ml-1 text-[0.6rem] text-[var(--subtle)]">{peakResult.code}</span>
                    </>
                  ) : "—"}
                </p>
              </div>
              <div className="bg-[var(--bg)] px-3 py-2">
                <p className="text-[0.6rem] font-semibold uppercase tracking-wider text-[var(--subtle)] font-[family-name:var(--font-barlow-condensed)]">
                  {tProfile("statActiveSince")}
                </p>
                <p className="font-[family-name:var(--font-jetbrains-mono)] font-semibold text-2xl leading-none tabular-nums text-[var(--ink)] mt-0.5">
                  {activeSince ?? "—"}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ── Forma chart ───────────────────────────────────────────────────────── */}
      {showChart && (
        <div className="mb-10">
          <FormaScoreHeading locale={locale} />

          <FormaChart
            points={chartPoints}
            disciplines={chartDisciplines}
            formaScores={formaScores}
            locale={locale}
            noDataLabel={tProfile("noChartData")}
            today={today}
          />
        </div>
      )}

      {/* ── Career stats ──────────────────────────────────────────────────────── */}
      {careerStats.length > 0 && (
        <div className="mb-10">
          <h2 className="font-[family-name:var(--font-barlow-condensed)] font-bold text-xl uppercase tracking-tight text-[var(--ink)] mb-4">
            {tProfile("statsCareer")}
          </h2>

          <CareerStats stats={careerStats} locale={locale} year={Number(currentYear)} />
        </div>
      )}

      {/* ── Results history ───────────────────────────────────────────────────── */}
      <div className="mb-10">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="font-[family-name:var(--font-barlow-condensed)] font-bold text-xl uppercase tracking-tight text-[var(--ink)]">
            {tProfile("recentResults")}
          </h2>
        </div>

        {recentResults.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-16 text-center">
            <p className="mx-auto text-sm text-[var(--muted)]">{tProfile("noResults")}</p>
          </div>
        ) : (
          <ResultsHistoryTable
            results={recentResults}
            allLabel={tProfile("allDisciplines")}
            locale={locale}
          />
        )}
        {recentResults.length > 0 && (
          <ScopedLink href={`/strelci/${shooterId}/rezultati`} className="mt-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--brand-primary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]">
            {tProfile("viewAllResults", { count: totalAppearances })}
            <ArrowRight size={16} aria-hidden="true" />
          </ScopedLink>
        )}
      </div>

      <RelatedNewsSection type="shooter" refId={shooterId} locale={locale} />
    </div>
  );
}

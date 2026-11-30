import { ScopedLink } from "../../../components/ScopedLink";
import { ShooterAvatar } from "@/components/result-display/ShooterAvatar";
import { ChevronDown } from "lucide-react";
import { Disclosure } from "../../olimpijske-igre/Disclosure";
import { NOC_LIST, displayNoc } from "@shootermarkt/db/noc-list";
import {
  COMPETITION_AWARD_RULES,
  formatCompetitionAwardDate,
  type CompetitionAwardType,
  type QualificationAwardCandidate,
} from "@/lib/competition-awards";

type Winners = Record<CompetitionAwardType, QualificationAwardCandidate | null>;

const GROUPS = [
  { id: "rifle", title: { sr: "Puška", en: "Rifle" }, awards: ["rifle_main", "rifle_second"] },
  { id: "pistol", title: { sr: "Pištolj", en: "Pistol" }, awards: ["pistol_main", "pistol_second"] },
] as const;

const COPY = {
  sr: {
    title: "Sponzorske nagrade",
    basis: "Kvalifikacioni rezultati izabranog dana:",
    main: "Glavna nagrada",
    second: "Druga nagrada",
    pending: "Dobitnik još nije potvrđen",
  },
  en: {
    title: "Sponsor awards",
    basis: "Qualification results for the selected day:",
    main: "Main prize",
    second: "Second prize",
    pending: "Winner not confirmed yet",
  },
} as const;

const AWARD_LABELS = {
  rifle_main: { sr: "Walther vazdušna puška · LG500 Expert", en: "Walther air rifle · LG500 Expert" },
  rifle_second: { sr: "Meyer oprema za pušku", en: "Meyer rifle equipment" },
  pistol_main: { sr: "Walther vazdušni pištolj · LP500 Blue Angel", en: "Walther air pistol · LP500 Blue Angel" },
  pistol_second: { sr: "Smart Grip rukohvat za pištolj", en: "Smart Grip pistol grip" },
} as const;

export function CompetitionAwardsSection({ winners, locale, awardDate }: { winners: Winners; locale: string; awardDate: string }) {
  const language = locale === "en" ? "en" : "sr";
  const text = COPY[language];

  return (
    <section className="mb-10" aria-labelledby="competition-awards-title">
      <Disclosure
        defaultOpen
        summaryClassName="mb-4 border-b border-[var(--border)] pb-3"
        summary={(
          <span className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <span className="flex items-center gap-2">
              <ChevronDown
                size={18}
                aria-hidden="true"
                className="shrink-0 text-[var(--muted)] transition-transform duration-200 group-data-[open=true]:rotate-180"
              />
              <span
                id="competition-awards-title"
                role="heading"
                aria-level={2}
                className="font-[family-name:var(--font-barlow-condensed)] text-2xl font-bold uppercase text-[var(--ink)]"
                style={{ letterSpacing: "-0.02em" }}
              >
                {text.title}
              </span>
            </span>
            <span className="text-sm text-[var(--muted)]">
              {text.basis} {formatCompetitionAwardDate(awardDate, language)}
            </span>
          </span>
        )}
      >
        <div className="grid gap-4 md:grid-cols-2">
          {GROUPS.map((group) => (
            <div key={group.id} className="overflow-hidden rounded-xl border border-[var(--border)]">
              <h3 className="bg-[var(--surface-2)] px-4 py-2.5 font-[family-name:var(--font-barlow-condensed)] text-lg font-bold uppercase text-[var(--ink)]">
                {group.title[language]}
              </h3>
              <ul className="divide-y divide-[var(--border)]">
                {group.awards.map((awardType) => {
                  const type: CompetitionAwardType = awardType;
                  const rule = COMPETITION_AWARD_RULES[type];
                  const winner = winners[type];
                  const isMain = rule.tier === "main";
                  const nationality = winner?.nationality ? displayNoc(winner.nationality) : null;
                  const alpha2 = nationality ? NOC_LIST.find((entry) => entry.noc === nationality)?.alpha2 : null;

                  return (
                    <li key={type} className="px-4 py-3.5">
                      <div className="mb-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
                        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                          {isMain ? text.main : text.second}
                        </p>
                        <p className="min-w-0 text-right text-sm font-bold text-[var(--brand-primary)]">{AWARD_LABELS[type][language]}</p>
                      </div>
                      {winner ? (
                        <div className="flex min-w-0 items-center gap-3">
                          <ShooterAvatar
                            firstName={winner.firstName}
                            lastName={winner.lastName}
                            avatarUrl={winner.avatarUrl}
                            size="md"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 items-center gap-2">
                              <ScopedLink
                                href={`/strelci/${winner.shooterId}`}
                                className="min-w-0 flex-1 break-words font-semibold text-[var(--ink)] transition-colors hover:text-[var(--brand-primary)]"
                              >
                                {winner.lastName} {winner.firstName}
                              </ScopedLink>
                            </div>
                            <div className="flex min-w-0 items-center gap-1.5">
                              <p className="min-w-0 truncate text-sm text-[var(--muted)]">
                                {[winner.clubName, winner.disciplineCode].filter(Boolean).join(" · ")}
                              </p>
                              {nationality && (
                                <span
                                  className="shrink-0 flex items-center gap-1 font-[family-name:var(--font-jetbrains-mono)] text-[0.65rem] font-semibold px-1.5 py-0.5 rounded bg-[var(--surface-2)] text-[var(--ink)]"
                                >
                                  {alpha2 && (
                                    <span
                                      className={`fi fi-${alpha2.toLowerCase()}`}
                                      style={{ width: "14px", height: "10px", borderRadius: "1px", display: "inline-block", flexShrink: 0 }}
                                      aria-hidden="true"
                                    />
                                  )}
                                  {nationality}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="ml-auto shrink-0 text-right">
                            <p className="font-[family-name:var(--font-jetbrains-mono)] text-base font-semibold tabular-nums text-[var(--ink)]">
                              {winner.qualTotal}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="py-1 text-sm text-[var(--muted)]">{text.pending}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </Disclosure>
    </section>
  );
}

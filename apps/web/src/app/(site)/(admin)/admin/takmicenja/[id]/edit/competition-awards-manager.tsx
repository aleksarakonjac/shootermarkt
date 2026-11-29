"use client";

import { useState } from "react";
import {
  COMPETITION_AWARD_RULES,
  COMPETITION_AWARD_TYPES,
  formatCompetitionAwardDate,
  type CompetitionAwardOverview,
} from "@/lib/competition-awards";

const GROUP_LABELS = {
  rifle: "Puška",
  pistol: "Pištolj",
} as const;

const mainTypeFor: Record<"rifle_second" | "pistol_second", "rifle_main" | "pistol_main"> = {
  rifle_second: "rifle_main",
  pistol_second: "pistol_main",
};

export function CompetitionAwardsManager({ competitionId, awardDate, initialData }: { competitionId: number; awardDate: string; initialData: CompetitionAwardOverview }) {
  const url = `/api/admin/competitions/${competitionId}/awards`;
  const [data, setData] = useState(initialData);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(url);
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Nije moguće učitati predloge za nagrade");
      setData(json);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }

  async function send(method: "POST" | "DELETE", body: object) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Izmena nagrade nije uspela");
      setNotice(method === "POST" ? "Dobitnik je potvrđen." : "Odobrenje je poništeno.");
      await load();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : String(sendError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-[var(--border)] p-5" aria-labelledby="competition-awards-admin-title">
      <h2 id="competition-awards-admin-title" className="mb-1 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
        Predlozi sponzorskih nagrada
      </h2>
      <p className="mb-4 max-w-2xl text-xs leading-relaxed text-[var(--muted)]">
        Sistem rangira samo rezultate kvalifikacija izabranog dana ({formatCompetitionAwardDate(awardDate, "sr")}). Glavnu nagradu dobija najbolji rezultat u grupi, a drugu najbolji
        rezultat suprotnog pola od potvrđenog dobitnika glavne nagrade. Ništa se ne objavljuje dok ne potvrdiš dobitnika.
      </p>

      {error && (
        <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
          <button type="button" onClick={() => void load()} className="ml-2 font-semibold underline underline-offset-2">
            Pokušaj ponovo
          </button>
        </div>
      )}
      {notice && <p className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)]" role="status">{notice}</p>}
      {loading && <p className="text-sm text-[var(--muted)]">Učitavam kvalifikacione rezultate…</p>}

      {data && (
        <div className="grid gap-5 lg:grid-cols-2">
          {(["rifle", "pistol"] as const).map((group) => (
            <div key={group} className="min-w-0">
              <h3 className="mb-2 font-[family-name:var(--font-barlow-condensed)] text-lg font-bold uppercase text-[var(--ink)]">
                {GROUP_LABELS[group]}
              </h3>
              <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                {COMPETITION_AWARD_TYPES
                  .filter((type) => COMPETITION_AWARD_RULES[type].group === group)
                  .map((type) => {
                    const recommendation = data.recommendations[type];
                    const approved = recommendation.candidates.find(
                      (candidate) => candidate.resultId === recommendation.approvedResultId,
                    );
                    const isStale = recommendation.approvedResultId != null && !recommendation.approvedIsCurrent;
                    const mainType = type === "rifle_second" || type === "pistol_second" ? mainTypeFor[type] : null;
                    const mainApproved = mainType ? data.recommendations[mainType].approvedIsCurrent : true;

                    return (
                      <div key={type} className="p-3.5">
                        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                            {COMPETITION_AWARD_RULES[type].tier === "main" ? "Glavna nagrada" : "Druga nagrada"}
                          </p>
                          <p className="text-sm font-bold text-[var(--brand-primary)]">{COMPETITION_AWARD_RULES[type].label}</p>
                        </div>

                        {approved && recommendation.approvedIsCurrent && (
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--surface-2)] px-2.5 py-2 text-sm">
                            <span className="font-semibold text-[var(--ink)]">
                              Odobreno: {approved.lastName} {approved.firstName} · {approved.qualTotal}
                            </span>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void send("DELETE", { awardType: type })}
                              className="text-xs font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-[var(--brand-primary)] disabled:opacity-50"
                            >
                              Poništi
                            </button>
                          </div>
                        )}
                        {isStale && (
                          <p className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-900" role="status">
                            Ranije odobrenje više nije među najboljim kvalifikacionim rezultatima. Proveri novi predlog.
                          </p>
                        )}
                        {recommendation.waitingForMainApproval && (
                          <p className="mb-2 text-xs text-[var(--muted)]">
                            Potvrdi glavnu nagradu da bi sistem odredio suprotni pol za ovu nagradu.
                          </p>
                        )}
                        {recommendation.candidates.length === 0 ? (
                          <p className="text-sm text-[var(--muted)]">
                            {recommendation.waitingForMainApproval
                              ? "Odredi dobitnika glavne nagrade da bi se znalo koji pol ulazi u drugu nagradu."
                              : "Nema važećeg rezultata iz kvalifikacija."}
                          </p>
                        ) : (
                          <ul className="space-y-1.5">
                            {recommendation.candidates.map((candidate) => {
                              const alreadyApproved = recommendation.approvedIsCurrent
                                && recommendation.approvedResultId === candidate.resultId;
                              return (
                                <li key={candidate.resultId} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-[var(--border)] px-2.5 py-2">
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-sm font-semibold text-[var(--ink)]">
                                      {candidate.lastName} {candidate.firstName}
                                    </p>
                                    <p className="text-xs text-[var(--muted)]">
                                      {candidate.disciplineCode} · {candidate.category}
                                      {candidate.qualRank == null ? "" : ` · Q${candidate.qualRank}`}
                                    </p>
                                  </div>
                                  <span className="font-[family-name:var(--font-jetbrains-mono)] text-sm font-semibold tabular-nums text-[var(--ink)]">
                                    {candidate.qualTotal}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={busy || alreadyApproved || !mainApproved}
                                    onClick={() => void send("POST", { awardType: type, resultId: candidate.resultId })}
                                    className="min-h-9 rounded-md bg-[var(--brand-primary)] px-3 text-xs font-semibold text-white transition-colors hover:bg-[var(--brand-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                                  >
                                    {alreadyApproved ? "Odobreno" : "Potvrdi"}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

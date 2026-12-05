"use client";

import { useEffect, useState } from "react";
import type { Shot, ShotStage } from "@shootermarkt/db/schema";
import { groupStats, targetSpecFor } from "@/lib/target";
import { TargetPlot } from "./TargetPlot";

type Stage = { stage: ShotStage; shots: Shot[] };

const STAGE_LABEL: Record<ShotStage, { sr: string; en: string }> = {
  elim: { sr: "Eliminacije", en: "Eliminations" },
  qual: { sr: "Kvalifikacije", en: "Qualification" },
  final: { sr: "Finale", en: "Final" },
};

const BTN = "rounded px-2 py-0.5 text-xs font-semibold tabular-nums transition-colors";
const btnClass = (on: boolean) => `${BTN} ${on ? "bg-[var(--ink)] text-[var(--bg)]" : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"}`;

/** Pomak srednje tačke pogotka od centra, npr. "0.4 mm levo · 1.2 mm gore". */
function offsetText(x: number, y: number, en: boolean): string {
  const part = (v: number, neg: string, pos: string) => (Math.abs(v) < 0.05 ? null : `${Math.abs(v).toFixed(1)} mm ${v < 0 ? neg : pos}`);
  const parts = [part(x, en ? "left" : "levo", en ? "right" : "desno"), part(y, en ? "low" : "dole", en ? "high" : "gore")].filter(Boolean);
  return parts.length ? parts.join(" · ") : en ? "centered" : "u centru";
}

/** Meta sa pogocima rezultata; učitava se pri otvaranju detalja. Ništa ne prikazuje kad pogodaka nema. */
export function ResultShots({ resultId, disciplineCode, decimals, locale }: { resultId: number; disciplineCode: string; decimals: boolean; locale: string }) {
  const en = locale === "en";
  const drawable = targetSpecFor(disciplineCode) != null;
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [stageIdx, setStageIdx] = useState(0);
  const [series, setSeries] = useState<number | null>(null);

  useEffect(() => {
    if (!drawable) return;
    let alive = true;
    fetch(`/api/results/${resultId}/shots`)
      .then((r) => (r.ok ? r.json() : { stages: [] }))
      .then((d: { stages: Stage[] }) => {
        if (!alive) return;
        setStages(d.stages);
        // Podrazumevano kvalifikacija, ako postoji.
        setStageIdx(Math.max(0, d.stages.findIndex((s) => s.stage === "qual")));
      })
      .catch(() => alive && setStages([]));
    return () => { alive = false; };
  }, [resultId, drawable]);

  if (!drawable || !stages?.length) return null;
  const current = stages[Math.min(stageIdx, stages.length - 1)];
  const groups = [...new Set(current.shots.map((s) => s.g))];
  const shown = series == null ? current.shots : current.shots.filter((s) => s.g === series);
  const stats = groupStats(shown);

  return (
    <div className="border-t border-[var(--border)] pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {stages.length > 1 && stages.map((s, i) => (
          <button key={s.stage} type="button" className={btnClass(i === stageIdx)} aria-pressed={i === stageIdx}
            onClick={() => { setStageIdx(i); setSeries(null); }}>
            {STAGE_LABEL[s.stage][en ? "en" : "sr"]}
          </button>
        ))}
        {stages.length > 1 && <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden />}
        <button type="button" className={btnClass(series == null)} aria-pressed={series == null} onClick={() => setSeries(null)}>
          {en ? "All" : "Ceo meč"}
        </button>
        {groups.length > 1 && groups.map((g, i) => (
          <button key={g} type="button" className={btnClass(series === g)} aria-pressed={series === g} onClick={() => setSeries(g)}
            aria-label={`${en ? "Series" : "Serija"} ${i + 1}`}>
            {i + 1}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-6">
        <TargetPlot shots={shown} disciplineCode={disciplineCode} decimals={decimals || current.stage === "final"} showGroup
          label={`${en ? "Target" : "Meta"}: ${shown.length} ${en ? "shots" : "pogodaka"}`} />
        {stats && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
            <dt>{en ? "Group centre" : "Srednja tačka"}</dt>
            <dd className="font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--ink)]">{offsetText(stats.mpi.x, stats.mpi.y, en)}</dd>
            <dt>{en ? "Group size" : "Grupa"}</dt>
            <dd className="font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--ink)]">{stats.groupMm.toFixed(1)} mm</dd>
          </dl>
        )}
      </div>
    </div>
  );
}

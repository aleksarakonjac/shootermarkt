"use client";

import { useEffect, useState } from "react";
import { Target } from "lucide-react";
import type { Shot, ShotStage } from "@shootermarkt/db/schema";
import { groupStats, targetSpecFor } from "@/lib/target";
import { TargetPlot } from "./TargetPlot";

type Stage = { stage: ShotStage; shots: Shot[]; live?: boolean };

const STAGE_LABEL: Record<ShotStage, { sr: string; en: string }> = {
  elim: { sr: "Eliminacije", en: "Eliminations" },
  qual: { sr: "Kvalifikacije", en: "Qualification" },
  final: { sr: "Finale", en: "Final" },
};

/** Dok faza traje, meta se osvežava; route pita SIUS samo kad rang lista pokaže nov pogodak. */
const LIVE_REFRESH_MS = 30_000;

const BTN = "rounded px-2 py-0.5 text-xs font-semibold tabular-nums transition-colors";
const btnClass = (on: boolean) => `${BTN} ${on ? "bg-[var(--ink)] text-[var(--bg)]" : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"}`;
const TOGGLE = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-[var(--muted)] ring-1 ring-[var(--border)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]";

/** Pomak srednje tačke pogotka od centra, npr. "0.4 mm levo · 1.2 mm gore". */
function offsetText(x: number, y: number, en: boolean): string {
  const part = (v: number, neg: string, pos: string) => (Math.abs(v) < 0.05 ? null : `${Math.abs(v).toFixed(1)} mm ${v < 0 ? neg : pos}`);
  const parts = [part(x, en ? "left" : "levo", en ? "right" : "desno"), part(y, en ? "low" : "dole", en ? "high" : "gore")].filter(Boolean);
  return parts.length ? parts.join(" · ") : en ? "centered" : "u centru";
}

/**
 * Meta sa pogocima rezultata. `toggle`:
 * - izostavljen → uvek prikazana (detalji strelca);
 * - "show" → dugme sa ikonicom mete je otvara i tek tada učitava (rašireni red na stranici takmičenja);
 * - "hide" → prikazana, dugme je sakriva (profil strelca).
 * Ništa ne prikazuje dok nema pogodaka.
 */
export function ResultShots({ resultId, disciplineCode, decimals, locale, toggle, stage }: {
  resultId: number;
  disciplineCode: string;
  decimals: boolean;
  locale: string;
  toggle?: "show" | "hide";
  /** Faza koju je stranica izabrala (stranica takmičenja): meta prikazuje samo nju, bez izbora faze. Bez toga (profil) nudi izbor. */
  stage?: ShotStage;
}) {
  const en = locale === "en";
  const drawable = targetSpecFor(disciplineCode) != null;
  const [open, setOpen] = useState(toggle !== "show");
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [stageSel, setStageSel] = useState<ShotStage | null>(null);
  const [series, setSeries] = useState<number | null>(null);
  const live = stages?.some((s) => s.live) ?? false;

  useEffect(() => {
    if (!drawable || !open) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch(`/api/results/${resultId}/shots`)
        .then((r) => (r.ok ? r.json() : { stages: [] }))
        .then((d: { stages: Stage[] }) => {
          if (!alive) return;
          setStages(d.stages);
          if (d.stages.some((s) => s.live)) timer = setTimeout(load, LIVE_REFRESH_MS);
        })
        .catch(() => alive && setStages((s) => s ?? []));
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [resultId, drawable, open]);

  if (!drawable) return null;
  const withShots = stages?.filter((s) => s.shots.length > 0 && (!stage || s.stage === stage)) ?? [];
  const toggleButton = toggle && (
    <button type="button" className={TOGGLE} aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      aria-label={open ? (en ? "Hide target" : "Sakrij metu") : (en ? "Show target" : "Prikaži metu")}>
      <Target size={14} aria-hidden />
      {en ? "Target" : "Meta"}
    </button>
  );
  // Dugme "prikaži" se nudi i pre učitavanja; sve ostalo samo kad pogoci postoje.
  if (!open) return toggle === "show" ? <div className="py-2">{toggleButton}</div> : stages?.length ? <div className="py-2">{toggleButton}</div> : null;
  if (withShots.length === 0) {
    // Bez dugmeta (detalji, profil) nema šta da se kaže; posle klika na "Meta" uvek odgovori.
    if (toggle !== "show") return null;
    const note = stages == null ? null : live ? (en ? "No shots yet." : "Još nema pogodaka.") : (en ? "No shots for this result." : "Nema pogodaka za ovaj rezultat.");
    return (
      <div className="flex items-center gap-2 py-2">
        {toggleButton}
        {note && <span className="text-xs italic text-[var(--subtle)]">{note}</span>}
      </div>
    );
  }

  const preferred = stage ?? stageSel ?? "qual";
  const current = withShots.find((s) => s.stage === preferred) ?? withShots[0];
  const groups = [...new Set(current.shots.map((s) => s.g))];
  const seriesShown = series != null && groups.includes(series) ? series : null;
  const shown = seriesShown == null ? current.shots : current.shots.filter((s) => s.g === seriesShown);
  const stats = groupStats(shown);

  return (
    <div className="border-t border-[var(--border)] pt-3" onClick={(e) => e.stopPropagation()}>
      <div className="mb-2 flex flex-wrap items-center gap-1">
        {toggleButton}
        {toggleButton && <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden />}
        {withShots.length > 1 && withShots.map((s) => (
          <button key={s.stage} type="button" className={btnClass(s === current)} aria-pressed={s === current}
            onClick={() => { setStageSel(s.stage); setSeries(null); }}>
            {STAGE_LABEL[s.stage][en ? "en" : "sr"]}
          </button>
        ))}
        {withShots.length > 1 && <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden />}
        <button type="button" className={btnClass(seriesShown == null)} aria-pressed={seriesShown == null} onClick={() => setSeries(null)}>
          {en ? "All" : "Ceo meč"}
        </button>
        {groups.length > 1 && groups.map((g, i) => (
          <button key={g} type="button" className={btnClass(seriesShown === g)} aria-pressed={seriesShown === g} onClick={() => setSeries(g)}
            aria-label={`${en ? "Series" : "Serija"} ${i + 1}`}>
            {i + 1}
          </button>
        ))}
        {live && <span className="ml-1 text-[0.65rem] font-semibold uppercase tracking-wide text-[var(--brand-primary)]">live</span>}
      </div>
      <div className="flex flex-col gap-3">
        <TargetPlot shots={shown} disciplineCode={disciplineCode} decimals={decimals || current.stage === "final"} showGroup fill={!toggle}
          label={`${en ? "Target" : "Meta"}: ${shown.filter((s) => s.x != null).length} ${en ? "shots" : "pogodaka"}`} />
        {stats && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-[var(--muted)]">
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

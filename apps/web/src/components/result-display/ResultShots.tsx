"use client";

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Target, X } from "lucide-react";
import type { Shot, ShotStage } from "@shootermarkt/db/schema";
import { groupStats, shotScore, targetSpecFor, targetsFor } from "@/lib/target";
import { TargetPlot } from "./TargetPlot";
import { hitScoring, POSITION_NAME, seriesGroups, shotScoresDecimal } from "@/lib/shot-series";

/** Hici koji stižu uživo (use-live-results), po rezultatu; dok veza radi, meta se ređe učitava sa servera. */
export const LiveShotsContext = createContext<{ connected: boolean; byResult: ReadonlyMap<number, Shot[]> }>({ connected: false, byResult: new Map() });

type Stage = { stage: ShotStage; shots: Shot[]; live?: boolean };

/** Dopunjava kvalifikacije hicima koji su stigli uživo (samo dok je faza u toku). */
function withLive(stages: Stage[] | null, shots: Shot[] | undefined): Stage[] | null {
  if (!stages || !shots?.length) return stages;
  // Meta otvorena pre prvog hica: server još nema fazu, hici uživo je otvaraju.
  if (!stages.some((s) => s.stage === "qual")) return [...stages, { stage: "qual", shots: [...shots].sort((a, b) => a.n - b.n), live: true }];
  return stages.map((s) => {
    if (s.stage !== "qual" || !s.live) return s;
    const seen = new Set(s.shots.map((x) => x.n));
    const fresh = shots.filter((x) => !seen.has(x.n));
    return fresh.length ? { ...s, shots: [...s.shots, ...fresh].sort((a, b) => a.n - b.n) } : s;
  });
}

const STAGE_LABEL: Record<ShotStage, { sr: string; en: string }> = {
  elim: { sr: "Eliminacije", en: "Eliminations" },
  qual: { sr: "Kvalifikacije", en: "Qualification" },
  final: { sr: "Finale", en: "Final" },
};

/** Dok faza traje, meta se osvežava; route pita SIUS samo kad rang lista pokaže nov pogodak. */
const LIVE_REFRESH_MS = 30_000;
const LIVE_CONNECTED_REFRESH_MS = 120_000;

const VALUE = "font-semibold tabular-nums text-[var(--ink)] font-[family-name:var(--font-jetbrains-mono)]";
const BTN = "rounded-md px-2.5 py-1 text-sm font-semibold tabular-nums transition-colors";
const btnClass = (on: boolean) => `${BTN} ${on ? "bg-[var(--ink)] text-[var(--bg)]" : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"}`;
const TOGGLE = "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-[var(--muted)] ring-1 ring-[var(--border)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--ink)]";

/** Pomak srednje tačke pogotka od centra: strelica (ikonica) + mm, npr. [←] 0.4 mm · [↑] 1.2 mm. */
function Offset({ x, y, en }: { x: number; y: number; en: boolean }) {
  const parts = [
    Math.abs(x) >= 0.05 && { Icon: x < 0 ? ArrowLeft : ArrowRight, v: x, dir: x < 0 ? (en ? "left" : "levo") : (en ? "right" : "desno") },
    Math.abs(y) >= 0.05 && { Icon: y < 0 ? ArrowDown : ArrowUp, v: y, dir: y < 0 ? (en ? "low" : "dole") : (en ? "high" : "gore") },
  ].filter((p): p is NonNullable<typeof p & object> => Boolean(p));
  if (!parts.length) return <>{en ? "centered" : "u centru"}</>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      {parts.map(({ Icon, v, dir }, i) => (
        <span key={i} className="inline-flex items-center gap-1">
          {i > 0 && <span className="mr-1 text-[var(--subtle)]" aria-hidden>·</span>}
          <Icon size={14} strokeWidth={2.25} aria-label={dir} />
          {Math.abs(v).toFixed(1)} mm
        </span>
      ))}
    </span>
  );
}

/** Trajanje otvaranja/zatvaranja mete (ms); mora da prati `duration-200` u Collapse. */
const COLLAPSE_MS = 200;

/** Glatko otvaranje i zatvaranje: uvek se montira zatvoren pa se otvori, pa animira i pri prvom prikazu. */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(open));
    return () => cancelAnimationFrame(id);
  }, [open]);
  return (
    <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`} aria-hidden={!on}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

const FIRE_STAGE = { precision: { sr: "Precizna paljba", en: "Precision" }, rapid: { sr: "Brza paljba", en: "Rapid fire" } } as const;

/**
 * Meta sa pogocima rezultata. `toggle`:
 * - izostavljen → uvek prikazana (detalji strelca);
 * - "show" → dugme sa ikonicom mete je otvara i tek tada učitava (rašireni red na stranici takmičenja);
 * - "hide" → prikazana, dugme je sakriva (profil strelca).
 * Ništa ne prikazuje dok nema pogodaka.
 */
export function ResultShots({ resultId, team, disciplineCode, locale, toggle, stage }: {
  /** Rezultat; za člana miks tima id strelca (po njemu stižu hici uživo). */
  resultId: number;
  team?: { id: number; member: 1 | 2 };
  disciplineCode: string;
  locale: string;
  toggle?: "show" | "hide";
  /** Faza koju je stranica izabrala (stranica takmičenja): meta prikazuje samo nju, bez izbora faze. Bez toga (profil) nudi izbor. */
  stage?: ShotStage;
}) {
  const en = locale === "en";
  const drawable = targetSpecFor(disciplineCode) != null;
  const [open, setOpen] = useState(toggle !== "show");
  const { connected, byResult } = useContext(LiveShotsContext);
  const liveShots = byResult.get(resultId);
  const url = team ? `/api/mixed-results/${team.id}/shots/${team.member}` : `/api/results/${resultId}/shots`;
  const connectedRef = useRef(connected);
  useEffect(() => { connectedRef.current = connected; }, [connected]);
  const [loaded, setStages] = useState<Stage[] | null>(null);
  const stages = useMemo(() => withLive(loaded, liveShots), [loaded, liveShots]);
  const [stageSel, setStageSel] = useState<ShotStage | null>(null);
  const [series, setSeries] = useState<string | null>(null);
  // Izabran pogodak u seriji (dugme) i pogodak pod kursorom na meti; hover ima prednost.
  const [shotSel, setShotSel] = useState<number | null>(null);
  const [hoverN, setHoverN] = useState<number | null>(null);
  // Klik ne fokusira dugme u Safariju i Firefoxu (Mac), pa fokus uvek postavljamo mi (setFocusKey) i posle klika.
  // Strelice rade samo kad je fokus u ovoj komponenti (posle klika na seriju/pogodak), pa ne otimaju skrol stranice
  // i ne pomeraju drugu otvorenu metu. Posle pomeraja fokus prelazi na novo izabrano dugme.
  const rootRef = useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  useEffect(() => {
    if (!focusKey) return;
    rootRef.current?.querySelector<HTMLElement>(`[data-nav="${focusKey}"]`)?.focus({ preventScroll: true });
    setFocusKey(null);
  }, [focusKey]);
  const live = stages?.some((s) => s.live) ?? false;
  // Sadržaj ostaje montiran dok traje animacija zatvaranja.
  const [rendered, setRendered] = useState(open);
  useEffect(() => {
    if (open) { setRendered(true); return; }
    const t = setTimeout(() => setRendered(false), COLLAPSE_MS);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!drawable || !open) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : { stages: [] }))
        .then((d: { stages: Stage[] }) => {
          if (!alive) return;
          setStages(d.stages);
          if (d.stages.some((s) => s.live)) timer = setTimeout(load, connectedRef.current ? LIVE_CONNECTED_REFRESH_MS : LIVE_REFRESH_MS);
          // još bez hitaca dok takmičenje ide uživo: proveri ponovo
          else if (d.stages.length === 0 && connectedRef.current) timer = setTimeout(load, LIVE_REFRESH_MS);
        })
        .catch(() => alive && setStages((s) => s ?? []));
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [url, drawable, open]);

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
  if (!rendered) return toggle === "show" ? <div className="py-2">{toggleButton}</div> : stages?.length ? <div className="py-2">{toggleButton}</div> : null;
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
  const groups = seriesGroups(disciplineCode, current.stage, current.shots, en);
  const seriesGroup = groups.find((g) => g.key === series) ?? null;
  const seriesShown = seriesGroup?.key ?? null;
  const shown = seriesGroup == null ? current.shots : current.shots.filter((s) => seriesGroup.gs.includes(s.g));
  // Natpisi stavova (trostav) iznad svojih dugmadi: uzastopne serije istog stava dele jedan natpis.
  const captions: { position: keyof typeof POSITION_NAME; start: number; span: number }[] = [];
  groups.forEach((g, i) => {
    if (!g.position) return;
    const last = captions[captions.length - 1];
    if (last?.position === g.position && last.start + last.span === i + 2) last.span++;
    else captions.push({ position: g.position, start: i + 2, span: 1 });
  });
  // Sport pištolj: precizna i brza paljba su različite mete; grupa/centar imaju smisla samo na jednoj meti.
  const parts = targetsFor(disciplineCode, current.stage, shown);
  const stats = parts.length === 1 ? groupStats(parts[0].shots, parts[0].spec.caliberMm) : null;
  const activeN = hoverN ?? (shotSel != null && shown.some((s) => s.n === shotSel) ? shotSel : null);
  const active = activeN != null ? shown.find((s) => s.n === activeN) ?? null : null;
  // Izabran pogodak: levo/desno susedni, gore/dole pogodak ispod/iznad u redu od 5 (kao u traci).
  // Izabrana serija bez pogotka: levo/desno susedna serija, dole prvi pogodak; gore iz prvog reda pogodaka vraća ovde.
  const COLS = 5;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (navigate(e.key)) e.preventDefault();
  };
  const navigate = (key: string): boolean => {
    if (seriesShown == null) return false;
    const si = groups.findIndex((g) => g.key === seriesShown);
    const pi = shotSel != null ? shown.findIndex((s) => s.n === shotSel) : -1;
    if (pi >= 0) {
      const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLS, ArrowDown: COLS } as Record<string, number>)[key];
      if (step == null) return false;
      const next = shown[pi + step];
      if (next) { setShotSel(next.n); setHoverN(null); setFocusKey(`shot-${next.n}`); }
      // Iz prvog reda gore: nazad na red serija.
      else if (key === "ArrowUp") { setShotSel(null); setFocusKey(`series-${seriesShown}`); }
      return true;
    }
    if (key === "ArrowDown" && shown.length) { setShotSel(shown[0].n); setFocusKey(`shot-${shown[0].n}`); return true; }
    const step = ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[key];
    if (step == null) return false;
    const g = groups[si + step];
    if (g) { setSeries(g.key); setShotSel(null); setFocusKey(`series-${g.key}`); }
    return true;
  };
  const decimalScores = shotScoresDecimal(disciplineCode, current.stage);
  // Finala na pogodak/promašaj: SIUS daje samo 1/0, a vrednost se čita iz položaja rupe. Odluka ostaje SIUS-ova:
  // na samoj granici (koordinate su zaokružene) vrednost se pomera na stranu koju je SIUS presudio.
  const hits = hitScoring(disciplineCode, current.stage);
  const hitSpec = targetSpecFor(disciplineCode);
  const isHit = (s: Shot) => s.s > 0;
  const hitValue = (s: Shot): string | null => {
    if (!hits || !hitSpec || s.x == null || s.y == null) return null;
    const v = shotScore(hitSpec, s.x, s.y);
    const t = hits.threshold;
    return (t == null ? v : isHit(s) ? Math.max(v, t) : Math.min(v, Math.round(t * 10 - 1) / 10)).toFixed(1);
  };
  const scoreText = (s: Shot) => hits ? hitValue(s) ?? (isHit(s) ? "✓" : "✗") : decimalScores ? s.s.toFixed(1) : String(s.w ?? Math.floor(s.s));
  const hitWord = (s: Shot) => (isHit(s) ? (en ? "hit" : "pogođen") : en ? "miss" : "promašaj");
  const seriesValue = (g: { gs: number[] }) => {
    if (hits) {
      const inSeries = current.shots.filter((s) => g.gs.includes(s.g));
      return `${inSeries.filter(isHit).length}/${inSeries.length}`;
    }
    const sum = current.shots.filter((s) => g.gs.includes(s.g)).reduce((a, s) => a + (decimalScores ? s.s : s.w ?? Math.floor(s.s)), 0);
    return decimalScores ? sum.toFixed(1) : String(sum);
  };
  const lineGroup = seriesGroup ?? (active && groups.length > 1 ? groups.find((g) => g.gs.includes(active.g)) ?? null : null);
  const LABEL = "mb-1 text-[0.7rem] font-semibold uppercase tracking-wide text-[var(--muted)]";

  // Dugme "Meta" ostaje na mestu; stavke faza i live nestaju sa zatvaranjem.
  const showExtras = open && withShots.length > 1;
  const header = (toggleButton || showExtras || live) && (
        <div className={toggle === "show" ? "flex flex-wrap items-center gap-1 py-2" : "mb-2 flex flex-wrap items-center gap-1"}>
          {toggleButton}
          {toggleButton && showExtras && <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden />}
          {showExtras && withShots.map((s) => (
            <button key={s.stage} type="button" className={btnClass(s === current)} aria-pressed={s === current}
              onClick={() => { setStageSel(s.stage); setSeries(null); setShotSel(null); }}>
              {STAGE_LABEL[s.stage][en ? "en" : "sr"]}
            </button>
          ))}
          {live && open && <span className="ml-1 text-[0.65rem] font-semibold uppercase tracking-wide text-[var(--brand-primary)]">live</span>}
        </div>
      );
  const body = (
    <>
      <div className={seriesShown != null ? "" : "mb-2"}>
        <div className={LABEL}>{en ? "Series" : "Serije"}</div>
        {/* Jedan red jednakih kolona: ne lomi se u uskom panelu, pa jezičak serije uvek naleže na traku. */}
        <div className="grid gap-x-0.5 gap-y-0.5" style={{ gridTemplateColumns: groups.length > 1 ? `auto repeat(${groups.length}, minmax(0, 1fr))` : "auto" }}>
          {groups.length > 1 && captions.map((c) => (
            <span key={c.start} className="truncate text-center text-[0.7rem] font-semibold uppercase sm:text-[0.6rem] text-[var(--subtle)]"
              style={{ gridRow: 1, gridColumn: `${c.start} / span ${c.span}` }}>
              {POSITION_NAME[c.position][en ? "en" : "sr"]}
            </span>
          ))}
          <button type="button" className={`${btnClass(seriesShown == null)} !px-1.5`} style={{ gridRow: captions.length ? 2 : 1, gridColumn: 1 }}
            aria-pressed={seriesShown == null} onClick={() => { setSeries(null); setShotSel(null); }}>
            {en ? "All" : "Sve"}
          </button>
          {groups.length > 1 && groups.map((g, i) => (
            <button key={g.key} type="button" data-nav={`series-${g.key}`} aria-pressed={seriesShown === g.key} onClick={() => { setSeries(g.key); setShotSel(null); setFocusKey(`series-${g.key}`); }}
              // Izabrana serija je jezičak koji se nastavlja u traku sa njenim pogocima ispod.
              className={`${seriesShown === g.key ? `${BTN} rounded-b-none bg-[var(--surface-2)] text-[var(--ink)]` : btnClass(false)} !px-1`}
              style={{ gridRow: captions.length ? 2 : 1, gridColumn: i + 2 }} title={g.title} aria-label={g.title}>
              {g.label}
            </button>
          ))}
        </div>
      </div>
      {seriesShown != null && (
        <div className={`mb-2 rounded-md bg-[var(--surface-2)] p-1.5 ${groups[groups.length - 1]?.key === seriesShown ? "rounded-tr-none" : ""}`} role="group" aria-label={en ? "Shots" : "Pogoci"}>
          <div className="grid grid-cols-5 gap-1">
            {shown.map((s) => (
              <button key={s.n} type="button" data-nav={`shot-${s.n}`} className={`${BTN} font-[family-name:var(--font-jetbrains-mono)] ${s.n === activeN ? "bg-[var(--ink)] text-[var(--bg)]" : hits ? (isHit(s) ? "font-semibold text-[var(--ink)] hover:bg-[var(--bg)]" : "text-[var(--subtle)] line-through hover:bg-[var(--bg)]") : "text-[var(--muted)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"}`} aria-pressed={s.n === activeN}
                aria-label={`${en ? "Shot" : "Pogodak"} ${s.n}: ${scoreText(s)}${hits ? `, ${hitWord(s)}` : ""}`} onClick={() => { setShotSel(shotSel === s.n ? null : s.n); setFocusKey(`shot-${s.n}`); }}>
                {scoreText(s)}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-col gap-3">
        <div className={`grid gap-3 ${parts.length > 1 ? "sm:grid-cols-2" : ""}`}>
          {parts.map((p) => (
            <figure key={p.stage ?? "main"} className="m-0">
              {p.stage && <figcaption className={`${LABEL} mb-1`}>{FIRE_STAGE[p.stage][en ? "en" : "sr"]}</figcaption>}
              <TargetPlot shots={p.shots} spec={p.spec} decimals={decimalScores} scoreLabel={hits ? (s) => `${scoreText(s)} ${hitWord(s)}` : undefined} isMiss={hits ? (s) => !isHit(s) : undefined} showGroup fill={!toggle} activeN={activeN} onHoverShot={setHoverN}
                label={`${p.stage ? FIRE_STAGE[p.stage][en ? "en" : "sr"] : en ? "Target" : "Meta"}: ${p.shots.filter((s) => s.x != null).length} ${en ? "shots" : "pogodaka"}`} />
            </figure>
          ))}
        </div>
        {(lineGroup || active) && (
          // Levo serija (izabrana, ili ona u kojoj je pogodak), desno pogodak.
          <div data-testid="shot-line" className="-mt-1 flex items-baseline justify-between gap-3 text-sm text-[var(--muted)]">
            {lineGroup ? (
              <p>{/^\d+$/.test(lineGroup.label) ? `${en ? "Series" : "Serija"} ${lineGroup.label}` : lineGroup.title}: <span className={VALUE}>{seriesValue(lineGroup)}</span></p>
            ) : <span />}
            {active && (
              <p className="inline-flex items-baseline gap-1">{en ? "Shot" : "Pogodak"} {active.n}: <span className={VALUE}>{scoreText(active)}</span>
                {hits && (isHit(active)
                  ? <Check size={14} strokeWidth={3} className="self-center text-[var(--brand-primary)]" aria-label={hitWord(active)} />
                  : <X size={14} strokeWidth={3} className="self-center text-[var(--subtle)]" aria-label={hitWord(active)} />)}
              </p>
            )}
          </div>
        )}
        {stats && (
          // U proširenom redu tabele (toggle) sve u jednom redu; u panelu dva reda poravnata kao tabela.
          <dl className={toggle ? "flex flex-wrap items-center gap-x-1.5 gap-y-1 whitespace-nowrap text-xs text-[var(--muted)]" : "grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm text-[var(--muted)]"}>
            <dt>{toggle ? (en ? "Centre" : "Centar") : en ? "Group centre" : "Srednja tačka"}</dt>
            <dd className="font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--ink)]"><Offset x={stats.mpi.x} y={stats.mpi.y} en={en} /></dd>
            <dt className={toggle ? "ml-2.5" : ""}>{toggle ? (en ? "Size" : "Grupa") : en ? "Group size" : "Grupa"}</dt>
            <dd className="font-[family-name:var(--font-jetbrains-mono)] tabular-nums text-[var(--ink)]">{stats.groupMm.toFixed(1)} mm</dd>
          </dl>
        )}
      </div>
    </>
  );

  return (
    <div ref={rootRef} className={toggle === "show" ? "" : "border-t border-[var(--border)] pt-3"} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
      {header}
      {toggle === "show"
        ? <Collapse open={open}><div className="border-t border-[var(--border)] pt-3">{body}</div></Collapse>
        : body}
    </div>
  );
}

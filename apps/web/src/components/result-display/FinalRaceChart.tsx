"use client";

import { useEffect, useRef, useState } from "react";
import { MEDAL_COLOR } from "./MedalIcon";

export type RaceChartLine = {
  id: number; rank: number | null; label: string; gaps: (number | null)[];
  /** NOC za bedž (prikazni kod) i ISO alpha-2 za zastavicu. */
  noc?: string | null; alpha2?: string | null;
  /** Po koraku: rezultat serije/hica (main) i kumulativ (sub), kao u tabeli. */
  cells?: { main: string; sub: string }[];
};

/** Mesta 1–3 u bojama medalja, ostali u prigušenim bojama koje se lako razlikuju. */
const OTHER_COLORS = ["oklch(0.55 0.13 250)", "oklch(0.60 0.11 190)", "oklch(0.55 0.14 305)", "oklch(0.60 0.13 145)", "oklch(0.62 0.14 40)"];
const colorFor = (rank: number | null, i: number) =>
  rank != null && MEDAL_COLOR[rank] ? MEDAL_COLOR[rank] : OTHER_COLORS[(rank != null ? rank - 4 : i) % OTHER_COLORS.length];

const PAD = 8;
const MONO = "font-[family-name:var(--font-jetbrains-mono)]";
const fmtGap = (v: number) => (v === 0 ? "0.0" : `−${Math.abs(v).toFixed(1)}`);

/** Zastavica + NOC kod, mali bedž pored prezimena. */
function CountryBadge({ noc, alpha2 }: { noc?: string | null; alpha2?: string | null }) {
  if (!noc) return null;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded bg-[var(--surface-2)] px-1 py-px text-[0.6rem] font-semibold text-[var(--ink)] ${MONO}`}>
      {alpha2 && <span className={`fi fi-${alpha2.toLowerCase()}`} style={{ width: 12, height: 9, borderRadius: 1, display: "inline-block" }} />}
      {noc}
    </span>
  );
}

/**
 * Tok finala: zaostatak svakog strelca za vođstvom posle svakog koraka (vodeći je na nuli, na vrhu).
 * `highlightId` (otvoren panel strelca) ili prelaz preko legende podebljava jednu liniju, ostale blede.
 */
export function FinalRaceChart({ steps, compactSteps, stepTitles, lines, highlightId, onSelect, en }: {
  steps: string[];
  /** Kraće oznake koraka za osu na telefonu ("K", "S1"); podrazumevano `steps`. */
  compactSteps?: string[];
  /** Pun naziv koraka za tooltip (npr. "Klečeći 1"); podrazumevano isto što i `steps`. */
  stepTitles?: string[];
  lines: RaceChartLine[];
  highlightId: number | null;
  onSelect?: (id: number) => void;
  en: boolean;
}) {
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [dot, setDot] = useState<{ id: number; i: number } | null>(null);
  // Telefon (ispod sm): nema hovera. Prst prevlači kursor kroz kolone, kartica ispod daje poredak u toj koloni;
  // legenda samo ističe strelca (ponovni tap skida), bez otvaranja panela.
  // null = još se ne zna (server, prvi render): oba izgleda se crtaju, CSS (sm:) bira — telefon ne trepne desktopom.
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = typeof window !== "undefined" ? window.matchMedia?.("(min-width: 640px)") : undefined;
    if (!mq) return;
    setWide(mq.matches);
    const on = (e: MediaQueryListEvent) => setWide(e.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  const phone = wide === false;
  const showCard = wide !== true, showLegend = wide !== false;
  const cssOnly = wide == null;
  const [pinId, setPinId] = useState<number | null>(null);
  const [scrubI, setScrubI] = useState<number | null>(null);
  // Crta se u stvarnim pikselima (ne razvučen viewBox), da tačke ostanu okrugle.
  const boxRef = useRef<HTMLDivElement>(null);
  const [{ W, H }, setSize] = useState({ W: 600, H: 180 });
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setSize({ W: Math.max(1, e.contentRect.width), H: Math.max(1, e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const focus = phone ? pinId ?? highlightId : hoverId ?? highlightId;
  const n = steps.length;
  if (n < 2 || lines.length < 2) return null;

  const span = Math.max(0.5, ...lines.flatMap((l) => l.gaps.map((g) => (g == null ? 0 : -g))));
  // Svaki korak (serija / hitac) je jedna kolona; tačka je na sredini kolone.
  const xPct = (i: number) => (i + 0.5) / n;
  const y = (g: number) => PAD + (-g / span) * (H - 2 * PAD);
  const lastGap = (l: RaceChartLine) => [...l.gaps].reverse().find((g): g is number => g != null) ?? null;
  // Izdvojena linija se crta poslednja, da bude iznad ostalih.
  const ordered = lines.map((l, i) => ({ ...l, color: colorFor(l.rank, i) })).sort((a, b) => Number(a.id === focus) - Number(b.id === focus));
  const compact = compactSteps?.length === n ? compactSteps : steps;
  const axis = (labels: string[], every: number, extra: string) => (
    <div className={`relative -mx-2.5 mt-1.5 h-5 sm:mx-0 ${extra}`} aria-hidden>
      {labels.map((s, i) => (i % every === 0 || i === n - 1) && (
        <span key={i} className={`absolute -translate-x-1/2 whitespace-nowrap text-xs font-medium ${phone && i === readI ? "text-[var(--ink)]" : "text-[var(--muted)]"} ${MONO}`} style={{ left: `${xPct(i) * 100}%` }}>{s}</span>
      ))}
    </div>
  );
  const colAt = (clientX: number, r: DOMRect) => Math.min(n - 1, Math.max(0, Math.floor(((clientX - r.left) / W) * n)));
  const scrub = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.type === "pointermove" && e.pointerType === "mouse" && e.buttons === 0) return;
    setScrubI(colAt(e.clientX, e.currentTarget.getBoundingClientRect()));
  };
  const readI = scrubI ?? n - 1;
  const clear = () => { setHoverId(null); setDot(null); };
  // Hover hvata celu kolonu ispod kursora: najbliža tačka po visini, do NEAR_PX daleko.
  const NEAR_PX = 48;
  const track = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = colAt(e.clientX, r);
    const py = e.clientY - r.top;
    let best: { id: number; d: number } | null = null;
    for (const l of lines) {
      const g = l.gaps[i];
      if (g == null) continue;
      const d = Math.abs(y(g) - py);
      if (d <= NEAR_PX && (!best || d < best.d)) best = { id: l.id, d };
    }
    if (best) { setHoverId(best.id); setDot({ id: best.id, i }); } else clear();
  };

  return (
    <figure className="m-0" onMouseLeave={clear}>
      <div ref={boxRef} className="relative -mx-2.5 h-52 sm:mx-0">
        <svg viewBox={`0 0 ${W} ${H}`} className={`block h-full w-full ${!phone && onSelect && dot ? "cursor-pointer" : ""}`} role="img"
          style={phone ? { touchAction: "pan-y" } : undefined}
          {...(phone
            ? { onPointerDown: scrub, onPointerMove: scrub }
            : { onMouseMove: track, onMouseLeave: clear, onClick: () => dot && onSelect?.(dot.id) })}
          aria-label={en ? "Gap to the leader after each step of the final, for every finalist" : "Zaostatak za vođstvom posle svakog koraka finala, za sve finaliste"}>
          {[0, 0.5, 1].map((f) => (
            <line key={f} x1={PAD} x2={W - PAD} y1={PAD + f * (H - 2 * PAD)} y2={PAD + f * (H - 2 * PAD)} stroke="var(--border)"
              strokeDasharray={f === 0 ? undefined : "3 3"} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {steps.slice(1).map((_, i) => (
            <line key={i} className="race__divider" x1={((i + 1) / n) * W} x2={((i + 1) / n) * W} y1={0} y2={H} stroke="var(--border)" strokeWidth="1" />
          ))}
          {showCard && (
            <line className={`race__cursor ${cssOnly ? "sm:hidden" : ""}`} x1={xPct(readI) * W} x2={xPct(readI) * W} y1={0} y2={H} stroke="var(--ink)" strokeOpacity={0.35} strokeWidth="1.5" strokeDasharray="3 3" />
          )}
          {ordered.map((l) => {
            const points = l.gaps.flatMap((g, i) => (g == null ? [] : [`${xPct(i) * W},${y(g)}`])).join(" ");
            const on = focus == null || l.id === focus;
            return (
              <g key={l.id}>
                <polyline data-id={l.id} className="race__line" points={points} fill="none" stroke={l.color}
                  strokeWidth={l.id === focus ? 4.5 : 2.75} strokeOpacity={on ? 1 : 0.18}
                  strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                {l.gaps.map((g, i) => g != null && (
                  <circle key={i} data-id={l.id} className="race__dot" cx={xPct(i) * W} cy={y(g)} r={l.id === focus ? 5 : 3.5}
                    fill={l.color} fillOpacity={on ? 1 : 0.18} stroke="var(--bg)" strokeWidth="1" strokeOpacity={on ? 1 : 0} />
                ))}
              </g>
            );
          })}
        </svg>
        {(() => {
          const l = phone || !dot ? null : ordered.find((x) => x.id === dot.id);
          const g = l?.gaps[dot!.i];
          if (!l || g == null) return null;
          const cell = l.cells?.[dot!.i];
          const left = xPct(dot!.i);
          return (
            <div role="tooltip" className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 text-xs shadow-lg"
              style={{ left: `${left * 100}%`, top: y(g), transform: `translate(${left > 0.7 ? "calc(-100% - 10px)" : left < 0.3 ? "10px" : "-50%"}, ${left >= 0.3 && left <= 0.7 ? "calc(-100% - 10px)" : "-50%"})` }}>
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: l.color }} aria-hidden />
                <span className="font-semibold text-[var(--ink)]">{l.label}</span>
                {l.noc && (
                  <span className={`ml-auto flex items-center gap-1 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[0.65rem] font-semibold text-[var(--ink)] ${MONO}`}>
                    {l.alpha2 && <span className={`fi fi-${l.alpha2.toLowerCase()}`} style={{ width: 14, height: 10, borderRadius: 1, display: "inline-block" }} />}
                    {l.noc}
                  </span>
                )}
              </div>
              <div className="mt-1 text-[var(--muted)]">{(stepTitles ?? steps)[dot!.i]}</div>
              <dl className={`mt-1 grid grid-cols-[auto_1fr] gap-x-3 tabular-nums ${MONO}`}>
                {cell?.main && <><dt className="text-[var(--muted)]">{en ? "Series" : "Serija"}</dt><dd className="text-right font-semibold text-[var(--ink)]">{cell.main}</dd></>}
                {cell?.sub && <><dt className="text-[var(--muted)]">Σ</dt><dd className="text-right font-semibold text-[var(--ink)]">{cell.sub}</dd></>}
                <dt className="text-[var(--muted)]">{en ? "Gap" : "Zaostatak"}</dt><dd className="text-right text-[var(--ink)]">{g === 0 ? (en ? "leader" : "vodeći") : fmtGap(g)}</dd>
              </dl>
            </div>
          );
        })()}
        <span className={`pointer-events-none absolute right-1 top-0 hidden text-xs sm:inline font-medium text-[var(--muted)] ${MONO}`}>0.0</span>
        <span className={`pointer-events-none absolute bottom-0 right-1 text-xs font-medium text-[var(--muted)] ${MONO}`}>{fmtGap(-span)}</span>
      </div>
      {showCard && axis(compact, n > 9 ? 2 : 1, cssOnly ? "sm:hidden" : "")}
      {showLegend && axis(steps, n > 12 ? 2 : 1, cssOnly ? "hidden sm:block" : "")}
      {showCard && (() => {
        // Poredak u koloni pod kursorom: vodeći prvi; ispali ostaju na dnu, pa kartica ne menja visinu dok prst klizi.
        const at = (l: RaceChartLine) => l.gaps[readI] ?? -Infinity;
        const rows = [...ordered].sort((a, b) => at(b) - at(a) || (a.rank ?? 99) - (b.rank ?? 99));
        return (
          <div role="status" aria-live="polite" className={`mt-3 rounded-lg ${cssOnly ? "sm:hidden" : ""} bg-[var(--surface-2)] px-3 py-2.5`}>
            <p className="mb-1.5 text-xs font-semibold text-[var(--ink)]">{(stepTitles ?? steps)[readI]}</p>
            <div aria-hidden className={`grid grid-cols-[1.25rem_1rem_1fr_2.5rem_3.25rem_3.25rem] gap-x-1.5 px-1 pb-0.5 text-[0.65rem] text-[var(--subtle)] ${MONO}`}>
              <span /><span /><span />
              {/* Pun naziv; sme da preliva u susednu (praznu) kolonu imena. */}
              <span className="whitespace-nowrap text-right">{en ? "Series" : "Serija"}</span>
              <span className="text-right">Σ</span>
              <span className="text-right">{en ? "Gap" : "Zaost."}</span>
            </div>
            <ol className={`grid gap-y-0.5 text-xs tabular-nums ${MONO}`}>
              {rows.map((l, k) => {
                const g = l.gaps[readI];
                const dim = g == null || (focus != null && l.id !== focus);
                return (
                  <li key={l.id} data-race-row={l.id}>
                   {/* Na telefonu nema legende: red kartice je i legenda — tap ističe strelca, ponovni tap skida. */}
                   <button type="button" aria-pressed={l.id === focus} onClick={() => setPinId((cur) => (cur === l.id ? null : l.id))}
                    className={`grid w-full grid-cols-[1.25rem_1rem_1fr_2.5rem_3.25rem_3.25rem] items-center gap-x-1.5 rounded px-1 py-0.5 text-left ${l.id === focus ? "bg-[var(--bg)] font-semibold text-[var(--ink)]" : dim ? "text-[var(--subtle)]" : "text-[var(--muted)]"}`}>
                    {/* Ispali: konačno mesto u finalu. */}
                    <span className="text-right">{g == null ? (l.rank != null ? `${l.rank}.` : "") : `${k + 1}.`}</span>
                    <span className="w-4 rounded-full" style={{ background: l.color, height: l.id === focus ? 5 : 4, opacity: dim && l.id !== focus ? 0.4 : 1 }} aria-hidden />
                    <span className="flex min-w-0 items-center gap-1.5"><span className={`truncate font-[family-name:var(--font-sans)] ${dim ? "" : "text-[var(--ink)]"}`}>{l.label}</span><CountryBadge noc={l.noc} alpha2={l.alpha2} /></span>
                    <span className="text-right">{g == null ? "" : l.cells?.[readI]?.main ?? ""}</span>
                    <span className="text-right">{g == null ? "" : l.cells?.[readI]?.sub ?? ""}</span>
                    <span className="text-right">{g == null ? (en ? "out" : "ispao") : g === 0 ? (en ? "leader" : "vodeći") : fmtGap(g)}</span>
                   </button>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })()}
      {showLegend && <figcaption className={`mt-3 flex-wrap gap-1 ${cssOnly ? "hidden sm:flex" : "flex"}`}>
        {[...lines].map((l, i) => ({ ...l, color: colorFor(l.rank, i) })).map((l) => {
          const g = lastGap(l);
          return (
            <button key={l.id} type="button" aria-pressed={l.id === focus}
              onMouseEnter={() => setHoverId(l.id)} onMouseLeave={() => setHoverId(null)} onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHoverId(l.id)} onBlur={() => setHoverId(null)}
              onClick={() => onSelect?.(l.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-[var(--surface-2)] ${l.id === focus ? "bg-[var(--surface-2)] text-[var(--ink)]" : focus != null ? "text-[var(--subtle)]" : "text-[var(--muted)]"}`}>
              <span className="w-4 rounded-full" style={{ background: l.color, height: l.id === focus ? 5 : 4 }} aria-hidden />
              <span className={`tabular-nums ${MONO}`}>{l.rank ?? "–"}.</span>
              <span className="font-semibold">{l.label}</span>
              <CountryBadge noc={l.noc} alpha2={l.alpha2} />
              {g != null && g !== 0 && <span className={`tabular-nums text-[var(--subtle)] ${MONO}`}>{fmtGap(g)}</span>}
            </button>
          );
        })}
      </figcaption>}
    </figure>
  );
}

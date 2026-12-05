"use client";

import { useEffect, useRef, useState } from "react";
import { MEDAL_COLOR } from "./MedalIcon";

export type RaceChartLine = { id: number; rank: number | null; label: string; gaps: (number | null)[] };

/** Mesta 1–3 u bojama medalja, ostali u prigušenim bojama koje se lako razlikuju. */
const OTHER_COLORS = ["oklch(0.55 0.13 250)", "oklch(0.60 0.11 190)", "oklch(0.55 0.14 305)", "oklch(0.60 0.13 145)", "oklch(0.62 0.14 40)"];
const colorFor = (rank: number | null, i: number) =>
  rank != null && MEDAL_COLOR[rank] ? MEDAL_COLOR[rank] : OTHER_COLORS[(rank != null ? rank - 4 : i) % OTHER_COLORS.length];

const PAD = 8;
const MONO = "font-[family-name:var(--font-jetbrains-mono)]";
const fmtGap = (v: number) => (v === 0 ? "0.0" : `−${Math.abs(v).toFixed(1)}`);

/**
 * Tok finala: zaostatak svakog strelca za vođstvom posle svakog koraka (vodeći je na nuli, na vrhu).
 * `highlightId` (otvoren panel strelca) ili prelaz preko legende podebljava jednu liniju, ostale blede.
 */
export function FinalRaceChart({ steps, lines, highlightId, onSelect, en }: {
  steps: string[];
  lines: RaceChartLine[];
  highlightId: number | null;
  onSelect?: (id: number) => void;
  en: boolean;
}) {
  const [hoverId, setHoverId] = useState<number | null>(null);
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
  const focus = hoverId ?? highlightId;
  const n = steps.length;
  if (n < 2 || lines.length < 2) return null;

  const span = Math.max(0.5, ...lines.flatMap((l) => l.gaps.map((g) => (g == null ? 0 : -g))));
  // Svaki korak (serija / hitac) je jedna kolona; tačka je na sredini kolone.
  const xPct = (i: number) => (i + 0.5) / n;
  const y = (g: number) => PAD + (-g / span) * (H - 2 * PAD);
  const lastGap = (l: RaceChartLine) => [...l.gaps].reverse().find((g): g is number => g != null) ?? null;
  // Izdvojena linija se crta poslednja, da bude iznad ostalih.
  const ordered = lines.map((l, i) => ({ ...l, color: colorFor(l.rank, i) })).sort((a, b) => Number(a.id === focus) - Number(b.id === focus));
  const labelEvery = n > 12 ? 2 : 1;

  return (
    <figure className="m-0">
      <div ref={boxRef} className="relative h-44 sm:h-52">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-full w-full" role="img"
          aria-label={en ? "Gap to the leader after each step of the final, for every finalist" : "Zaostatak za vođstvom posle svakog koraka finala, za sve finaliste"}>
          {[0, 0.5, 1].map((f) => (
            <line key={f} x1={PAD} x2={W - PAD} y1={PAD + f * (H - 2 * PAD)} y2={PAD + f * (H - 2 * PAD)} stroke="var(--border)"
              strokeDasharray={f === 0 ? undefined : "3 3"} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
          {steps.slice(1).map((_, i) => (
            <line key={i} className="race__divider" x1={((i + 1) / n) * W} x2={((i + 1) / n) * W} y1={0} y2={H} stroke="var(--border)" strokeWidth="1" />
          ))}
          {ordered.map((l) => {
            const points = l.gaps.flatMap((g, i) => (g == null ? [] : [`${xPct(i) * W},${y(g)}`])).join(" ");
            const on = focus == null || l.id === focus;
            return (
              <g key={l.id} onMouseEnter={() => setHoverId(l.id)} onMouseLeave={() => setHoverId(null)} onClick={() => onSelect?.(l.id)} className={onSelect ? "cursor-pointer" : undefined}>
                <polyline points={points} fill="none" stroke="transparent" strokeWidth="12" vectorEffect="non-scaling-stroke" />
                <polyline data-id={l.id} className="race__line" points={points} fill="none" stroke={l.color}
                  strokeWidth={l.id === focus ? 3.5 : 2} strokeOpacity={on ? 1 : 0.18}
                  strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                {l.gaps.map((g, i) => g != null && (
                  <circle key={i} data-id={l.id} className="race__dot" cx={xPct(i) * W} cy={y(g)} r={l.id === focus ? 4 : 2.75}
                    fill={l.color} fillOpacity={on ? 1 : 0.18} stroke="var(--bg)" strokeWidth="1" strokeOpacity={on ? 1 : 0} />
                ))}
              </g>
            );
          })}
        </svg>
        <span className={`pointer-events-none absolute right-1 top-0 text-[0.65rem] text-[var(--subtle)] ${MONO}`}>0.0</span>
        <span className={`pointer-events-none absolute bottom-0 right-1 text-[0.65rem] text-[var(--subtle)] ${MONO}`}>{fmtGap(-span)}</span>
      </div>
      <div className="relative mt-1 h-4" aria-hidden>
        {steps.map((s, i) => (i % labelEvery === 0 || i === n - 1) && (
          <span key={i} className={`absolute -translate-x-1/2 text-[0.65rem] text-[var(--subtle)] ${MONO}`} style={{ left: `${xPct(i) * 100}%` }}>{s}</span>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-1">
        {[...lines].map((l, i) => ({ ...l, color: colorFor(l.rank, i) })).map((l) => {
          const g = lastGap(l);
          return (
            <button key={l.id} type="button" aria-pressed={l.id === focus}
              onMouseEnter={() => setHoverId(l.id)} onMouseLeave={() => setHoverId(null)} onFocus={() => setHoverId(l.id)} onBlur={() => setHoverId(null)}
              onClick={() => onSelect?.(l.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors hover:bg-[var(--surface-2)] ${l.id === focus ? "bg-[var(--surface-2)] text-[var(--ink)]" : focus != null ? "text-[var(--subtle)]" : "text-[var(--muted)]"}`}>
              <span className="h-0.5 w-3.5 rounded-full" style={{ background: l.color, height: l.id === focus ? 3 : 2 }} aria-hidden />
              <span className={`tabular-nums ${MONO}`}>{l.rank ?? "–"}.</span>
              <span className="font-semibold">{l.label}</span>
              {g != null && <span className={`tabular-nums text-[var(--subtle)] ${MONO}`}>{fmtGap(g)}</span>}
            </button>
          );
        })}
      </figcaption>
    </figure>
  );
}

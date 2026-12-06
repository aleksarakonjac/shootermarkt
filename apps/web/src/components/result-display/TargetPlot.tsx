"use client";

import type { Shot } from "@shootermarkt/db/schema";
import { groupStats, nearestShot, ringRadiusMm, viewRadiusMm, type TargetSpec } from "@/lib/target";

const RINGS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const SIDES = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
/** Brzometna meta: levo i desno su bele crte, brojevi samo gore i dole. */
const VERTICAL = [[0, -1], [0, 1]] as const;

/** ISSF meta u mm koordinatama (centar 0,0); SIUS y raste nagore, SVG nadole → cy = -y. */
export function TargetPlot({ shots, spec, decimals, scoreLabel, isMiss, showGroup = false, fill = false, label, activeN = null, onHoverShot }: {
  shots: Shot[];
  spec: TargetSpec;
  decimals: boolean;
  /** Tekst skora u tooltipu umesto s/w (finala na pogodak/promašaj). */
  scoreLabel?: (s: Shot) => string;
  /** Promašaj u finalu na pogotke: rupa se crta prazna (samo obod). */
  isMiss?: (s: Shot) => boolean;
  showGroup?: boolean;
  /** Preko cele širine roditelja (panel strelca), umesto najviše 18rem. */
  fill?: boolean;
  label?: string;
  /** Izabrani pogodak (redni broj n): crta se kao poslednji, a stvarni poslednji kao ostali. */
  activeN?: number | null;
  /** Hover po meti: n pogotka čiji je centar ispod kursora (precizno, ~30% kalibra), ili null. */
  onHoverShot?: (n: number | null) => void;
}) {
  const pts = shots.filter((s): s is Shot & { x: number; y: number } => s.x != null && s.y != null);
  const extent = pts.reduce((m, s) => Math.max(m, Math.hypot(s.x, s.y) + spec.caliberMm / 2), 0);
  const R = viewRadiusMm(spec, extent);
  const pad = R * 0.06;
  const stroke = R / 160;
  const black = spec.blackMm / 2;
  const group = showGroup ? groupStats(pts, spec.caliberMm) : null;
  // ponytail: na 25 m i 300 m prava rupa je ~2% osmice (nečitljiv broj); crta se bar 1/24 radijusa osmice, pa je
  // tamo veća nego u stvarnosti. Vazdušne i MK mete ostaju u pravoj veličini.
  const hole = Math.max(spec.caliberMm / 2, ringRadiusMm(spec, 8) / 24);

  return (
    <svg
      viewBox={`${-R - pad} ${-R - pad} ${2 * (R + pad)} ${2 * (R + pad)}`}
      className={`target aspect-square w-full select-none ${fill ? "" : "max-w-[18rem]"}`}
      role="img"
      aria-label={label ?? `${pts.length} ${pts.length === 1 ? "pogodak" : "pogodaka"}`}
      onMouseMove={onHoverShot && ((e) => {
        const inv = e.currentTarget.getScreenCTM?.()?.inverse();
        if (!inv) return;
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(inv);
        onHoverShot(nearestShot(pts, p.x, -p.y, hole * 0.6));
      })}
      onMouseLeave={onHoverShot && (() => onHoverShot(null))}
    >
      <circle r={R + pad} className="target__card" />
      <circle r={Math.min(black, R + pad)} className="target__black" />
      {RINGS.filter((n) => n >= spec.lowestRing && ringRadiusMm(spec, n) <= R + 0.001).map((n) => {
        const r = ringRadiusMm(spec, n);
        const onBlack = r <= black + 0.001;
        return (
          <g key={n}>
            <circle r={r} className={onBlack ? "target__ring target__ring--on-black" : "target__ring"} strokeWidth={stroke} />
            {/* Broj prstena gore, dole, levo i desno, u sredini pojasa između dva prstena. */}
            {n < 10 && (spec.aimBar ? VERTICAL : SIDES).map(([dx, dy], k) => (
              <text key={k} x={dx * (r - spec.stepMm / 4)} y={dy * (r - spec.stepMm / 4)} fontSize={spec.stepMm * 0.32}
                textAnchor="middle" dominantBaseline="central"
                className={onBlack ? "target__num target__num--on-black" : "target__num"}>{n}</text>
            ))}
          </g>
        );
      })}
      {spec.aimBar && [-1, 1].map((side) => {
        // Bela nišanska crta: od 5 prstena do ~8 prstena (oko 125 mm od centra), debljine 5 mm.
        // Seče se na ivici vidnog kruga kad je meta uvećana.
        const inner = ringRadiusMm(spec, spec.lowestRing) / 2;
        const outer = Math.min(ringRadiusMm(spec, spec.lowestRing), Math.sqrt((R + pad) ** 2 - 2.5 ** 2));
        return <rect key={side} className="target__bar" x={side < 0 ? -outer : inner} y={-2.5} width={outer - inner} height={5} />;
      })}
      {spec.innerTenMm != null && (
        <circle r={spec.innerTenMm / 2} className="target__ring target__ring--on-black" strokeWidth={stroke} strokeDasharray={`${stroke * 4} ${stroke * 3}`} />
      )}
      {/* Izabrani pogodak se crta poslednji, iznad ostalih. */}
      {[...pts.map((s, i) => [s, i] as const)].sort(([a], [b]) => Number(a.n === activeN) - Number(b.n === activeN)).map(([s, i]) => {
        // Stariji pogoci bleđi, skoriji jači; poslednji (ili izabrani) je pun brend crven, ostali svetlo sivi.
        const latest = activeN != null && pts.some((p) => p.n === activeN) ? s.n === activeN : i === pts.length - 1;
        const age = pts.length > 1 ? i / (pts.length - 1) : 1;
        const miss = isMiss?.(s) ?? false;
        return (
          <g key={s.n}>
            <circle cx={s.x} cy={-s.y} r={hole} strokeWidth={latest ? stroke * 3 : stroke * 2}
              fillOpacity={latest ? 1 : 0.15 + 0.55 * age} strokeOpacity={latest ? 1 : 0.35 + 0.65 * age}
              className={`target__hole${latest ? " target__hole--latest" : ""}${miss ? " target__hole--miss" : ""}`}>
              <title>{`${s.n}: ${scoreLabel ? scoreLabel(s) : decimals ? s.s.toFixed(1) : s.w ?? Math.floor(s.s)}`}</title>
            </circle>
            {/* Redni broj pogotka u rupi; prati bledilo rupe. */}
            <text x={s.x} y={-s.y} fontSize={hole * 0.6} textAnchor="middle" dominantBaseline="central"
              fillOpacity={latest ? 1 : 0.45 + 0.55 * age} aria-hidden
              className={`target__shot-num${latest ? " target__shot-num--latest" : ""}${miss ? " target__shot-num--miss" : ""}`}>{s.n}</text>
          </g>
        );
      })}
      {group && (
        <g className="target__group" strokeWidth={stroke * 1.5}>
          <circle cx={group.mpi.x} cy={-group.mpi.y} r={group.groupMm / 2} />
          <path d={`M ${group.mpi.x - R / 22} ${-group.mpi.y} h ${R / 11} M ${group.mpi.x} ${-group.mpi.y - R / 22} v ${R / 11}`} />
        </g>
      )}
    </svg>
  );
}

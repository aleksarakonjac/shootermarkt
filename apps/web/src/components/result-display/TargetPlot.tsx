"use client";

import type { Shot } from "@shootermarkt/db/schema";
import { groupStats, ringRadiusMm, scoreBand, targetSpecFor, viewRadiusMm } from "@/lib/target";

const RINGS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

/** ISSF meta u mm koordinatama (centar 0,0); SIUS y raste nagore, SVG nadole → cy = -y. */
export function TargetPlot({ shots, disciplineCode, decimals, showGroup = false, label }: {
  shots: Shot[];
  disciplineCode: string;
  decimals: boolean;
  showGroup?: boolean;
  label?: string;
}) {
  const spec = targetSpecFor(disciplineCode);
  if (!spec) return null;

  const pts = shots.filter((s): s is Shot & { x: number; y: number } => s.x != null && s.y != null);
  const extent = pts.reduce((m, s) => Math.max(m, Math.hypot(s.x, s.y) + spec.caliberMm / 2), 0);
  const R = viewRadiusMm(spec, extent);
  const pad = R * 0.06;
  const stroke = R / 160;
  const black = spec.blackMm / 2;
  const group = showGroup ? groupStats(pts) : null;

  return (
    <svg
      viewBox={`${-R - pad} ${-R - pad} ${2 * (R + pad)} ${2 * (R + pad)}`}
      className="target aspect-square w-full max-w-[18rem]"
      role="img"
      aria-label={label ?? `${pts.length} ${pts.length === 1 ? "pogodak" : "pogodaka"}`}
    >
      <circle r={R + pad} className="target__card" />
      <circle r={Math.min(black, R + pad)} className="target__black" />
      {RINGS.filter((n) => ringRadiusMm(spec, n) <= R + 0.001).map((n) => {
        const r = ringRadiusMm(spec, n);
        const onBlack = r <= black + 0.001;
        return (
          <g key={n}>
            <circle r={r} className={onBlack ? "target__ring target__ring--on-black" : "target__ring"} strokeWidth={stroke} />
            {n < 10 && (
              <text y={-(r - spec.stepMm / 4)} fontSize={spec.stepMm * 0.32} textAnchor="middle" dominantBaseline="middle"
                className={onBlack ? "target__num target__num--on-black" : "target__num"}>{n}</text>
            )}
          </g>
        );
      })}
      {spec.innerTenMm != null && (
        <circle r={spec.innerTenMm / 2} className="target__ring target__ring--on-black" strokeWidth={stroke} strokeDasharray={`${stroke * 4} ${stroke * 3}`} />
      )}
      {pts.map((s) => (
        <circle key={s.n} cx={s.x} cy={-s.y} r={spec.caliberMm / 2} strokeWidth={stroke * 1.5}
          className={`target__hole target__hole--${scoreBand(s.s, decimals)}`}>
          <title>{`${s.n}: ${decimals ? s.s.toFixed(1) : s.w ?? Math.floor(s.s)}`}</title>
        </circle>
      ))}
      {group && (
        <g className="target__group" strokeWidth={stroke * 1.5}>
          <circle cx={group.mpi.x} cy={-group.mpi.y} r={group.groupMm / 2} />
          <path d={`M ${group.mpi.x - R / 22} ${-group.mpi.y} h ${R / 11} M ${group.mpi.x} ${-group.mpi.y - R / 22} v ${R / 11}`} />
        </g>
      )}
    </svg>
  );
}

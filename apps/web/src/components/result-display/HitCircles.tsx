"use client";

import { useEffect, useState } from "react";
import type { Shot } from "@shootermarkt/db/schema";

/** Dok finale traje, pogoci se ponovo traže (kao meta u ResultShots). */
const LIVE_REFRESH_MS = 30_000;

/** Hici po serijama (SIUS grupa `g`), redom: 1 = pogodak, 0 = promašaj. */
function hitsBySeries(shots: Shot[]): number[][] {
  const series = new Map<number, number[]>();
  for (const shot of shots) series.set(shot.g, [...(series.get(shot.g) ?? []), shot.s > 0 ? 1 : 0]);
  return [...series.values()];
}

/**
 * Redosled pogodaka finala iz API-ja hitaca, po rezultatu. `wanted`: id + otisak rezultata, pa se
 * posle nove serije (live) učitava ponovo.
 */
export function useFinalHits(wanted: Array<{ id: number; version: string }>): Map<number, number[][]> {
  const [hits, setHits] = useState(new Map<number, number[][]>());
  const key = JSON.stringify(wanted);

  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const load = (id: number) =>
      fetch(`/api/results/${id}/shots`)
        .then((r) => (r.ok ? r.json() : { stages: [] }))
        .then((d: { stages: Array<{ stage: string; shots: Shot[]; live?: boolean }> }) => {
          const final = d.stages.find((s) => s.stage === "final");
          if (!alive || !final) return;
          setHits((prev) => new Map(prev).set(id, hitsBySeries(final.shots)));
          if (final.live) timers.push(setTimeout(() => load(id), LIVE_REFRESH_MS));
        })
        .catch(() => {}); // bez krugova ostaju brojevi
    for (const { id } of JSON.parse(key) as Array<{ id: number }>) load(id);
    return () => { alive = false; timers.forEach(clearTimeout); };
  }, [key]);

  return hits;
}

/** Krugovi serije kao na ISSF sajtu: prazan = pogodak, pun = promašaj. */
export function HitCircles({ hits, en }: { hits: number[]; en: boolean }) {
  const scored = hits.reduce((sum, hit) => sum + hit, 0);
  return (
    <span role="img" aria-label={en ? `${scored} of ${hits.length} hits` : `${scored} od ${hits.length} pogodaka`} className="inline-flex gap-px">
      {hits.map((hit, i) => (
        <span key={i} data-hit={hit} className={`size-[5px] rounded-full border border-[var(--ink)] ${hit ? "opacity-40" : "bg-[var(--ink)]"}`} />
      ))}
    </span>
  );
}

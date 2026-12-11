"use client";

import { useEffect, useState } from "react";

type Hit = { id: number; firstName: string; lastName: string; birthYear: number | null; nationality: string | null; clubName: string | null };

/** Postojeći strelac: pretraga po imenu (ili #id). Podrazumevani tekstovi su za spajanje profila. */
export function ShooterSearch({ excludeId, onPick, label = "Nađi postojećeg strelca za spajanje", placeholder = "Spoji sa: ime strelca ili #id", action = "Spoji sa strelcem" }: {
  excludeId: number; onPick: (id: number, name?: string) => void; label?: string; placeholder?: string; action?: string;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ q: string; hits: Hit[] } | { q: string; error: true } | null>(null);
  const q = query.trim();
  const id = /^#?\d+$/.test(q) ? Number(q.replace("#", "")) : null;
  const searching = id === null && q.length >= 2;

  useEffect(() => {
    if (!searching) return;
    const abort = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/admin/shooters?q=${encodeURIComponent(q)}`, { signal: abort.signal });
        if (!res.ok) throw new Error();
        setFound({ q, hits: ((await res.json()) as Hit[]).filter((h) => h.id !== excludeId).slice(0, 8) });
      } catch {
        if (!abort.signal.aborted) setFound({ q, error: true });
      }
    }, 250);
    return () => { clearTimeout(t); abort.abort(); };
  }, [q, searching, excludeId]);

  const item = "block w-full rounded px-2 py-1.5 text-left hover:bg-[var(--surface-2)]";
  const shown = searching && found?.q === q ? found : null;
  return (
    <div className="w-full max-w-sm">
      <input
        type="search"
        aria-label={label}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1"
      />
      {(searching || (id !== null && id > 0)) && (
        <div className="mt-1 rounded border border-[var(--border)] bg-[var(--surface)] p-1" aria-live="polite">
          {id !== null ? (
            id === excludeId
              ? <p className="px-2 py-1 text-[var(--muted)]">To je isti profil.</p>
              : <button type="button" className={item} onClick={() => onPick(id)}>{action} #{id}</button>
          ) : !shown ? <p className="px-2 py-1 text-[var(--muted)]">Tražim…</p>
            : "error" in shown ? <p className="px-2 py-1 text-[var(--danger)]">Pretraga nije uspela.</p>
            : shown.hits.length === 0 ? <p className="px-2 py-1 text-[var(--muted)]">Nema takvog strelca.</p>
            : shown.hits.map((h) => (
              <button key={h.id} type="button" className={item} onClick={() => onPick(h.id, `${h.lastName} ${h.firstName}`)}>
                <span className="font-semibold text-[var(--ink)]">{h.lastName} {h.firstName}</span>{" "}
                <span className="text-[var(--muted)]">{[h.birthYear, h.nationality, h.clubName, `#${h.id}`].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

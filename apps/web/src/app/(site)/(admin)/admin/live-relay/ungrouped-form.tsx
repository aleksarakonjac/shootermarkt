"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

export type UngroupedRow = { bib: string; name: string; organisation: string | null; disciplines: string; shots: number };

const GROUPS = [["Regulars", "Seniori"], ["U21", "Juniori (U21)"], ["U18", "Mlađi juniori (U18)"], ["U16", "Kadeti (U16)"]] as const;
const select = "rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm text-[var(--ink)]";

/** Strelci koji pucaju, a ne zna im se grupa: dok je ne dobiju, nema ih u rezultatima. */
export function UngroupedForm({ competitionId, rows }: { competitionId: number; rows: UngroupedRow[] }) {
  const router = useRouter();
  const [groups, setGroups] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Samo strelci koji su još na spisku: spisak se osvežava sam, operater može da ih reši u međuvremenu.
  const chosen = Object.fromEntries(rows.flatMap((r) => (groups[r.bib] ? [[r.bib, groups[r.bib]]] : [])));
  const count = Object.keys(chosen).length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/relay/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ competitionId, groups: chosen }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return setMessage({ ok: false, text: d.error ?? "Greška" });
      setGroups({});
      setMessage({ ok: true, text: `Sačuvano: ${d.count}. Na sajtu se pojavljuju kad se Relay sledeći put javi, obično za pola minuta.` });
      router.refresh();
    } catch {
      setMessage({ ok: false, text: "Nema veze sa serverom." });
    } finally {
      setBusy(false);
    }
  }

  if (rows.length === 0 && !message) return null;
  return (
    <section className="mb-6 rounded-lg border border-[var(--warning)] bg-[var(--bg)] px-4 py-3">
      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">
        Strelci bez grupe {rows.length > 0 && <span className="text-[var(--warning)]">· {rows.length}</span>}
      </h2>
      {rows.length > 0 && (
        <form onSubmit={submit}>
          <p className="mt-1 max-w-3xl text-sm text-[var(--muted)]">
            Pucaju, ali ih nema na sajtu dok im ne izabereš grupu. Možeš i da učitaš tabelu prijava iznad. Proveri pre čuvanja: kad se rezultat upiše, pogrešna grupa se ispravlja u rezultatima takmičenja.
          </p>
          <div className="mt-3 max-h-96 divide-y divide-[var(--border)] overflow-y-auto border-y border-[var(--border)]">
            {rows.map((r) => (
              <label key={r.bib} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
                <span className="w-14 text-[var(--muted)]">{r.bib}</span>
                <span className="min-w-0 flex-1 font-semibold text-[var(--ink)]">
                  {r.name} <span className="font-normal text-[var(--muted)]">{[r.organisation, r.disciplines, `${r.shots} hitaca`].filter(Boolean).join(" · ")}</span>
                </span>
                <select className={select} value={groups[r.bib] ?? ""} onChange={(e) => setGroups((g) => ({ ...g, [r.bib]: e.target.value }))}>
                  <option value="">Izaberi grupu</option>
                  {GROUPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <select aria-label="Grupa za sve strelce sa spiska" className={select} value=""
              onChange={(e) => setGroups(Object.fromEntries(rows.map((r) => [r.bib, e.target.value])))}>
              <option value="" disabled>Svima ista grupa…</option>
              {GROUPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <button type="submit" disabled={busy || count === 0} className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface)] disabled:opacity-40">
              {busy ? "Čuvam…" : `Sačuvaj grupe${count ? ` (${count})` : ""}`}
            </button>
          </div>
        </form>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className="mt-2 text-sm" style={{ color: message.ok ? "var(--success)" : "var(--danger)" }}>{message.text}</p>}
    </section>
  );
}

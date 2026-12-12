"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

/** Prijave / startna lista (Excel, CSV) → grupa po startnom broju, da operater ne mora da otvara rang listu svake grupe. */
export function StartListForm({ competitions, selectedId }: {
  competitions: { id: number; name: string; date: string; loaded: number }[];
  selectedId: number | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; lines: string[] } | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/relay/start-list", { method: "POST", body: new FormData(form) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) return setMessage({ ok: false, lines: [d.error ?? "Greška"] });
      setMessage({ ok: true, lines: d.lines });
      form.reset();
      router.refresh();
    } catch {
      setMessage({ ok: false, lines: ["Nema veze sa serverom."] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-4 py-3">
      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Grupe iz prijava</h2>
      <p className="mt-1 max-w-3xl text-sm text-[var(--muted)]">
        Ubaci SiusRank startne liste (Exports/10m/ARM/3_QUAL/ARM.Q.stl.csv, jednu po jednu za svaki događaj) ili tabelu prijava (Excel/CSV sa startnim brojem i grupom). Tada operater ne mora da otvara rang listu svake grupe u SiusRank-u.
      </p>
      <form onSubmit={submit} className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <select name="competitionId" aria-label="Takmičenje" required defaultValue={selectedId ?? ""} className="max-w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5">
          <option value="" disabled>Izaberi takmičenje</option>
          {competitions.map((c) => <option key={c.id} value={c.id}>{c.date} · {c.name}{c.loaded ? ` (učitano ${c.loaded})` : ""}</option>)}
        </select>
        <input type="file" name="file" aria-label="Fajl sa prijavama" accept=".xlsx,.xls,.csv" required className="max-w-full text-[var(--muted)]" />
        <button type="submit" disabled={busy} className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface)] disabled:opacity-40">
          {busy ? "Učitavam…" : "Učitaj grupe"}
        </button>
      </form>
      {message && (
        <div role={message.ok ? "status" : "alert"} className="mt-2 space-y-1 text-sm">
          {message.lines.map((l, i) => <p key={i} style={{ color: !message.ok ? "var(--danger)" : i === 0 ? "var(--success)" : "var(--muted)" }}>{l}</p>)}
        </div>
      )}
    </section>
  );
}

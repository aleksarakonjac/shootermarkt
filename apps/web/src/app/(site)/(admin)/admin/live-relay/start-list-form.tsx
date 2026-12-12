"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { StartStatus } from "@/lib/relay-start-list-save";

/** SiusRank: Exports/10m/<EV>/3_QUAL/<EV>.Q.stl.csv — jedini fajl iz foldera takmičenja koji se šalje. */
const STL = /(?:^|\/)(A[RP]J?[MW])\.Q\.stl\.csv$/i;
const DISC: Record<string, string> = { ARM: "Puška muškarci", ARW: "Puška žene", APM: "Pištolj muškarci", APW: "Pištolj žene" };

type Found = { files: File[]; events: string[]; finals: string[]; other: string[] };

/**
 * Priprema takmičenja (docs/priprema-takmicenja.md): izabere se Exports folder iz SiusRank-a, šalju se samo startne
 * liste događaja; ispod je pregled šta je učitano. Excel/CSV tabela prijava ostaje kao rezerva.
 */
export function StartListForm({ competitions, selectedId, status, matches }: {
  competitions: { id: number; name: string; date: string; dateEnd: string | null; loaded: number }[];
  selectedId: number | null;
  status: StartStatus | null;
  /** postojeći mečevi (competition_events) izabranog takmičenja */
  matches: { date: string; name: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const comp = competitions.find((c) => c.id === selectedId) ?? null;

  function choose(id: string) {
    const q = new URLSearchParams(params);
    q.set("p", id);
    setFound(null);
    setMessage(null);
    router.push(`${pathname}?${q}`);
  }

  function pickFolder(e: ChangeEvent<HTMLInputElement>) {
    const all = [...(e.target.files ?? [])];
    const path = (f: File) => f.webkitRelativePath || f.name;
    const files = all.filter((f) => STL.test(path(f)));
    const events = files.map((f) => STL.exec(path(f))![1].toUpperCase());
    // Događaji sa finalom i događaji (folderi sa ShootEventDescriptor) koje sajt ne vodi uživo, samo za pregled.
    const evOf = (f: File) => path(f).split("/").at(-2) ?? "";
    const finals = [...new Set(all.filter((f) => /\/5_FINAL\//.test(path(f))).map((f) => path(f).split("/").at(-3) ?? ""))];
    const other = [...new Set(all.filter((f) => /ShootEventDescriptor\.txt$/.test(path(f))).map(evOf))].filter((ev) => !events.includes(ev.toUpperCase()));
    setFound({ files, events, finals, other });
    setMessage(files.length ? null : { ok: false, lines: ["U folderu nema startnih lista (<EV>.Q.stl.csv). Izaberi folder Exports iz foldera takmičenja."] });
  }

  async function send(files: File[]) {
    if (!comp) return;
    setBusy(true);
    setMessage(null);
    const lines: string[] = [];
    let ok = true;
    try {
      for (const file of files) { // jedan po jedan: svaki menja samo svoj događaj
        const body = new FormData();
        body.set("competitionId", String(comp.id));
        body.set("file", file);
        const res = await fetch("/api/admin/relay/start-list", { method: "POST", body });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) { ok = false; lines.push(`${file.name}: ${d.error ?? "Greška"}`); } else lines.push(...(d.lines ?? []));
      }
      setFound(null);
      router.refresh();
    } catch {
      ok = false;
      lines.push("Nema veze sa serverom.");
    } finally {
      setBusy(false);
      setMessage({ ok, lines });
    }
  }

  function submitFile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = new FormData(e.currentTarget).get("file");
    if (file instanceof File && file.size) send([file]).then(() => (e.target as HTMLFormElement).reset());
  }

  const seen = comp && `${shift(comp.date, -2)} – ${shift(comp.dateEnd ?? comp.date, 2)}`;
  const btn = "rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface)] disabled:opacity-40";

  return (
    <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-4 py-3">
      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">Priprema takmičenja</h2>
      <p className="mt-1 max-w-3xl text-sm text-[var(--muted)]">
        Dan pre: izaberi takmičenje i folder <b>Exports</b> iz foldera takmičenja (SiusRank). Šalju se samo startne liste
        događaja (<code>&lt;EV&gt;.Q.stl.csv</code>); baza i licenca ostaju na računaru. Uputstvo: <code>docs/priprema-takmicenja.md</code>.
      </p>

      <ol className="mt-3 space-y-3 text-sm">
        <li>
          <span className="font-semibold text-[var(--ink)]">1. Takmičenje </span>
          <select aria-label="Takmičenje" value={selectedId ?? ""} onChange={(e) => choose(e.target.value)} className="max-w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5">
            <option value="" disabled>Izaberi takmičenje</option>
            {competitions.map((c) => <option key={c.id} value={c.id}>{c.date} · {c.name}{c.loaded ? ` (učitano ${c.loaded})` : ""}</option>)}
          </select>
          {comp && <span className="ml-2 text-[var(--muted)]">Relay ga vidi {seen}.</span>}
          {comp && comp.dateEnd && comp.dateEnd > comp.date && <MatchNames key={comp.id} competitionId={comp.id} from={comp.date} to={comp.dateEnd} matches={matches} />}
        </li>

        <li>
          <span className="font-semibold text-[var(--ink)]">2. Startne liste </span>
          <label className={`${btn} inline-block cursor-pointer ${!comp || busy ? "pointer-events-none opacity-40" : ""}`}>
            Izaberi Exports folder
            <input type="file" multiple className="sr-only" disabled={!comp || busy} onChange={pickFolder} {...({ webkitdirectory: "" } as object)} />
          </label>
          {found && found.files.length > 0 && (
            <div className="mt-2 space-y-1">
              <p className="text-[var(--ink)]">Nađeno {found.files.length}: {found.events.join(", ")}.</p>
              {found.finals.length > 0 && <p className="text-[var(--muted)]">Finale: {found.finals.join(", ")}.</p>}
              {found.other.length > 0 && <p className="text-[var(--muted)]">Preskače se (nije 10m vazdušno ili nema startne liste): {found.other.join(", ")}.</p>}
              <button type="button" disabled={busy} onClick={() => send(found.files)} className={btn}>
                {busy ? "Učitavam…" : `Učitaj ${found.files.length} ${found.files.length === 1 ? "listu" : "lista"}`}
              </button>
            </div>
          )}
          <form onSubmit={submitFile} className="mt-2 flex flex-wrap items-center gap-2 text-[var(--muted)]">
            ili jedan fajl (<code>.stl.csv</code>, Excel/CSV prijava):
            <input type="file" name="file" aria-label="Fajl sa prijavama" accept=".xlsx,.xls,.csv" required disabled={!comp || busy} className="max-w-full" />
            <button type="submit" disabled={!comp || busy} className={btn}>Učitaj fajl</button>
          </form>
        </li>

        {message && (
          <li role={message.ok ? "status" : "alert"} className="space-y-1">
            {message.lines.map((l, i) => <p key={i} style={{ color: !message.ok && /Greška|nema|Nema|:/.test(l) ? "var(--danger)" : i === 0 ? "var(--success)" : "var(--muted)" }}>{l}</p>)}
          </li>
        )}

        {comp && (
          <li>
            <span className="font-semibold text-[var(--ink)]">3. Pregled</span>
            {!status || (status.events.length === 0 && status.other === 0) ? (
              <p className="text-[var(--warning)]">Ništa nije učitano za ovo takmičenje.</p>
            ) : (
              <>
                {status.events.length > 0 && (
                  <table className="mt-1 text-sm">
                    <thead className="text-left text-xs uppercase text-[var(--muted)]">
                      <tr><th className="pr-4">Događaj</th><th className="pr-4">Disciplina</th><th className="pr-4">Kategorija</th><th className="pr-4 text-right">Strelaca</th><th className="text-right">Bez profila</th></tr>
                    </thead>
                    <tbody>
                      {status.events.map((e) => (
                        <tr key={e.event}>
                          <td className="pr-4 font-mono">{e.event}</td><td className="pr-4">{DISC[e.discipline] ?? e.discipline}</td>
                          <td className="pr-4">{e.junior ? "Juniori" : "Seniori"}</td><td className="pr-4 text-right">{e.count}</td>
                          <td className="text-right" style={{ color: e.noProfile ? "var(--warning)" : undefined }}>{e.noProfile || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {status.other > 0 && <p className="mt-1 text-[var(--muted)]">Iz tabele prijava ili ručno dodeljeno: {status.other}.</p>}
                {status.noProfile.length > 0 && (
                  <p className="mt-1 text-[var(--warning)]">
                    Bez profila (po poslednjem učitavanju, {status.noProfile.length}): {status.noProfile.join(", ")}. Sredi imena pre meča ili ostavi da se napravi nov profil.
                  </p>
                )}
                {status.twoDisciplines.length > 0 && (
                  <p className="mt-1 text-[var(--muted)]">Dve discipline (SiusData ih ne svrstava sama): {status.twoDisciplines.join(", ")}.</p>
                )}
              </>
            )}
          </li>
        )}

        <li className="text-[var(--muted)]">
          <span className="font-semibold text-[var(--ink)]">4. Jutro, operater: </span>
          Relay → Ažuriraj, izaberi ovo takmičenje, SiusData po želji. Startne liste su već na sajtu.
        </li>
      </ol>
    </section>
  );
}

/** Višednevno takmičenje: svaki dan je meč; naziv po danu (npr. subota „Trofej Beograda"). */
function MatchNames({ competitionId, from, to, matches }: { competitionId: number; from: string; to: string; matches: { date: string; name: string }[] }) {
  const router = useRouter();
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 31; d = shift(d, 1)) days.push(d);
  const [names, setNames] = useState(() => Object.fromEntries(days.map((d) => [d, matches.find((m) => m.date === d)?.name ?? ""])));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch("/api/admin/relay/matches", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ competitionId, matches: days.map((date) => ({ date, name: names[date] })) }),
      });
      const d = await res.json().catch(() => ({}));
      setNote(res.ok ? { ok: true, text: "Sačuvano." } : { ok: false, text: d.error ?? "Greška" });
      if (res.ok) router.refresh();
    } catch {
      setNote({ ok: false, text: "Nema veze sa serverom." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-1">
      <p className="text-[var(--muted)]">Više dana: svaki dan je poseban meč. Prazno = „1. meč · 12.12.“.</p>
      {days.map((d, i) => (
        <label key={d} className="flex flex-wrap items-center gap-2">
          <span className="w-28 text-[var(--muted)]">{i + 1}. dan · {d.slice(8)}.{d.slice(5, 7)}.</span>
          <input value={names[d]} onChange={(e) => setNames({ ...names, [d]: e.target.value })} maxLength={300}
            placeholder={`${i + 1}. meč · ${d.slice(8)}.${d.slice(5, 7)}.`} aria-label={`Naziv meča ${d}`}
            className="w-72 max-w-full rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
        </label>
      ))}
      <div className="flex items-center gap-2">
        <button type="button" disabled={busy || days.every((d) => !names[d].trim())} onClick={save}
          className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface)] disabled:opacity-40">
          {busy ? "Čuvam…" : "Sačuvaj nazive mečeva"}
        </button>
        {note && <span role={note.ok ? "status" : "alert"} style={{ color: note.ok ? "var(--success)" : "var(--danger)" }}>{note.text}</span>}
      </div>
    </div>
  );
}

const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

"use client";

import { useRef, useState } from "react";
import { HONOR_EVENTS, type CompetitionHonor } from "@/lib/competition-honors";

type Row = { titleSr: string; titleEn: string; name: string; shooterId: string; noc: string; event: string; gender: string };

const toRow = (h: CompetitionHonor): Row => ({ ...h, shooterId: h.shooterId == null ? "" : String(h.shooterId), noc: h.noc ?? "", event: h.event ?? "", gender: h.gender ?? "" });
const EMPTY: Row = { titleSr: "", titleEn: "", name: "", shooterId: "", noc: "", event: "", gender: "" };
const input = "w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-2 py-1.5 text-sm text-[var(--ink)]";

export function CompetitionHonorsManager({ competitionId, initialHonors, initialUntil, initialTitle, initialTitleEn, initialScopes, initialLogoFramed }: { competitionId: number; initialHonors: CompetitionHonor[]; initialUntil: string | null; initialTitle: string | null; initialTitleEn: string | null; initialScopes: string[]; initialLogoFramed: boolean }) {
  const [rows, setRows] = useState<Row[]>(initialHonors.map(toRow));
  const [until, setUntil] = useState(initialUntil ?? "");
  const [title, setTitle] = useState(initialTitle ?? "");
  const [titleEn, setTitleEn] = useState(initialTitleEn ?? "");
  const [scopes, setScopes] = useState(initialScopes);
  const [logoFramed, setLogoFramed] = useState(initialLogoFramed);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const update = (index: number, patch: Partial<Row>) => setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  // ID strelca → ime, NOC i pol iz baze (+ kategorija iz oružja ako je prazna). Status po redu ispod polja.
  const [lookup, setLookup] = useState<Record<number, { ok: boolean; text: string }>>({});
  const timers = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  function changeShooterId(index: number, value: string) {
    const id = value.replace(/\D/g, "");
    update(index, { shooterId: id });
    clearTimeout(timers.current[index]);
    setLookup((current) => {
      const next = { ...current };
      delete next[index];
      return next;
    });
    if (!id) return;
    timers.current[index] = setTimeout(async () => {
      try {
        const response = await fetch(`/api/admin/shooters/${id}`);
        const json = await response.json();
        if (!response.ok) throw new Error(json.error ?? "Strelac nije pronađen");
        setRows((current) => current.map((row, i) => {
          if (i !== index || row.shooterId !== id) return row;
          const weapon = typeof json.apparatus === "string" ? (json.apparatus.includes("rifle") ? "rifle" : json.apparatus.includes("pistol") ? "pistol" : "") : "";
          const event = row.event || weapon;
          return { ...row, name: json.name, noc: json.noc ?? row.noc, gender: json.gender ?? row.gender, event };
        }));
        setLookup((current) => ({ ...current, [index]: { ok: true, text: `✓ ${json.name}${json.noc ? ` · ${json.noc}` : ""}` } }));
      } catch (error) {
        setLookup((current) => ({ ...current, [index]: { ok: false, text: error instanceof Error ? error.message : String(error) } }));
      }
    }, 400);
  }

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/admin/competitions/${competitionId}/honors`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ honors: rows, homepageUntil: until || null, title, titleEn, homepageScopes: scopes, logoFramed }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Čuvanje nije uspelo");
      setRows(json.honors.map(toRow));
      setUntil(json.homepageUntil ?? "");
      setTitle(json.title ?? "");
      setTitleEn(json.titleEn ?? "");
      setScopes(json.homepageScopes);
      setLogoFramed(json.logoFramed);
      setMessage({ ok: true, text: "Sačuvano." });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8 rounded-xl border border-[var(--border)] p-5" aria-labelledby="competition-honors-admin-title">
      <h2 id="competition-honors-admin-title" className="mb-1 text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">Priznanja</h2>
      <p className="mb-4 max-w-2xl text-xs leading-relaxed text-[var(--muted)]">
        Npr. ISSF strelci godine proglašeni na ovom takmičenju. Red = jedan dobitnik; bez imena = „uskoro“ (dok nije proglašeno). Samo naslov ploče bez redova = ploča „proglašenje uskoro“. oznaka se slaže od naziva, kategorije i pola (npr. „Puška · Žene“), prazno se preskače. Uvek se prikazuju na stranici takmičenja; na početnoj u In focus kartici ovog takmičenja do izabranog datuma (uključno). ID strelca je opcion — pravi link na profil i sam popunjava ime, NOC, pol i kategoriju (ako je prazna).
      </p>

      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-[var(--muted)]">Naslov ploče (sr) — prazno = „Priznanja + godina“<input className={input} value={title} placeholder="Athlete of the Year 2026" onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="text-xs text-[var(--muted)]">Naslov ploče (en) — prazno = isto kao sr<input className={input} value={titleEn} onChange={(e) => setTitleEn(e.target.value)} /></label>
      </div>

      <div className="flex flex-col gap-3">
        {rows.map((row, index) => (
          <div key={index} className="grid gap-2 rounded-lg border border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-[1.1fr_0.8fr_1fr_1fr_1.3fr_80px_64px_auto] lg:items-end">
            <label className="text-xs text-[var(--muted)]">Kategorija<select className={input} value={row.event} onChange={(e) => update(index, { event: e.target.value })}><option value="">—</option>{Object.entries(HONOR_EVENTS).map(([key, label]) => <option key={key} value={key}>{label.sr}</option>)}</select></label>
            <label className="text-xs text-[var(--muted)]">Pol<select className={input} value={row.gender} onChange={(e) => update(index, { gender: e.target.value })}><option value="">—</option><option value="M">Muškarci</option><option value="F">Žene</option></select></label>
            <label className="text-xs text-[var(--muted)]">Naziv (sr, opciono)<input className={input} value={row.titleSr} onChange={(e) => update(index, { titleSr: e.target.value })} /></label>
            <label className="text-xs text-[var(--muted)]">Naziv (en, opciono)<input className={input} value={row.titleEn} onChange={(e) => update(index, { titleEn: e.target.value })} /></label>
            <label className="text-xs text-[var(--muted)]">Ime i prezime (prazno = uskoro)<input className={input} value={row.name} onChange={(e) => update(index, { name: e.target.value })} /></label>
            <label className="text-xs text-[var(--muted)]">ID strelca<input className={input} inputMode="numeric" value={row.shooterId} onChange={(e) => changeShooterId(index, e.target.value)} aria-describedby={lookup[index] ? `honor-shooter-${index}` : undefined} />
              {lookup[index] && <span id={`honor-shooter-${index}`} role={lookup[index].ok ? "status" : "alert"} className={`mt-0.5 block truncate ${lookup[index].ok ? "text-[var(--ink)]" : "text-red-700"}`}>{lookup[index].text}</span>}
            </label>
            <label className="text-xs text-[var(--muted)]">NOC<input className={input} maxLength={3} value={row.noc} onChange={(e) => update(index, { noc: e.target.value.toUpperCase() })} /></label>
            <button type="button" onClick={() => { setRows((current) => current.filter((_, i) => i !== index)); setLookup({}); }} className="min-h-9 text-xs font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-red-600">Ukloni</button>
          </div>
        ))}
        <button type="button" onClick={() => setRows((current) => [...current, EMPTY])} className="self-start text-sm font-semibold text-[var(--rank-accent)] hover:underline">+ Dodaj priznanje</button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-[var(--muted)]">Na početnoj do (prazno = ne prikazuj)
          <input type="date" className={input} value={until} onChange={(e) => setUntil(e.target.value)} />
        </label>
        <label className="flex min-h-9 items-center gap-1.5 text-sm text-[var(--ink)]">
          <input type="checkbox" checked={logoFramed} onChange={(e) => setLogoFramed(e.target.checked)} />
          Logo u belom boxu
        </label>
        <fieldset className="flex items-center gap-3 text-xs text-[var(--muted)]">
          <legend className="sr-only">Scope početne</legend>
          {([["srb", "Srbija"], ["issf", "ISSF"]] as const).map(([scope, label]) => (
            <label key={scope} className="flex min-h-9 items-center gap-1.5 text-sm text-[var(--ink)]">
              <input type="checkbox" checked={scopes.includes(scope)} onChange={(e) => setScopes((current) => e.target.checked ? [...current, scope] : current.filter((s) => s !== scope))} />
              {label}
            </label>
          ))}
        </fieldset>
        <button type="button" disabled={busy} onClick={() => void save()} className="rounded-md bg-[var(--brand-primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {busy ? "Čuvam…" : "Sačuvaj priznanja"}
        </button>
        {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-[var(--ink)]" : "text-red-700"}`}>{message.text}</p>}
      </div>
    </section>
  );
}

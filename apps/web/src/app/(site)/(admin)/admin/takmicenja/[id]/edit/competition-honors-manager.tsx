"use client";

import { useEffect, useId, useRef, useState } from "react";
import { displayNoc } from "@shootermarkt/db/noc-list";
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
        Npr. ISSF strelci godine proglašeni na ovom takmičenju. Red = jedan dobitnik; bez imena = „uskoro“ (dok nije proglašeno). Samo naslov ploče bez redova = ploča „proglašenje uskoro“. oznaka se slaže od naziva, kategorije i pola (npr. „Puška · Žene“), prazno se preskače. Uvek se prikazuju na stranici takmičenja; na početnoj u In focus kartici ovog takmičenja do izabranog datuma (uključno). Ime: kucaj i izaberi strelca iz baze — pravi link na profil i sam popunjava NOC, pol i kategoriju (ako je prazna); bez izbora ostaje samo tekst (strelac van baze).
      </p>

      <div className="mb-4 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-[var(--muted)]">Naslov ploče (sr) — prazno = „Priznanja + godina“<input className={input} value={title} placeholder="Athlete of the Year 2026" onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="text-xs text-[var(--muted)]">Naslov ploče (en) — prazno = isto kao sr<input className={input} value={titleEn} onChange={(e) => setTitleEn(e.target.value)} /></label>
      </div>

      <div className="flex flex-col gap-3">
        {rows.map((row, index) => (
          <div key={index} className="grid gap-2 rounded-lg border border-[var(--border)] p-3 sm:grid-cols-2 lg:grid-cols-[1.1fr_0.8fr_1fr_1fr_1.6fr_64px_auto] lg:items-end">
            <label className="text-xs text-[var(--muted)]">Kategorija<select className={input} value={row.event} onChange={(e) => update(index, { event: e.target.value })}><option value="">—</option>{Object.entries(HONOR_EVENTS).map(([key, label]) => <option key={key} value={key}>{label.sr}</option>)}</select></label>
            <label className="text-xs text-[var(--muted)]">Pol<select className={input} value={row.gender} onChange={(e) => update(index, { gender: e.target.value })}><option value="">—</option><option value="M">Muškarci</option><option value="F">Žene</option></select></label>
            <label className="text-xs text-[var(--muted)]">Naziv (sr, opciono)<input className={input} value={row.titleSr} onChange={(e) => update(index, { titleSr: e.target.value })} /></label>
            <label className="text-xs text-[var(--muted)]">Naziv (en, opciono)<input className={input} value={row.titleEn} onChange={(e) => update(index, { titleEn: e.target.value })} /></label>
            <ShooterNameField row={row} onChange={(patch) => update(index, patch)} />
            <label className="text-xs text-[var(--muted)]">NOC<input className={input} maxLength={3} value={row.noc} onChange={(e) => update(index, { noc: e.target.value.toUpperCase() })} /></label>
            <button type="button" onClick={() => setRows((current) => current.filter((_, i) => i !== index))} className="min-h-9 text-xs font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-red-600">Ukloni</button>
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

type ShooterHit = { id: number; firstName: string; lastName: string; nationality: string | null; gender: string | null; apparatus: string | null; birthYear: number | null; clubName: string | null };

const weaponOf = (apparatus: string | null) => (apparatus?.includes("rifle") ? "rifle" : apparatus?.includes("pistol") ? "pistol" : "");

/** Ime dobitnika kao pretraga strelaca: izbor iz baze povezuje profil (shooterId) i popunjava NOC, pol i kategoriju; slobodan tekst = strelac van baze. */
function ShooterNameField({ row, onChange }: { row: Row; onChange: (patch: Partial<Row>) => void }) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  // Rezultat pamti upit za koji je stigao: dok se ne poklopi sa trenutnim tekstom, pretraga je u toku.
  const [result, setResult] = useState<{ q: string; hits: ShooterHit[] }>({ q: "", hits: [] });
  const [active, setActive] = useState(0);
  const query = row.name.trim();
  const linked = row.shooterId !== "";
  const searching = result.q !== query;
  const hits = searching ? [] : result.hits;
  const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (!open || linked || query.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      let found: ShooterHit[] = [];
      try {
        const response = await fetch(`/api/admin/shooters?q=${encodeURIComponent(query)}`);
        if (response.ok) found = ((await response.json()) as ShooterHit[]).slice(0, 8);
      } catch { /* mreža: prazna lista, ime ostaje kao tekst */ }
      if (!cancelled) { setResult({ q: query, hits: found }); setActive(0); }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, open, linked]);

  function pick(hit: ShooterHit) {
    const noc = displayNoc(hit.nationality);
    onChange({
      name: `${hit.firstName} ${hit.lastName}`,
      shooterId: String(hit.id),
      ...(noc ? { noc } : {}),
      ...(hit.gender === "M" || hit.gender === "F" ? { gender: hit.gender } : {}),
      ...(!row.event && weaponOf(hit.apparatus) ? { event: weaponOf(hit.apparatus) } : {}),
    });
    setOpen(false);
  }

  const showList = open && !linked && query.length >= 2;
  return (
    <div className="relative text-xs text-[var(--muted)]">
      <label htmlFor={`${listId}-input`}>Ime i prezime (prazno = uskoro)</label>
      <input
        id={`${listId}-input`}
        className={input}
        value={row.name}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={`${listId}-list`}
        aria-activedescendant={showList && hits[active] ? `${listId}-${hits[active].id}` : undefined}
        placeholder="Kucaj ime za pretragu…"
        autoComplete="off"
        // Promena teksta raskida vezu sa profilom: ime više ne mora da pripada izabranom strelcu.
        onChange={(e) => { onChange({ name: e.target.value, shooterId: "" }); setOpen(true); }}
        onFocus={() => { clearTimeout(blurTimer.current); setOpen(true); }}
        onBlur={() => { blurTimer.current = setTimeout(() => setOpen(false), 150); }}
        onKeyDown={(e) => {
          if (!showList || hits.length === 0) { if (e.key === "Escape") setOpen(false); return; }
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (i + 1) % hits.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (i - 1 + hits.length) % hits.length); }
          else if (e.key === "Enter") { e.preventDefault(); pick(hits[active]); }
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {linked && (
        <span className="mt-0.5 flex items-center gap-1.5 text-[var(--ink)]">
          <span className="truncate">✓ Povezan s profilom #{row.shooterId}{row.noc ? ` · ${row.noc}` : ""}</span>
          <button type="button" onClick={() => onChange({ shooterId: "" })} className="shrink-0 font-semibold text-[var(--muted)] underline underline-offset-2 hover:text-[var(--ink)]">Raskini</button>
        </span>
      )}
      {showList && (
        <ul id={`${listId}-list`} role="listbox" aria-label="Strelci" className="absolute left-0 right-0 top-full z-20 mt-1 max-h-72 min-w-[16rem] overflow-auto rounded-md border border-[var(--border-strong)] bg-[var(--bg)] py-1 shadow-lg">
          {hits.length === 0 && <li className="px-3 py-2 text-[var(--muted)]">{searching ? "Tražim…" : "Nema strelca u bazi — ostaje kao tekst"}</li>}
          {hits.map((hit, i) => {
            const noc = displayNoc(hit.nationality);
            return (
              <li
                key={hit.id}
                id={`${listId}-${hit.id}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => { e.preventDefault(); pick(hit); }}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer items-baseline gap-2 px-3 py-1.5 text-sm ${i === active ? "bg-[var(--surface-2)]" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate text-[var(--ink)]">{hit.firstName} {hit.lastName}</span>
                <span className="shrink-0 font-[family-name:var(--font-jetbrains-mono)] text-xs font-semibold text-[var(--ink)]">{noc ?? "—"}</span>
                <span className="w-28 shrink-0 truncate text-right text-xs text-[var(--muted)]">{[hit.birthYear, hit.clubName].filter(Boolean).join(" · ")}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

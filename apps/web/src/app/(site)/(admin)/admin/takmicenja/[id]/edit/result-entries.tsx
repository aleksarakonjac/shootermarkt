"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { AgeCategory, ResultFix, Shot } from "@shootermarkt/db/schema";
import type { DeletedEntry, ResultEntry } from "@/app/api/admin/competitions/[id]/results/entries/route";
import { categoryLabel } from "@/lib/match-name";
import { ShooterSearch } from "../../../live-relay/shooter-search";

const CATEGORIES: AgeCategory[] = ["pionir", "kadet", "mladji_junior", "junior", "mladji_senior", "senior", "master", "open"];
const REMARKS = ["DNS", "DNF", "DSQ"];
const field = "rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-sm";
const button = "rounded-md border border-[var(--border)] px-3 py-1 text-xs font-semibold hover:bg-[var(--surface-2)] transition-colors disabled:opacity-50";

type Props = { competitionId: number; disciplineId: number; eventId: number | null; category: string; onChanged: () => void };
type Send = (method: "PATCH" | "POST" | "DELETE", body: object) => Promise<{ ok: boolean; error?: string; canSwap?: boolean }>;

/** Strelci jedne grupe rezultata: ispravka grupe, strelca, skora i oznake, brisanje i otključavanje. */
export function ResultEntries({ competitionId, disciplineId, eventId, category, onChanged }: Props) {
  const router = useRouter();
  const [data, setData] = useState<{ entries: ResultEntry[]; deleted: DeletedEntry[] } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/admin/competitions/${competitionId}/results/entries`;

  const load = useCallback(async () => {
    const q = new URLSearchParams({ disciplineId: String(disciplineId), category, ...(eventId ? { eventId: String(eventId) } : {}) });
    try {
      const res = await fetch(`${url}?${q}`);
      if (!res.ok) throw new Error();
      setData(await res.json());
    } catch {
      setError("Spisak nije učitan. Osveži stranicu.");
    }
  }, [url, disciplineId, eventId, category]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- učitavanje sa servera
  useEffect(() => { void load(); }, [load]);

  const send: Send = async (method, body) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: json.error ?? "Čuvanje nije uspelo. Pokušaj ponovo.", canSwap: json.canSwap };
      setEditing(null);
      await load();
      onChanged();
      router.refresh();
      return { ok: true };
    } catch {
      return { ok: false, error: "Nema veze sa sajtom. Pokušaj ponovo." };
    } finally {
      setBusy(false);
    }
  };
  const unlock = async (correctionId: number) => setError((await send("POST", { correctionId })).error ?? null);

  return (
    <div className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2">
      {error && <p role="alert" className="mb-2 text-sm text-[var(--danger)]">{error}</p>}
      {!data && !error && <p className="text-sm text-[var(--muted)]">Učitavam…</p>}
      <ul className="divide-y divide-[var(--border)]">
        {data?.entries.map((e) => (
          <li key={e.id} className="py-1.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="w-7 shrink-0 text-right tabular-nums text-[var(--muted)]">{e.qualRank ?? "–"}</span>
              <span className="min-w-40 flex-1 text-[var(--ink)]">
                <span className="font-semibold">{e.lastName} {e.firstName}</span>
                {e.live && <span className="text-[var(--muted)]"> · puca</span>}
                {e.correctionId && (
                  <span className="block text-xs text-[var(--muted)]">
                    Ručno ispravljeno{e.from ? `, izvor: ${e.from.name}, ${categoryLabel(e.from.category, "sr")}` : ""}
                  </span>
                )}
              </span>
              <span className="tabular-nums">{e.qualTotal ?? "–"}{e.qualInners != null ? ` (${e.qualInners}x)` : ""}{e.qualRemark ? ` ${e.qualRemark}` : ""}</span>
              {(e.finalTotal || e.finalRank || e.finalRemark) && (
                <span className="tabular-nums text-[var(--muted)]">finale {e.finalRank ? `${e.finalRank}. ` : ""}{e.finalTotal ?? ""}{e.finalRemark ? ` ${e.finalRemark}` : ""}</span>
              )}
              <span className="flex gap-2">
                {e.correctionId && <button type="button" className={button} disabled={busy} title="Vraća staru vrednost, a Relay ponovo upisuje svoju" onClick={() => void unlock(e.correctionId!)}>Otključaj</button>}
                <button type="button" className={button} aria-expanded={editing === e.id} onClick={() => setEditing(editing === e.id ? null : e.id)}>{editing === e.id ? "Zatvori" : "Ispravi"}</button>
              </span>
            </div>
            {editing === e.id && <EntryForm entry={e} busy={busy} send={send} url={url} />}
          </li>
        ))}
      </ul>
      {!!data?.deleted.length && (
        <div className="mt-2 border-t border-[var(--border)] pt-2 text-sm">
          <p className="text-xs text-[var(--muted)]">Obrisani. Relay ih ne vraća dok ne dozvoliš.</p>
          {data.deleted.map((d) => (
            <p key={d.correctionId} className="mt-1 flex items-center justify-between gap-3">
              <span>{d.name}</span>
              <button type="button" className={button} disabled={busy} onClick={() => void unlock(d.correctionId)}>Dozvoli ponovni upis</button>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
const round1 = (n: number) => Math.round(n * 10) / 10;
const sum = (list: (number | null)[]) => round1(list.reduce<number>((a, b) => a + (b ?? 0), 0));

function EntryForm({ entry, busy, send, url }: { entry: ResultEntry; busy: boolean; send: Send; url: string }) {
  const [category, setCategory] = useState(entry.category);
  const [shooter, setShooter] = useState<{ id: number; name: string } | null>(null);
  const [text, setText] = useState({
    qualTotal: entry.qualTotal ?? "", qualInners: entry.qualInners?.toString() ?? "", qualRemark: entry.qualRemark ?? "",
    finalTotal: entry.finalTotal ?? "", finalRank: entry.finalRank?.toString() ?? "", finalRemark: entry.finalRemark ?? "",
  });
  const [series, setSeries] = useState(entry.qualSeries.map(String));
  // Pogoci se učitavaju tek na zahtev; menja se vrednost, koordinate ostaju.
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [shotText, setShotText] = useState<Record<number, string>>({});
  const [shotsState, setShotsState] = useState<"idle" | "loading" | "none" | "error">("idle");
  const [confirm, setConfirm] = useState<"delete" | "swap" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasFinal = !!(entry.finalTotal || entry.finalRank || entry.finalRemark);

  // Šalju se samo promenjena polja: ostala nastavljaju da stižu sa Relay-a.
  const values: Record<string, string | number | null> = {};
  for (const k of ["qualTotal", "finalTotal"] as const) if (num(text[k]) !== num(entry[k] ?? "")) values[k] = num(text[k]);
  for (const k of ["qualInners", "finalRank"] as const) if (num(text[k]) !== entry[k]) values[k] = num(text[k]);
  for (const k of ["qualRemark", "finalRemark"] as const) if ((text[k] || null) !== entry[k]) values[k] = text[k] || null;
  const seriesNum = series.map(num);
  if (seriesNum.some((v, i) => v !== (entry.qualSeries[i] ?? null)) || series.length !== entry.qualSeries.length) values.qualSeries = seriesNum as never;
  const shotFix = Object.fromEntries((shots ?? []).filter((x) => shotText[x.n] !== undefined && num(shotText[x.n]) !== x.s).map((x) => [x.n, num(shotText[x.n])]));
  if (Object.keys(shotFix).length > 0) values.qualShots = shotFix as never;
  const invalid = Object.values(values).some((v) => Number.isNaN(v)) || seriesNum.some((v) => v === null || Number.isNaN(v))
    || Object.values(shotFix).some((v) => v === null || Number.isNaN(v) || v < 0 || v > 10.9);

  async function loadShots() {
    setShotsState("loading");
    try {
      const res = await fetch(`${url}?shotsOf=${entry.id}`);
      if (!res.ok) throw new Error();
      const { shots: list } = (await res.json()) as { shots: Shot[] };
      setShots(list);
      setShotsState(list.length ? "idle" : "none");
    } catch {
      setShotsState("error");
    }
  }
  /** Nov zbir serije iz njenih pogodaka (kad su svi tu), pa ukupan rezultat iz serija. */
  function changeShot(n: number, value: string) {
    const nextText = { ...shotText, [n]: value };
    setShotText(nextText);
    const shot = shots!.find((x) => x.n === n)!;
    const group = shots!.filter((x) => x.g === shot.g);
    const nextSeries = [...series];
    if (group.length === 10 && shot.g < nextSeries.length) nextSeries[shot.g] = String(sum(group.map((x) => num(nextText[x.n] ?? String(x.s)))));
    changeSeries(nextSeries);
  }
  function changeSeries(next: string[]) {
    setSeries(next);
    if (next.length > 0) setText((t) => ({ ...t, qualTotal: String(sum(next.map(num))) }));
  }
  const changed = Object.keys(values).length > 0 || category !== entry.category || !!shooter;

  async function save(swap = false) {
    if (invalid) return setError("Unesi broj, na primer 612,4 (pogodak od 0 do 10,9).");
    setError(null);
    setConfirm(null);
    const res = await send("PATCH", {
      resultId: entry.id, swap, values: values as ResultFix,
      ...(category !== entry.category ? { category } : {}), ...(shooter ? { shooterId: shooter.id } : {}),
    });
    if (res.canSwap) setConfirm("swap");
    else if (!res.ok) setError(res.error ?? null);
  }
  async function remove() {
    const res = await send("DELETE", { resultId: entry.id });
    if (!res.ok) setError(res.error ?? null);
  }

  const input = (k: keyof typeof text, label: string) => (
    <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
      {label}
      <input className={`${field} w-24 text-[var(--ink)]`} inputMode="decimal" value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
    </label>
  );
  const remark = (k: "qualRemark" | "finalRemark", label: string) => (
    <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
      {label}
      <select className={`${field} text-[var(--ink)]`} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })}>
        <option value="">bez oznake</option>
        {[...new Set([...REMARKS, ...(entry[k] ? [entry[k]] : [])])].map((r) => <option key={r}>{r}</option>)}
      </select>
    </label>
  );

  return (
    <div className="my-2 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">
          Grupa
          <select className={`${field} text-[var(--ink)]`} value={category} onChange={(e) => setCategory(e.target.value as AgeCategory)}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{categoryLabel(c, "sr")}</option>)}
          </select>
        </label>
        {input("qualTotal", "Rezultat")}
        {input("qualInners", "Unutrašnje")}
        {remark("qualRemark", "Oznaka")}
      </div>
      {series.length > 0 && (
        <div className="text-xs text-[var(--muted)]">
          <p className="mb-1">Serije (menja i ukupan rezultat)</p>
          <div className="flex flex-wrap gap-2">
            {series.map((v, i) => (
              <label key={i} className="flex flex-col gap-1">
                S{i + 1}
                <input className={`${field} w-20 text-[var(--ink)]`} inputMode="decimal" value={v} onChange={(e) => changeSeries(series.map((x, j) => (j === i ? e.target.value : x)))} />
              </label>
            ))}
          </div>
        </div>
      )}
      <div className="text-xs text-[var(--muted)]">
        {!shots && shotsState !== "none" && (
          <button type="button" className={button} disabled={shotsState === "loading"} onClick={() => void loadShots()}>
            {shotsState === "loading" ? "Učitavam pogotke…" : shotsState === "error" ? "Pogoci nisu učitani, pokušaj ponovo" : "Ispravi pogotke"}
          </button>
        )}
        {shotsState === "none" && <p>Za ovaj rezultat nemamo pogotke.</p>}
        {shots && shots.length > 0 && (
          <div className="space-y-2">
            <p>Pogoci (menjaju seriju kad su svi hici serije tu)</p>
            {[...new Set(shots.map((x) => x.g))].map((g) => (
              <div key={g} className="flex flex-wrap items-end gap-1">
                <span className="w-8 pb-1">S{g + 1}</span>
                {shots.filter((x) => x.g === g).map((x) => (
                  <label key={x.n} className="flex flex-col items-center gap-0.5">
                    {x.n}
                    <input className={`${field} w-14 px-1 text-center text-[var(--ink)]`} inputMode="decimal" aria-label={`Hitac ${x.n}`}
                      value={shotText[x.n] ?? String(x.s)} onChange={(e) => changeShot(x.n, e.target.value)} />
                  </label>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      {hasFinal && (
        <div className="flex flex-wrap items-end gap-3">
          {input("finalRank", "Mesto u finalu")}
          {input("finalTotal", "Finale")}
          {remark("finalRemark", "Oznaka u finalu")}
        </div>
      )}
      <div className="text-sm">
        <p className="mb-1 text-xs text-[var(--muted)]">Rezultat pripada drugom strelcu</p>
        {shooter
          ? <p className="flex items-center gap-3"><span className="font-semibold">{shooter.name}</span><button type="button" className={button} onClick={() => { setShooter(null); setConfirm(null); }}>Poništi</button></p>
          : <ShooterSearch excludeId={entry.shooterId} onPick={(id, name) => setShooter({ id, name: name ?? `#${id}` })} label="Nađi pravog strelca" placeholder="Ime strelca ili #id" action="Izaberi strelca" />}
      </div>
      {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
      {confirm === "swap" && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span>{shooter?.name} već ima rezultat u ovoj grupi. Da zamenim strelce u ta dva rezultata?</span>
          <button type="button" className={button} disabled={busy} onClick={() => void save(true)}>Zameni</button>
          <button type="button" className={button} onClick={() => setConfirm(null)}>Otkaži</button>
        </div>
      )}
      {confirm === "delete" && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span>Obrisati rezultat i hice za {entry.lastName} {entry.firstName}? Ne mogu da se vrate, osim ako ih Relay ponovo pošalje.</span>
          <button type="button" className="rounded-md bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50" disabled={busy} onClick={() => void remove()}>Da, obriši</button>
          <button type="button" className={button} onClick={() => setConfirm(null)}>Otkaži</button>
        </div>
      )}
      {!confirm && (
        <div className="flex items-center justify-between gap-3">
          <button type="button" className={button} disabled={busy || !changed} onClick={() => void save()}>{busy ? "Čuvam…" : "Sačuvaj ispravku"}</button>
          <button type="button" className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={() => setConfirm("delete")}>Obriši rezultat</button>
        </div>
      )}
    </div>
  );
}

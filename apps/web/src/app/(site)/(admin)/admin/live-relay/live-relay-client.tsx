"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MergeShootersModal } from "../strelci/[id]/MergeShootersModal";
import { ProfileCell } from "../strelci/nepovezani/unlinked-client";

export type RelayUnitView = {
  unitCode: string;
  discipline: string | null;
  category: string | null; // null = grupa koju relay ne prepoznaje → ne upisuje se
  group: string | null;
  phase: string | null;
  eventName: string | null;
  status: string;
  version: number;
  ago: number;
  rows: Array<{ rank: number | null; bib: string | null; name: string; organisation: string | null; total: number | null; inners: number | null; shotNum: number | null; mark: string | null }>;
};

export type RelayIssueRow = {
  id: number;
  message: string;
  createdAt: string;
  resolved: boolean;
  shooterId: number | null; // null = profil spojen/obrisan
  firstName: string | null;
  lastName: string | null;
  nationality: string | null;
  gender: string | null;
  birthYear: number | null;
  clubId: number | null;
  verified: boolean | null;
  suggestedId: number | null;
  suggestedName: string | null;
};

const PHASE: Record<string, string> = { qual: "Kvalifikacije", final: "Finale" };
const CATEGORY: Record<string, string> = { senior: "Seniori", junior: "Juniori", mladji_junior: "Mlađi juniori", kadet: "Kadeti" };
const btn = "rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)] hover:bg-[var(--surface)] disabled:opacity-40";
const card = "rounded-lg border border-[var(--border)] bg-[var(--bg)]";
const h2 = "mb-3 text-xs font-bold uppercase tracking-wider text-[var(--muted)]";

const since = (s: number) => (s < 60 ? `pre ${s} s` : s < 3600 ? `pre ${Math.round(s / 60)} min` : `pre ${Math.round(s / 3600)} h`);

export function LiveRelayClient({
  competition, online, lastSeen, units, issues, clubs,
}: {
  competition: { id: number; name: string; date: string };
  online: boolean;
  lastSeen: number;
  units: RelayUnitView[];
  issues: RelayIssueRow[];
  clubs: { id: number; name: string }[];
}) {
  const router = useRouter();
  const [merge, setMerge] = useState<{ issueId: number; keepId: number; otherId: number } | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Dok agent šalje, stranica se sama osvežava (server komponenta → novi podaci, stanje forme ostaje).
  useEffect(() => {
    if (!online || merge) return;
    const t = setInterval(() => router.refresh(), 10_000);
    return () => clearInterval(t);
  }, [online, merge, router]);

  async function resolve(id: number, resolved: boolean) {
    setError(null);
    const res = await fetch(`/api/admin/relay/issues/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolved }),
    });
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error ?? "Greška");
    router.refresh();
  }

  const open = issues.filter((i) => !i.resolved);
  const done = issues.filter((i) => i.resolved);
  const shown = showResolved ? issues : open;

  return (
    <div className="space-y-8">
      <section className={`${card} flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3`}>
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: online ? "var(--success)" : "var(--danger)" }} />
          <span className="font-semibold text-[var(--ink)]">{online ? "Agent šalje" : "Agent ne šalje"}</span>
          <span className="text-sm text-[var(--muted)]">poslednji kontakt {since(lastSeen)}</span>
        </div>
        <div className="text-sm text-[var(--muted)]">{competition.name} · {competition.date}</div>
        <div className="ml-auto flex gap-3 text-sm">
          <a href={`/sr/srb/takmicenja/${competition.id}`} target="_blank" rel="noreferrer" className="text-[var(--brand-primary)] hover:underline">Javna stranica ↗</a>
          <a href={`/admin/takmicenja/${competition.id}`} className="text-[var(--brand-primary)] hover:underline">Uredi takmičenje</a>
        </div>
      </section>

      <section>
        <h2 className={h2}>Strelci za proveru {open.length > 0 && <span className="text-[var(--warning)]">· {open.length} otvoreno</span>}</h2>
        {error && <p role="alert" className="mb-2 text-sm text-[var(--danger)]">{error}</p>}
        {shown.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">{issues.length ? "Sve je rešeno." : "Relay nije pravio nove strelce na ovom takmičenju."}</p>
        ) : (
          <div className={`${card} divide-y divide-[var(--border)]`}>
            {shown.map((i) => (
              <IssueRow key={i.id} issue={i} clubs={clubs} onResolve={resolve}
                onMerge={(keepId) => i.shooterId && setMerge({ issueId: i.id, keepId, otherId: i.shooterId })} />
            ))}
          </div>
        )}
        {done.length > 0 && (
          <button type="button" onClick={() => setShowResolved((v) => !v)} className="mt-2 text-xs text-[var(--muted)] hover:text-[var(--ink)]">
            {showResolved ? "Sakrij rešene" : `Prikaži rešene (${done.length})`}
          </button>
        )}
      </section>

      <section>
        <h2 className={h2}>Rang liste sa SiusRank-a</h2>
        {units.length === 0 && <p className="text-sm text-[var(--muted)]">Nema podataka.</p>}
        <div className="space-y-3">
          {units.map((u) => <UnitTable key={u.unitCode} unit={u} />)}
        </div>
      </section>

      {merge && (
        <MergeShootersModal
          keepId={merge.keepId}
          otherId={merge.otherId}
          onClose={() => setMerge(null)}
          onDone={async () => {
            const issueId = merge.issueId;
            setMerge(null);
            await resolve(issueId, true);
          }}
        />
      )}
    </div>
  );
}

function IssueRow({ issue: i, clubs, onResolve, onMerge }: {
  issue: RelayIssueRow;
  clubs: { id: number; name: string }[];
  onResolve: (id: number, resolved: boolean) => void;
  onMerge: (keepId: number) => void;
}) {
  const [manual, setManual] = useState("");
  const manualId = Number(manual.replace(/^#/, ""));
  const time = new Date(i.createdAt).toLocaleString("sr-RS", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

  return (
    <div className={`grid gap-3 px-4 py-3 md:grid-cols-[1fr_15rem] ${i.resolved ? "opacity-60" : ""}`}>
      <div className="min-w-0 space-y-2">
        <p className="text-sm text-[var(--ink)]"><span className="mr-2 text-xs text-[var(--subtle)]">{time}</span>{i.message}</p>
        {i.shooterId ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <a href={`/admin/strelci/${i.shooterId}`} target="_blank" rel="noreferrer" className="font-semibold text-[var(--ink)] hover:text-[var(--brand-primary)]">
              {i.lastName} {i.firstName} #{i.shooterId}
            </a>
            {i.suggestedId && (
              <button type="button" className={btn} onClick={() => onMerge(i.suggestedId!)}>
                Spoji sa {i.suggestedName} #{i.suggestedId}
              </button>
            )}
            <span className="flex items-center gap-1">
              <input
                aria-label="ID strelca za spajanje"
                value={manual}
                onChange={(e) => setManual(e.target.value.replace(/[^\d#]/g, ""))}
                placeholder="#id"
                className="w-20 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-1"
              />
              <button type="button" className={btn} disabled={!Number.isInteger(manualId) || manualId <= 0 || manualId === i.shooterId} onClick={() => onMerge(manualId)}>
                Spoji
              </button>
            </span>
            {i.resolved
              ? <button type="button" className={btn} onClick={() => onResolve(i.id, false)}>Vrati u otvorene</button>
              : <button type="button" className={btn} onClick={() => onResolve(i.id, true)}>U redu, rešeno</button>}
          </div>
        ) : (
          <p className="text-xs text-[var(--muted)]">
            Profil je spojen ili obrisan.{" "}
            {!i.resolved && <button type="button" className={btn} onClick={() => onResolve(i.id, true)}>Označi rešeno</button>}
          </p>
        )}
      </div>
      {i.shooterId && (
        <ProfileCell
          row={{ id: i.shooterId, clubId: i.clubId, gender: i.gender, birthYear: i.birthYear, nationality: i.nationality, verified: !!i.verified }}
          clubs={clubs}
        />
      )}
    </div>
  );
}

function UnitTable({ unit: u }: { unit: RelayUnitView }) {
  const live = u.status === "LIVE";
  return (
    <details open={live} className={card}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
        <span className="font-semibold text-[var(--ink)]">{u.discipline ?? "?"} · {u.category ? CATEGORY[u.category] ?? u.category : "?"}{u.group ? ` (${u.group})` : ""} · {PHASE[u.phase ?? ""] ?? u.phase ?? "?"}</span>
        <span className="rounded-full px-2 py-0.5 text-xs font-semibold" style={{ background: "var(--surface-2)", color: live ? "var(--brand-primary)" : "var(--muted)" }}>{u.status}</span>
        <span className="text-xs text-[var(--subtle)]">{u.rows.length} strelaca · v{u.version} · {since(u.ago)}</span>
        {!u.discipline && <span className="text-xs text-[var(--danger)]">disciplina nije prepoznata: {u.eventName ?? u.unitCode}</span>}
        {u.discipline && !u.category && <span className="text-xs text-[var(--danger)]">grupa „{u.group}“ nije prepoznata — rezultati se ne upisuju</span>}
      </summary>
      <div className="overflow-x-auto border-t border-[var(--border)]">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-[var(--muted)]">
              <th className="px-4 py-1.5 font-semibold">#</th>
              <th className="px-2 py-1.5 font-semibold">Br.</th>
              <th className="px-2 py-1.5 font-semibold">Strelac</th>
              <th className="px-2 py-1.5 font-semibold">Org.</th>
              <th className="px-2 py-1.5 text-right font-semibold">Rezultat</th>
              <th className="px-2 py-1.5 text-right font-semibold">Hitaca</th>
              <th className="px-4 py-1.5 font-semibold" />
            </tr>
          </thead>
          <tbody className="font-[family-name:var(--font-jetbrains-mono)] text-[0.8rem]">
            {u.rows.map((r, idx) => (
              <tr key={`${r.bib}-${idx}`} className="border-t border-[var(--border)]">
                <td className="px-4 py-1">{r.rank ?? "—"}</td>
                <td className="px-2 py-1 text-[var(--muted)]">{r.bib ?? ""}</td>
                <td className="px-2 py-1 font-[family-name:var(--font-plus-jakarta)] text-[var(--ink)]">{r.name}</td>
                <td className="px-2 py-1 text-[var(--muted)]">{r.organisation ?? ""}</td>
                <td className="px-2 py-1 text-right">{r.total ?? "—"}{r.inners != null ? <span className="text-[var(--muted)]"> {r.inners}x</span> : null}</td>
                <td className="px-2 py-1 text-right text-[var(--muted)]">{r.shotNum ?? ""}</td>
                <td className="px-4 py-1 font-semibold">{r.mark ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

import { db } from "@shootermarkt/db";
import { clubs, competitionEvents, competitions, relayIssues, relaySnapshots, shooters } from "@shootermarkt/db/schema";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, gte, isNull, lte, ne, sql } from "drizzle-orm";
import Link from "next/link";
import type { Metadata } from "next";
import type { LiveUnit } from "@shootermarkt/sius-relay/odf";
import { GROUP_ISSUE, mergeLive, MQTT_UNIT, relayCategory, START_UNIT } from "@/lib/relay";
import { LiveRelayClient, type RelayIssueRow, type RelayUnitView } from "./live-relay-client";
import { UngroupedForm, type UngroupedRow } from "./ungrouped-form";
import { StartListForm } from "./start-list-form";
import { startStatus } from "@/lib/relay-start-list-save";

export const metadata: Metadata = { title: "Admin · Live relay" };

/** Agent ponovo šalje sve na ~30 s; duže od ovoga bez kontakta = agent ugašen ili bez interneta. */
const ONLINE_SECONDS = 90;

/** Datum (YYYY-MM-DD) pomeren za `offset` dana od danas. */
function day(offset: number) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

// Takmičenja koja šalje sius-relay agent (laptop SIUS operatera): stanje agenta, live rang liste i
// poruke o strelcima (novi profil, mogući duplikat, nepoznata nacija) sa akcijama na jednom mestu.
export default async function LiveRelayPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const lastAt = sql<Date>`max(${relaySnapshots.receivedAt})`;
  const list = await db
    .select({
      id: competitions.id,
      name: competitions.name,
      date: competitions.date,
      // starost u sekundama po satu baze (isti sat kao received_at)
      ago: sql<number>`extract(epoch from now() - max(${relaySnapshots.receivedAt}))::int`,
      open: sql<number>`(select count(*)::int from ${relayIssues} ri where ri.competition_id = ${competitions.id} and ri.resolved_at is null)`,
    })
    .from(relaySnapshots)
    .innerJoin(competitions, eq(relaySnapshots.competitionId, competitions.id))
    .where(ne(relaySnapshots.unitCode, START_UNIT))
    .groupBy(competitions.id)
    .orderBy(desc(lastAt))
    .limit(30);

  const selected = list.find((c) => String(c.id) === sp.c) ?? list[0];

  // Takmičenja na koja relay sme da šalje (isti uslov kao lista u agentu), za učitavanje prijava unapred.
  const upcoming = await db
    .select({
      id: competitions.id,
      name: sql<string>`coalesce(${competitions.nameSr}, ${competitions.name})`,
      date: competitions.date,
      dateEnd: competitions.dateEnd,
      loaded: sql<number>`coalesce(jsonb_array_length(${relaySnapshots.payload}->'rows'), 0)`,
    })
    .from(competitions)
    .leftJoin(relaySnapshots, and(eq(relaySnapshots.competitionId, competitions.id), eq(relaySnapshots.unitCode, START_UNIT)))
    .where(and(
      gte(sql`coalesce(${competitions.dateEnd}, ${competitions.date})`, day(-2)), lte(competitions.date, day(120)),
      isNull(competitions.issfId), isNull(competitions.siusId),
    ))
    .orderBy(asc(competitions.date))
    .limit(200);
  // Priprema: izabrano (?p=), inače današnje ili sledeće takmičenje (ne ono koje je poslednje slalo).
  const prepId = upcoming.find((c) => String(c.id) === sp.p)?.id
    ?? upcoming.find((c) => (c.dateEnd ?? c.date) >= day(0))?.id ?? null;
  const [prepStart] = prepId
    ? await db.select({ payload: relaySnapshots.payload }).from(relaySnapshots)
      .where(and(eq(relaySnapshots.competitionId, prepId), eq(relaySnapshots.unitCode, START_UNIT))).limit(1)
    : [];
  const prepMatches = prepId
    ? await db.select({ date: competitionEvents.date, name: competitionEvents.name }).from(competitionEvents)
      .where(eq(competitionEvents.competitionId, prepId)).orderBy(asc(competitionEvents.date), asc(competitionEvents.id))
    : [];
  const startList = <StartListForm competitions={upcoming} selectedId={prepId} status={prepStart ? startStatus((prepStart.payload as LiveUnit).rows) : null} matches={prepMatches} />;

  const header = (
    <div className="mb-6">
      <h1
        className="font-[family-name:var(--font-barlow-condensed)] font-extrabold uppercase tracking-tight text-[var(--ink)]"
        style={{ fontSize: "clamp(1.5rem, 3vw, 2rem)", letterSpacing: "-0.02em" }}
      >
        Live relay
      </h1>
      <p className="mt-0.5 max-w-3xl text-sm text-[var(--muted)]">
        Rezultati koje šalje Shootermarkt Relay sa laptopa SIUS operatera. Ovde pratiš da li agent šalje, kako stoje rang liste
        i rešavaš strelce koje je relay napravio: spoji duplikat, dopuni naciju, klub i godište, ili potvrdi da je nov.
      </p>
    </div>
  );

  if (!selected) {
    return (
      <div>
        {header}
        {startList}
        <p className="text-sm text-[var(--muted)]">Nijedno takmičenje još nije stiglo sa agenta.</p>
      </div>
    );
  }

  const suggested = alias(shooters, "suggested");
  const [snapshots, issues, clubRows] = await Promise.all([
    db
      .select({ payload: relaySnapshots.payload, ago: sql<number>`extract(epoch from now() - ${relaySnapshots.receivedAt})::int` })
      .from(relaySnapshots)
      .where(eq(relaySnapshots.competitionId, selected.id)),
    db
      .select({
        id: relayIssues.id,
        group: sql<boolean>`starts_with(${relayIssues.key}, ${GROUP_ISSUE})`,
        message: relayIssues.message,
        createdAt: relayIssues.createdAt,
        resolved: sql<boolean>`${relayIssues.resolvedAt} is not null`,
        shooterId: shooters.id,
        firstName: shooters.firstName,
        lastName: shooters.lastName,
        nationality: shooters.nationality,
        gender: shooters.gender,
        birthYear: shooters.birthYear,
        clubId: shooters.clubId,
        verified: shooters.verified,
        suggestedId: suggested.id,
        suggestedName: sql<string | null>`${suggested.lastName} || ' ' || ${suggested.firstName}`,
      })
      .from(relayIssues)
      .leftJoin(shooters, eq(relayIssues.shooterId, shooters.id))
      .leftJoin(suggested, eq(relayIssues.suggestedShooterId, suggested.id))
      .where(and(eq(relayIssues.competitionId, selected.id), sql`not starts_with(${relayIssues.key}, 'live:')`))
      .orderBy(asc(relayIssues.createdAt)),
    db.select({ id: clubs.id, name: clubs.name }).from(clubs).orderBy(asc(clubs.name)),
  ]);

  const order = (u: LiveUnit) => `${u.discipline}|${u.group ?? ""}|${u.phase === "final" ? 1 : 0}`;
  const all = snapshots.map((s) => s.payload as LiveUnit);
  const start = all.find((u) => u.unitCode === START_UNIT);
  const ungrouped = new Map<string, UngroupedRow>();
  for (const m of all.filter((u) => u.unitCode.startsWith(MQTT_UNIT))) {
    const odf = all.filter((u) => !u.unitCode.startsWith(MQTT_UNIT) && u !== start && u.discipline === m.discipline && u.phase === m.phase);
    for (const r of mergeLive(odf, m, start).unplaced) {
      if (!r.bib) continue;
      const prev = ungrouped.get(r.bib);
      ungrouped.set(r.bib, {
        bib: r.bib, name: `${r.lastName.toUpperCase()} ${r.firstName ?? ""}`.trim(), organisation: r.organisation,
        disciplines: [prev?.disciplines, m.discipline].filter(Boolean).join(", "), shots: (prev?.shots ?? 0) + (r.shotNum ?? 0),
      });
    }
  }
  const ungroupedRows = [...ungrouped.values()].sort((a, b) => a.bib.localeCompare(b.bib, undefined, { numeric: true }));

  const units: RelayUnitView[] = snapshots
    .filter((s) => s.payload !== start)
    .map((s) => ({ u: s.payload as LiveUnit, ago: Math.max(0, s.ago) }))
    .sort((a, b) => order(a.u).localeCompare(order(b.u)))
    .map(({ u, ago }) => ({
      unitCode: u.unitCode,
      discipline: u.discipline,
      // MQTT jedinica = svi strelci sa linija (sirovo); upisuje se kroz ODF grupe, ne kao seniori
      category: u.unitCode.startsWith(MQTT_UNIT) ? "MQTT" : relayCategory(u.group ?? null, u.eventName),
      group: u.unitCode.startsWith(MQTT_UNIT) ? "svi strelci, grupa iz ODF lista, prijava ili godišta" : u.group ?? null,
      phase: u.phase,
      eventName: u.eventName,
      status: u.status,
      version: u.version,
      ago,
      rows: u.rows.map((r) => ({
        rank: r.rank, bib: r.bib, name: `${r.lastName.toUpperCase()} ${r.firstName ?? ""}`.trim(), organisation: r.organisation,
        total: r.total, inners: r.inners, shotNum: r.shotNum, mark: r.irm ?? r.qualMark,
      })),
    }));

  const issueRows: RelayIssueRow[] = issues.map((i) => ({ ...i, createdAt: new Date(i.createdAt).toISOString() }));
  const lastSeen = Math.max(0, selected.ago);

  return (
    <div>
      {header}
      {startList}
      <nav className="mb-5 flex flex-wrap gap-2" aria-label="Takmičenja">
        {list.map((c) => {
          const online = c.ago <= ONLINE_SECONDS;
          return (
            <Link
              key={c.id}
              href={`/admin/live-relay?c=${c.id}`}
              aria-current={c.id === selected.id ? "page" : undefined}
              className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${c.id === selected.id ? "border-[var(--brand-primary)] text-[var(--ink)]" : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]"}`}
            >
              <span className="h-2 w-2 rounded-full" style={{ background: online ? "var(--success)" : "var(--border-strong)" }} aria-label={online ? "šalje" : "ne šalje"} />
              {c.name} <span className="text-[var(--subtle)]">{c.date}</span>
              {c.open > 0 && <span className="rounded-full bg-[var(--warning)] px-1.5 text-xs font-bold text-white">{c.open}</span>}
            </Link>
          );
        })}
      </nav>
      <p className="mb-5 text-sm">
        <Link href={`/admin/takmicenja/${selected.id}/edit#rezultati`} className="font-semibold text-[var(--brand-primary)] hover:underline">Ispravi rezultate</Link>
        <span className="text-[var(--muted)]"> (pogrešna grupa, strelac, skor ili oznaka)</span>
      </p>
      <UngroupedForm key={selected.id} competitionId={selected.id} rows={ungroupedRows} />
      <LiveRelayClient
        competition={{ id: selected.id, name: selected.name, date: selected.date }}
        online={lastSeen <= ONLINE_SECONDS}
        lastSeen={lastSeen}
        units={units}
        issues={issueRows}
        clubs={clubRows}
      />
    </div>
  );
}

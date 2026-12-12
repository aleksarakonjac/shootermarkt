import * as XLSX from "xlsx";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions, relaySnapshots } from "@shootermarkt/db/schema";
import type { LiveRow, LiveUnit } from "@shootermarkt/sius-relay/odf";
import { loadShooterRoster } from "@/lib/live-shooter-roster";
import { MQTT_UNIT, relayCategory, REPROCESS, START_UNIT } from "@/lib/relay";
import { parseStartList, parseStl, type StartEntry } from "@/lib/relay-start-list";

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const fail = (status: number, error: string) => ({ status, body: { error } });
const some = (list: string[]) => `${list.slice(0, 10).join(", ")}${list.length > 10 ? ` i još ${list.length - 10}` : ""}`;

/**
 * Prijave (Excel/CSV) → grupe strelaca po startnom broju, za relay; isto iz agenta i iz admina. Nov fajl zamenjuje
 * prethodni. Čuvaju se samo broj, grupa i godište. Odgovor nosi i strelce bez profila, da se imena srede pre meča.
 */
export async function saveStartList(competitionId: number, fileName: string, bytes: Buffer): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!Number.isInteger(competitionId) || competitionId <= 0) return fail(400, "Izaberi takmičenje.");
  if (!/\.(xlsx|xls|csv)$/i.test(fileName)) return fail(400, "Izaberi Excel ili CSV fajl.");
  if (bytes.length === 0 || bytes.length > MAX_FILE_SIZE) return fail(400, "Fajl mora biti manji od 4 MB.");

  const [comp] = await db
    .select({
      external: sql<boolean>`${competitions.issfId} is not null or ${competitions.siusId} is not null`,
      past: sql<boolean>`coalesce(${competitions.dateEnd}, ${competitions.date})::date + 2 < current_date`,
    })
    .from(competitions).where(eq(competitions.id, competitionId)).limit(1);
  if (!comp) return fail(404, "Takmičenje ne postoji.");
  if (comp.external || comp.past) return fail(403, "Prijave se učitavaju samo za tekuće ili buduće takmičenje bez ISSF/SIUS izvora.");

  // SiusRank <EV>.Q.stl.csv: jedan događaj, menja samo svoje strelce; ostali događaji ostaju.
  const stl = parseStl(fileName, bytes.toString("utf8"));
  if (stl) {
    if (stl.entries.length === 0) return fail(422, `U fajlu ${fileName} nema strelaca.`);
    const missing = await withoutProfile(competitionId, stl.entries).catch((e) => { console.error("[relay] start list names:", e); return [] as Missing[]; });
    const noProfile = new Set(missing.map((m) => m.bib));
    const inFile = new Set(stl.entries.map((e) => e.bib));
    // Bez profila se pamti uz red (pregled pripreme), da stranica ne poredi imena pri svakom otvaranju.
    await updateStart(competitionId, (rows) => withEvent(rows, stl.event, stl.entries).map((r) => {
      if (!inFile.has(r.bib ?? "")) return r;
      const { noProfile: _, ...rest } = r;
      return noProfile.has(r.bib ?? "") ? { ...rest, noProfile: true as const } : rest;
    }));
    const unknown = missing.map((m) => m.text);
    const lines = [
      `${stl.event}: učitano ${stl.entries.length} strelaca (${stl.entries[0].discipline}, ${stl.entries[0].group}).`,
      unknown.length ? `Bez profila na sajtu (${unknown.length}), biće napravljen nov: ${some(unknown)}. Proveri da li su imena tačno upisana.` : "",
    ].filter(Boolean);
    return { status: 200, body: { ok: true, count: stl.entries.length, lines } };
  }

  let sheets: unknown[][][];
  try {
    const wb = XLSX.read(bytes, { type: "buffer", sheetRows: 5000 });
    sheets = wb.SheetNames.map((n) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, defval: "", raw: false, blankrows: false }));
  } catch {
    return fail(422, "Fajl nije moguće pročitati.");
  }
  const { entries, conflicts, noGroup, disciplineOnly } = parseStartList(sheets);
  if (entries.length === 0) return fail(422, "U fajlu nema kolone sa startnim brojem (npr. „Start Number“) i kolone sa grupom (U16, U18, U21, Juniori, Seniori…).");

  const fromFile = new Set([...entries, ...disciplineOnly].map((e) => e.bib));
  // Grupe koje je admin ručno dodelio ostaju, osim ako fajl za taj broj ima svoju; isto i SiusRank startne liste (.stl.csv).
  await updateStart(competitionId, (rows) => [
    ...[...entries, ...disciplineOnly.map((e) => ({ ...e, group: null }))].map(fileRow),
    ...rows.filter((r) => (r.manual || r.events?.length) && !fromFile.has(r.bib ?? "")),
  ]);

  // Provera imena je samo savet: ako pukne, grupe su već sačuvane.
  const unknown = (await withoutProfile(competitionId, entries).catch((e) => { console.error("[relay] start list names:", e); return [] as Missing[]; })).map((m) => m.text);
  const groups = new Map<string, number>();
  for (const e of entries) groups.set(e.group, (groups.get(e.group) ?? 0) + 1);
  const lines = [
    `Učitano ${entries.length} strelaca: ${[...groups].sort().map(([g, n]) => `${g} ${n}`).join(", ")}.`,
    entries.some((e) => e.discipline) || disciplineOnly.length ? `Disciplina poznata za ${entries.filter((e) => e.discipline).length + disciplineOnly.length} strelaca.` : "",
    noGroup.length ? `Bez grupe u fajlu: ${some(noGroup)} — njihovu grupu otvori jednom u SiusRank-u.` : "",
    conflicts.length ? `Dve različite grupe, pa su izostavljeni: ${some(conflicts)}.` : "",
    unknown.length ? `Bez profila na sajtu (${unknown.length}), biće napravljen nov: ${some(unknown)}. Proveri da li su imena tačno upisana.` : "",
  ].filter(Boolean);
  return { status: 200, body: { ok: true, count: entries.length, lines } };
}

/** Ručno dodeljene grupe (admin → Live relay): startni broj → grupa. */
export async function saveGroups(competitionId: number, groups: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!Number.isInteger(competitionId) || competitionId <= 0) return fail(400, "Izaberi takmičenje.");
  const list = groups && typeof groups === "object" && !Array.isArray(groups) ? Object.entries(groups) : [];
  const valid = list.every(([bib, g]) => bib.length > 0 && bib.length <= 20 && typeof g === "string" && g.length <= 20 && g.trim() !== "" && relayCategory(g));
  if (list.length === 0 || list.length > 1000 || !valid) return fail(400, "Izaberi grupu za bar jednog strelca.");
  const [comp] = await db.select({ id: competitions.id }).from(competitions).where(eq(competitions.id, competitionId)).limit(1);
  if (!comp) return fail(404, "Takmičenje ne postoji.");

  const chosen = new Map(list as [string, string][]);
  await updateStart(competitionId, (rows) => [
    ...rows.filter((r) => !chosen.has(r.bib ?? "")),
    ...[...chosen].map(([bib, g]) => {
      const prev = rows.find((r) => r.bib === bib);
      return { ...startRow(bib, g, prev?.birthYear ?? null), firstName: prev?.firstName ?? null, lastName: prev?.lastName ?? "", ...(prev?.discipline ? { discipline: prev.discipline } : {}), manual: true as const };
    }),
  ]);
  return { status: 200, body: { ok: true, count: chosen.size } };
}

/** discipline: ARM/ARW/APM/APW iz prijava — SiusData po njoj svrstava strelce faze koju SiusRank nema aktivnu. */
type StartRow = LiveRow & { manual?: true; discipline?: string; /** SiusRank događaji (<EV>.Q.stl.csv) u kojima je strelac */ events?: string[]; noProfile?: true };

export type StartStatus = {
  events: { event: string; discipline: string; junior: boolean; count: number; noProfile: number }[];
  /** iz Excel/CSV tabele (bez događaja) i ručno dodeljene grupe */
  other: number;
  twoDisciplines: string[];
  noProfile: string[];
};

/** Pregled pripreme: šta je učitano iz SiusRank startnih lista. */
export function startStatus(rows: StartRow[]): StartStatus {
  const events = new Map<string, StartStatus["events"][number]>();
  for (const r of rows) for (const ev of r.events ?? []) {
    const e = events.get(ev) ?? { event: ev, discipline: `A${ev[1]}${ev.at(-1)}`, junior: ev[2] === "J", count: 0, noProfile: 0 };
    e.count++;
    if (r.noProfile) e.noProfile++;
    events.set(ev, e);
  }
  const name = (r: StartRow) => `${r.bib} ${r.lastName} ${r.firstName ?? ""}`.trim();
  return {
    events: [...events.values()].sort((a, b) => a.discipline.localeCompare(b.discipline) || Number(a.junior) - Number(b.junior)),
    other: rows.filter((r) => !r.events?.length).length,
    twoDisciplines: rows.filter((r) => r.events?.length && !r.discipline).map(name),
    noProfile: rows.filter((r) => r.noProfile).map(name),
  };
}

/**
 * Startna lista događaja `event` zamenjuje samo taj događaj. Junior gađa i junior i senior događaj (ARJM + ARM):
 * grupa je JUNIORI ako je u bilo kom J događaju; disciplina samo ako je jedna (dve discipline → ne pogađa se).
 */
export function withEvent(rows: StartRow[], event: string, entries: StartEntry[]): StartRow[] {
  const file = new Map(entries.map((e) => [e.bib, e]));
  const disc = (ev: string) => `A${ev[1]}${ev.at(-1)}`;
  const shape = (r: StartRow, events: string[]): StartRow => {
    const ds = new Set(events.map(disc));
    const { discipline: _, ...rest } = r;
    return { ...rest, events, group: r.manual ? r.group : events.some((x) => x[2] === "J") ? "JUNIORI" : "SENIORI", ...(ds.size === 1 ? { discipline: [...ds][0] } : {}) };
  };
  const out: StartRow[] = [];
  for (const r of rows) {
    const e = file.get(r.bib ?? "");
    file.delete(r.bib ?? "");
    if (!e && !r.events?.includes(event)) { out.push(r); continue; }
    const events = [...(r.events ?? []).filter((x) => x !== event), ...(e ? [event] : [])];
    if (events.length === 0 && !r.manual) continue; // više nije ni u jednom događaju
    // red iz Excel-a (bez događaja) zamenjuje SiusRank lista; ručna grupa admina ostaje
    const base = e && !r.events?.length && !r.manual ? fileRow(e) : e ? { ...r, firstName: e.firstName || r.firstName, lastName: e.lastName || r.lastName } : r;
    out.push(shape(base, events));
  }
  for (const e of file.values()) out.push(shape(fileRow(e), [event]));
  return out;
}

const fileRow = (e: Omit<StartEntry, "group"> & { group: string | null }): StartRow => ({
  ...startRow(e.bib, e.group, e.birthYear), firstName: e.firstName || null, lastName: e.lastName, ...(e.discipline ? { discipline: e.discipline } : {}),
});

const startRow = (bib: string, group: string | null, birthYear: number | null): StartRow => ({
  rank: null, sortOrder: 0, bib, firstName: null, lastName: "", organisation: null, birthYear, gender: null, firingPoint: null,
  total: null, inners: null, series: [], seriesNum: null, shotNum: null, qualMark: null, irm: null, eliminated: false, group,
});

/** Menja grupe takmičenja; red je zaključan, pa operater i admin mogu da čuvaju u isto vreme. */
async function updateStart(competitionId: number, change: (rows: StartRow[]) => StartRow[]): Promise<void> {
  const empty: LiveUnit = {
    competitionCode: "", unitCode: START_UNIT, version: 0, status: "START_LIST", discipline: null, phase: null, eventName: null, group: null, generatedAt: null, rows: [],
  };
  const isStart = and(eq(relaySnapshots.competitionId, competitionId), eq(relaySnapshots.unitCode, START_UNIT));
  await db.transaction(async (tx) => {
    // received_at 'epoch': ovo nije javljanje agenta, pa takmičenje ne sme da izgleda kao da šalje.
    await tx.insert(relaySnapshots)
      .values({ competitionId, unitCode: START_UNIT, version: 0, status: "START_LIST", payload: empty, receivedAt: new Date(0) })
      .onConflictDoNothing();
    const [row] = await tx.select({ payload: relaySnapshots.payload }).from(relaySnapshots).where(isStart).for("update");
    const prev = row.payload as LiveUnit;
    await tx.update(relaySnapshots).set({ payload: { ...prev, rows: change(prev.rows) } }).where(isStart);
    // Strelci koji su već završili nemaju novih hitaca: sledeće javljanje Relay-a ih ipak ponovo obradi.
    await tx.update(relaySnapshots).set({ version: REPROCESS })
      .where(and(eq(relaySnapshots.competitionId, competitionId), sql`starts_with(${relaySnapshots.unitCode}, ${MQTT_UNIT})`));
  });
}

type Missing = { bib: string; text: string };

/** Strelci iz prijava za koje sajt nema siguran profil. */
async function withoutProfile(competitionId: number, entries: StartEntry[]): Promise<Missing[]> {
  const roster = await loadShooterRoster([competitionId]);
  const out: Missing[] = [];
  const todo = entries.filter((e) => e.lastName);
  for (let i = 0; i < todo.length; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async (e) => {
      const m = await roster.match(e.firstName, e.lastName, /^[A-Z]{3}$/.test(e.nation) ? e.nation : null);
      if (m.kind !== "exact") out.push({ bib: e.bib, text: `${e.lastName} ${e.firstName} (${e.bib})${m.kind === "suggestion" ? ` možda ${m.name}` : ""}` });
    }));
  }
  return out;
}

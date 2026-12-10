import * as XLSX from "xlsx";
import { eq, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions, relaySnapshots } from "@shootermarkt/db/schema";
import type { LiveUnit } from "@shootermarkt/sius-relay/odf";
import { loadShooterRoster } from "@/lib/live-shooter-roster";
import { START_UNIT } from "@/lib/relay";
import { parseStartList, type StartEntry } from "@/lib/relay-start-list";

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

  let sheets: unknown[][][];
  try {
    const wb = XLSX.read(bytes, { type: "buffer", sheetRows: 5000 });
    sheets = wb.SheetNames.map((n) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, defval: "", raw: false, blankrows: false }));
  } catch {
    return fail(422, "Fajl nije moguće pročitati.");
  }
  const { entries, conflicts, noGroup } = parseStartList(sheets);
  if (entries.length === 0) return fail(422, "U fajlu nema kolone sa startnim brojem (npr. „Start Number“) i kolone sa grupom (U16, U18, U21, Juniori, Seniori…).");

  const payload: LiveUnit = {
    competitionCode: "", unitCode: START_UNIT, version: 0, status: "START_LIST", discipline: null, phase: null, eventName: null, group: null, generatedAt: null,
    rows: entries.map((e) => ({
      rank: null, sortOrder: 0, bib: e.bib, firstName: null, lastName: "", organisation: null, birthYear: e.birthYear, gender: null, firingPoint: null,
      total: null, inners: null, series: [], seriesNum: null, shotNum: null, qualMark: null, irm: null, eliminated: false, group: e.group,
    })),
  };
  // received_at 'epoch': ovo nije javljanje agenta, pa takmičenje ne sme da izgleda kao da šalje.
  await db.insert(relaySnapshots)
    .values({ competitionId, unitCode: START_UNIT, version: 0, status: "START_LIST", payload, receivedAt: new Date(0) })
    .onConflictDoUpdate({ target: [relaySnapshots.competitionId, relaySnapshots.unitCode], set: { payload: sql`excluded.payload` } });

  // Provera imena je samo savet: ako pukne, grupe su već sačuvane.
  const unknown = await withoutProfile(competitionId, entries).catch((e) => { console.error("[relay] start list names:", e); return [] as string[]; });
  const groups = new Map<string, number>();
  for (const e of entries) groups.set(e.group, (groups.get(e.group) ?? 0) + 1);
  const lines = [
    `Učitano ${entries.length} strelaca: ${[...groups].sort().map(([g, n]) => `${g} ${n}`).join(", ")}.`,
    noGroup.length ? `Bez grupe u fajlu: ${some(noGroup)} — njihovu grupu otvori jednom u SiusRank-u.` : "",
    conflicts.length ? `Dve različite grupe, pa su izostavljeni: ${some(conflicts)}.` : "",
    unknown.length ? `Bez profila na sajtu (${unknown.length}), biće napravljen nov: ${some(unknown)}. Proveri da li su imena tačno upisana.` : "",
  ].filter(Boolean);
  return { status: 200, body: { ok: true, count: entries.length, lines } };
}

/** Strelci iz prijava za koje sajt nema siguran profil. */
async function withoutProfile(competitionId: number, entries: StartEntry[]): Promise<string[]> {
  const roster = await loadShooterRoster([competitionId]);
  const out: string[] = [];
  const todo = entries.filter((e) => e.lastName);
  for (let i = 0; i < todo.length; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async (e) => {
      const m = await roster.match(e.firstName, e.lastName, /^[A-Z]{3}$/.test(e.nation) ? e.nation : null);
      if (m.kind !== "exact") out.push(`${e.lastName} ${e.firstName} (${e.bib})${m.kind === "suggestion" ? ` možda ${m.name}` : ""}`);
    }));
  }
  return out;
}

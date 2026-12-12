import { timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { MIXED_TEAM_CODES, resolveTeamNoc, type SiusLiveData, type SiusLiveResult, type SiusMixedTeamData, type SiusTeamResult } from "@shootermarkt/adapters/sius/public-adapter";
import type { AgeCategory } from "@shootermarkt/db/schema";
import { sumSeries, type LaneRow, type LiveRow, type LiveUnit } from "@shootermarkt/sius-relay/odf";
import type { SdLane } from "@shootermarkt/sius-relay/siusdata";
import { rankLive } from "@/lib/live-rank";
import { siusEventCodes } from "@/lib/sius-event-code";

// ODF snapshot sa sius-relay agenta → isti oblik koji live-fetch cron dobija od results.sius.com,
// pa relay koristi isto uparivanje strelaca, upsert, formu i revalidaciju.

/**
 * Kategorija iz SiusRank grupe strelaca (CurrentShooterGroup: U16 / U18 / U21 / Regulars).
 * Grupe imenuje operater: nepoznata grupa vraća null — jedinica se preskače i vidi u adminu,
 * da se juniori ne bi upisali kao seniori.
 */
export function relayCategory(group: string | null, eventName: string | null = null): AgeCategory | null {
  const g = (group ?? "").trim().toUpperCase();
  if (/^U\s*-?\s*16$|KADET|CADET/.test(g)) return "kadet";
  if (/^U\s*-?\s*18$|MLA(D|Đ)I/.test(g)) return "mladji_junior";
  if (/^U\s*-?\s*21$|JUNIOR/.test(g)) return "junior";
  if (g === "" || /^(REGULARS?|SENIORS?|SENIORI|OPEN)$/.test(g)) return /\bJUNIOR|\bJR\b/i.test(eventName ?? "") ? "junior" : "senior";
  return null;
}

/** Domaći operater može u Organisation da upiše klub; kao nacija važi samo NOC kod. */
const nocOf = (organisation: string | null) => (/^[A-Z]{3}$/.test(organisation ?? "") ? organisation! : "");

/** Ima šta da se upiše? Finale koje još nije počelo SiusRank objavi sa svim finalistima, nulom i mestom po redosledu. */
// Kvalifikacije uživo: i ko još nije počeo (bez mesta i rezultata, „–"), da lista ne bude prazna do prvog hica.
const hasScore = (r: LiveRow, unit: LiveUnit) => !!r.irm || (unit.phase === "final" ? (r.total ?? 0) > 0 : r.total != null || !DONE.has(unit.status));

function toSiusResult(r: LiveRow, unit: LiveUnit): SiusLiveResult {
  const firstName = r.firstName ?? "";
  return {
    rank: r.irm ? null : r.rank,
    displayName: `${r.lastName} ${firstName}`.trim(),
    firstName,
    lastName: r.lastName,
    nation: nocOf(r.organisation),
    total: r.total ?? 0,
    inners: r.inners,
    series: r.series,
    siusAthleteId: null,
    qualified: r.qualMark?.startsWith("Q") ?? false,
    remark: r.irm,
    qualificationRemark: r.qualMark,
    penalty: null,
    shootOff: null,
    record: null,
    birthYear: r.birthYear,
    bib: r.bib,
    ...(unit.phase === "qual" && !DONE.has(unit.status) && !r.irm && r.shotNum && r.planned && r.shotNum < r.planned
      ? { live: { shots: r.shotNum, of: r.planned } }
      : unit.phase === "qual" && !DONE.has(unit.status) && !r.irm && r.total == null ? { live: { shots: 0, of: r.planned ?? 60 } } : {}),
    ...(unit.phase === "final" && !DONE.has(unit.status) ? { finalLive: true } : {}),
    ...(r.shots?.length ? { relayShots: { shots: r.shots, done: DONE.has(unit.status) } } : {}),
  };
}

/** Ključ = SIUS event code (ARM, ARWJ…), kao u fetchLiveSiusResults. Jedinice bez discipline se preskaču. */
export function relayToSiusData(units: LiveUnit[]): Map<string, SiusLiveData> {
  const out = new Map<string, SiusLiveData>();
  for (const u of units) {
    const category = relayCategory(u.group, u.eventName);
    if (!u.discipline || MIXED_TEAM_CODES.has(u.discipline) || !u.phase || !category || u.status === "START_LIST" || u.rows.length === 0) continue;
    const eventCode = siusEventCodes(u.discipline, category)[0];
    if (!eventCode) continue;
    const data = out.get(eventCode) ?? { qual: [], elim: [], final: [] };
    const rows = u.rows.filter((r) => hasScore(r, u)).map((r) => toSiusResult(r, u));
    if (u.phase === "qual") data.qual = rows;
    else data.final = rows;
    out.set(eventCode, data);
  }
  return out;
}

/** Miks timovi, ključ "APMT|junior" (mlađe kategorije nemaju SIUS kod za miks). */
export function relayTeams(units: LiveUnit[]): Map<string, SiusMixedTeamData> {
  const out = new Map<string, SiusMixedTeamData>();
  for (const u of units) {
    const category = relayCategory(u.group, u.eventName);
    if (!u.discipline || !MIXED_TEAM_CODES.has(u.discipline) || !u.phase || !category) continue;
    const key = `${u.discipline}|${category}`;
    const data = out.get(key) ?? { qual: [], final: [] };
    data[u.phase] = u.rows.filter((r) => hasScore(r, u)).map((r) => toTeamResult(r, u));
    out.set(key, data);
  }
  return out;
}

function toTeamResult(t: LiveRow, unit: LiveUnit): SiusTeamResult {
  const pistolQual = unit.phase === "qual" && unit.discipline === "APMT";
  const athletes = (t.members ?? []).map((m) => ({
    siusAthleteId: null, firstName: m.firstName ?? "", lastName: m.lastName, nation: nocOf(m.organisation), bib: m.bib,
    total: m.total ?? 0, inners: pistolQual ? m.inners : null, series: m.series,
    ...(unit.phase === "qual" && !DONE.has(unit.status) && !t.irm && m.planned && (m.shotNum ?? 0) < m.planned
      ? { live: { shots: m.shotNum ?? 0, of: m.planned } } : {}),
    ...(m.shots?.length ? { relayShots: { shots: m.shots, done: DONE.has(unit.status) } } : {}),
  }));
  const nocs = [...new Set(athletes.map((a) => a.nation).filter(Boolean))];
  return {
    rank: t.irm ? null : t.rank, total: t.total ?? 0, inners: pistolQual ? t.inners : null,
    // Par iz dve države je "SRB/BIH". ponytail: kad operater umesto države upiše klub, tim je iz Srbije (domaće takmičenje).
    nocCode: nocs.length > 1 ? nocs.slice(0, 2).join("/") : resolveTeamNoc(nocOf(t.organisation), athletes) || "SRB",
    clubName: t.lastName || null,
    teamNumber: t.lastName ? undefined : Number(/\d+$/.exec(t.bib ?? "")?.[0]) || undefined,
    qualified: t.qualMark?.startsWith("Q") ?? false,
    remark: t.irm, statusRemark: t.irm, penalty: null, shootOff: null, record: null,
    ...(unit.phase === "final" && !DONE.has(unit.status) ? { finalLive: true } : {}),
    athletes,
  };
}

/** Bearer RELAY_TOKEN (isti token za ingest i izbor/kreiranje takmičenja iz agenta). */
export function relayAuthorized(authorization: string | null): boolean {
  const expected = process.env.RELAY_TOKEN;
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  return !!expected && token.length === expected.length && timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

/** Telo zahteva agenta: JSON, opciono gzip (Content-Encoding: gzip). null = prevelik ili neispravan. */
export async function readRelayJson(req: Request, maxBytes: number): Promise<unknown> {
  let buf = Buffer.from(await req.arrayBuffer());
  try {
    if (req.headers.get("content-encoding") === "gzip") buf = gunzipSync(buf, { maxOutputLength: maxBytes });
    if (buf.length > maxBytes) return null;
    return JSON.parse(buf.toString("utf8"));
  } catch {
    return null;
  }
}

export type RelaySlot = {
  competitionId: number; disciplineId: number; stage: string; category: AgeCategory;
  issfId: null; siusId: null; disciplineCode: string; startTime: Date; endTime: Date | null;
};

/**
 * Takmičenje koje je operater napravio iz agenta nema satnicu: termini se izvode iz samih snapshot-a.
 * Kvalifikacija je gotova (forma se računa) kad SiusRank objavi UNOFFICIAL/OFFICIAL.
 */
export function relaySlots(
  competitionId: number,
  snapshots: Array<{ payload: LiveUnit; receivedAt: Date }>,
  disciplineIds: Map<string, number>,
): RelaySlot[] {
  const slots = new Map<string, RelaySlot>();
  for (const { payload: u, receivedAt } of snapshots) {
    const disciplineId = u.discipline ? disciplineIds.get(u.discipline) : undefined;
    const category = relayCategory(u.group, u.eventName);
    if (!disciplineId || !u.phase || !category || u.status === "START_LIST" || u.rows.length === 0) continue;
    const done = u.status === "OFFICIAL" || u.status === "UNOFFICIAL";
    slots.set(`${u.discipline}|${category}|${u.phase}`, {
      competitionId, disciplineId, stage: u.phase, category, issfId: null, siusId: null,
      disciplineCode: u.discipline!, startTime: receivedAt, endTime: done ? receivedAt : null,
    });
  }
  return [...slots.values()];
}

// ── MQTT (siusrank/exerciseviewdata) ────────────────────────────────────────
// ODF ima samo grupe koje je operater otvorio; MQTT ima svakog strelca posle svakog hica, ali bez grupe.
// Pravilo: ODF lista je zvanična i uvek pobeđuje kad je OFFICIAL/UNOFFICIAL ili ima isto/više hitaca;
// MQTT samo dopunjuje strelce i hice koji u otvorenim ODF listama još ne postoje. Grupa se nikad ne
// pogađa: rezultat bez sigurne grupe se ne upisuje (pogrešna kategorija bi ostala u bazi).

export const MQTT_UNIT = "mqtt|";
/** Redovi se čuvaju kroz ceo dan, pa bez granice izmišljeni brojevi sa mreže rastu bez kraja. */
export const MQTT_MAX_ROWS = 1000;
const DONE = new Set(["OFFICIAL", "UNOFFICIAL"]);

/** relay_snapshots jedinica sa grupama iz prijava (admin → Live relay): redovi nose samo bib, group i birthYear. */
export const START_UNIT = "start|";

/**
 * Kvalifikacione liste iz startnih lista (.stl.csv događaji), sa svim strelcima bez rezultata („–"), za discipline
 * za koje SiusRank danas još nije poslao ništa (`seen`). Čim SiusRank otvori disciplinu, važe njegove liste.
 */
export function startListUnits(start: LiveUnit | undefined, seen: Set<string>): LiveUnit[] {
  const units = new Map<string, LiveUnit>();
  for (const r of start?.rows ?? []) {
    for (const ev of (r as { events?: string[] }).events ?? []) {
      const discipline = `A${ev[1]}${ev.at(-1)}`;
      if (seen.has(discipline)) continue;
      const group = ev[2] === "J" ? "JUNIORI" : "SENIORI";
      const code = `${discipline}|qual|${group}`;
      const u = units.get(code) ?? { competitionCode: "", unitCode: code, version: 0, status: "LIVE", discipline, phase: "qual" as const, eventName: null, group, generatedAt: null, rows: [] };
      u.rows.push({ ...r, group, rank: null, sortOrder: u.rows.length + 1, total: null, inners: null, series: [], seriesNum: null, shotNum: 0, qualMark: null, irm: null, eliminated: false, planned: 60 } as LiveRow);
      units.set(code, u);
    }
  }
  return [...units.values()];
}

/** Početak ključa relay_issues poruke „strelci bez poznate grupe“ — jedina koju operater vidi u Relay-u. */
export const GROUP_ISSUE = "mqtt-group:";

/** Verzija sačuvane MQTT jedinice koju treba ponovo obraditi (promenile se grupe), i bez novih hitaca. */
export const REPROCESS = 0;

/** Jedinica za relay_snapshots: pogoci idu u result_shots, ovde bi se svakih 10 s čitali i prepisivali. */
export const withoutShots = (u: LiveUnit): LiveUnit => ({ ...u, rows: u.rows.map(({ shots: _, ...r }) => (r.members ? { ...r, members: r.members.map(({ shots: __, ...m }) => m) } : r)) });

/** 32-bit otisak sadržaja: verzija MQTT jedinice menja se i kad se hitac ispravi (isti broj hitaca). */
function fingerprint(rows: LiveRow[]): number {
  let h = 0;
  for (const c of JSON.stringify(rows.map((r) => [r.bib, r.total, r.inners, r.shotNum, r.rank, r.group, r.irm]))) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
}

/**
 * Nove MQTT poruke upisane preko sačuvane MQTT jedinice (jedna po disciplini|fazi, ključ po broju strelca).
 * Sačuvani redovi ostaju: agent posle restarta više nema strelce ranijih smena. Grupa rešena ranije se čuva.
 */
export function mqttUnits(lanes: LaneRow[], stored: Map<string, LiveUnit>, reprocess: string[] = []): LiveUnit[] {
  const out = new Map<string, LiveUnit>();
  for (const code of reprocess) {
    const prev = stored.get(code);
    if (prev) out.set(code, { ...prev, rows: [...prev.rows] });
  }
  for (const l of lanes) {
    const code = MQTT_UNIT + l.key;
    let u = out.get(code);
    if (!u) {
      const prev = stored.get(code);
      const [discipline, phase] = l.key.split("|");
      u = {
        competitionCode: "", unitCode: code, version: 0, status: "LIVE", discipline, phase: phase as LiveUnit["phase"],
        eventName: l.eventName, group: null, generatedAt: null, rows: [...(prev?.rows ?? [])],
      };
      out.set(code, u);
    }
    const i = u.rows.findIndex((r) => r.bib === l.row.bib);
    const prev = u.rows[i];
    if (i < 0) {
      const sd = l.row.rankShots ? { ...l.row, shots: (l.row.shots ?? []).filter((s) => s.n > l.row.rankShots!) } : l.row;
      if (u.rows.length < MQTT_MAX_ROWS) u.rows.push(sd);
    } else if (l.row.sd) {
      // SiusData samo dopunjuje: hice koje SiusRank već ima (i možda ispravio) ne prepisuje, ni isto stanje ponovo.
      const n = l.row.shotNum ?? 0;
      if (prev.sd ? n >= (prev.shotNum ?? 0) : n > (prev.shotNum ?? 0)) {
        const rankShots = Math.max(l.row.rankShots ?? 0, prev.sd ? prev.rankShots ?? 0 : prev.shotNum ?? 0);
        u.rows[i] = {
          ...l.row, firstName: prev.firstName, lastName: prev.lastName, organisation: prev.organisation, birthYear: prev.birthYear,
          group: prev.group, irm: prev.irm, rankShots, shots: (l.row.shots ?? []).filter((s) => s.n > rankShots),
        };
      }
    } else if ((l.row.shotNum ?? 0) >= (prev.shotNum ?? 0)) u.rows[i] = { ...l.row, group: prev.group };
  }
  for (const u of out.values()) u.version = fingerprint(u.rows);
  return [...out.values()];
}

// ── SiusData (port 4000 / AuxMonPort): svi hici svih linija, i faze koju SiusRank nema aktivnu ──────────────
// SiusData ne zna disciplinu ni grupu: strelac se prepoznaje po startnom broju sa rang liste ili MQTT-a ovog
// takmičenja, a puška/pištolj sa mete mora da se slaže. Nesiguran strelac se ne upisuje (vidi ga operater).

/** Gde se startni broj već pojavio u kvalifikacijama: disciplina, red (ime, klub) i da li je tamo već gotov. */
export type SdKnown = { discipline: string; row: LiveRow; done: boolean };

const round1 = (v: number) => Math.round(v * 10) / 10;

/** SiusData linije → MQTT redovi (`sd`), i brojevi koji nisu mogli da se svrstaju. */
export function sdLaneRows(lanes: SdLane[], known: Map<string, SdKnown[]>): { rows: LaneRow[]; unknown: SdLane[] } {
  const rows: LaneRow[] = [];
  const unknown: SdLane[] = [];
  for (const l of lanes) {
    if (l.shots.length === 0) continue;
    const seen = known.get(l.bib) ?? [];
    const done = new Set(seen.filter((k) => k.done).map((k) => k.discipline));
    const fits = (d: string) => !done.has(d) && !MIXED_TEAM_CODES.has(d) && (!l.target || d.startsWith(l.target === "rifle" ? "AR" : "AP"));
    const disciplines = [...new Set(seen.map((k) => k.discipline).filter(fits))];
    if (disciplines.length !== 1) {
      unknown.push(l);
      continue;
    }
    const discipline = disciplines[0];
    const who = seen.find((k) => k.discipline === discipline)!.row; // rang lista / MQTT pre prijava
    if (!who.lastName) {
      unknown.push(l); // bez imena se strelac ne bi prepoznao, nastao bi nov profil
      continue;
    }
    // hici koje SiusRank (rang lista ili MQTT) već ima ostaju njegovi: mogao je da ih ispravi ili kazni
    const rankShots = Math.max(0, ...seen.filter((k) => k.discipline === discipline && !k.row.sd).map((k) => k.row.shotNum ?? 0));
    const rifle = discipline.startsWith("AR");
    const value = (s: SdLane["shots"][number]) => (rifle ? s.s : s.w);
    const series: number[] = [];
    for (const s of l.shots) series[Math.floor((s.n - 1) / 10)] = round1((series[Math.floor((s.n - 1) / 10)] ?? 0) + value(s));
    rows.push({
      key: `${discipline}|qual`, exerciseId: "", eventName: "",
      row: {
        rank: null, sortOrder: 0, bib: l.bib, firstName: who.firstName, lastName: who.lastName, organisation: who.organisation,
        birthYear: who.birthYear, gender: null, firingPoint: l.lane || null,
        total: round1(l.shots.reduce((a, s) => a + value(s), 0)), inners: rifle ? null : l.shots.filter((s) => s.i).length,
        series, seriesNum: null, shotNum: l.shots.length, shots: l.shots, qualMark: null, irm: null, eliminated: false, sd: true, rankShots,
      },
    });
  }
  return { rows, unknown };
}

/**
 * Grupa jedinice kad joj SiusRank ne kaže pravu: finale i miks umeju da budu u "Regulars" i kad su svi juniori.
 * Ako su strelci poznati samo iz uzrasnih grupa (`groupsOf`: startni broj → grupe), važi njihova; miks je tada junior.
 */
export function youthGroup(u: LiveUnit, groupsOf: Map<string, string[]>): string | null {
  if (relayCategory(u.group, u.eventName) !== "senior") return u.group;
  const known = u.rows.flatMap((r) => r.members ?? [r]).map((r) => groupsOf.get(r.bib ?? "") ?? []).filter((g) => g.length > 0);
  if (known.length === 0 || known.some((groups) => groups.some(isRegulars))) return u.group;
  if (u.discipline && MIXED_TEAM_CODES.has(u.discipline)) return "U21";
  const count = new Map<string, number>();
  for (const g of known.flat()) count.set(g, (count.get(g) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0][0];
}

const groupKey = (g: string | null) => (g ?? "").trim().toUpperCase();
const isRegulars = (g: string | null) => relayCategory(g) === "senior";

/**
 * Takmičenje samo sa uzrasnim grupama (WYC): ODF "Regulars" lista postoji, a prazna je.
 * Samo tada se grupa MQTT strelca sme izvesti iz godišta.
 */
export function ageGroupsOnly(odf: LiveUnit[]): boolean {
  const regulars = odf.filter((u) => isRegulars(u.group));
  return regulars.length > 0 && regulars.every((u) => u.rows.length === 0);
}

/** Uzrasna grupa iz godišta (ISSF: U16/U18/U21 po godini takmičenja); odrasli nisu u uzrasnoj grupi → "?". */
export function groupFromBirthYear(birthYear: number | null | undefined, year: number): string {
  if (!birthYear) return "?";
  const age = year - birthYear;
  return age <= 15 ? "U16" : age <= 17 ? "U18" : age <= 20 ? "U21" : "?";
}

/**
 * Žive liste jedne discipline|faze: ODF liste + MQTT strelci. Grupa MQTT strelca = ODF lista u kojoj je
 * njegov broj (može ih biti više, npr. Regulars i U21), inače prijave (`start`), inače `row.group` (iz
 * godišta). Bez grupe → `unplaced`.
 */
export function mergeLive(odf: LiveUnit[], mqtt: LiveUnit | undefined, start?: LiveUnit): { units: LiveUnit[]; unplaced: LiveRow[] } {
  if (MIXED_TEAM_CODES.has(odf[0]?.discipline ?? mqtt?.discipline ?? "")) return mergeTeams(odf, mqtt);
  odf = byEntryGroups(odf, start);
  // SiusRank podrazumevano otvara rang listu kao "Approved", i usred meča. Ako neko sa nje ima više hitaca
  // (a nije DNF/DSQ), gađa se i dalje: lista se vodi kao živa, inače bi grupa ostala zamrznuta.
  const fired = new Map((mqtt?.rows ?? []).map((r) => [r.bib, r.shotNum ?? 0]));
  const premature = (u: LiveUnit) => DONE.has(u.status) && u.rows.some((r) =>
    !r.irm && (r.shotNum != null || r.total == null) && (fired.get(r.bib) ?? 0) > (r.shotNum ?? 0));
  // Lista = kategorija + grupa: juniori kao poseban događaj (ARJM) imaju istu grupu "Regulars" kao seniori (ARM).
  const listKey = (u: Pick<LiveUnit, "group" | "eventName">) => `${relayCategory(u.group, u.eventName) ?? "?"}|${groupKey(u.group)}`;
  const units = new Map(odf.map((u) => [listKey(u), { ...u, status: premature(u) ? "LIVE" : u.status, rows: [...u.rows] }]));
  const entries = new Map((start?.rows ?? []).map((r) => [r.bib, r]));
  // Prijave mogu grupu da zovu drugačije ("Juniori") nego SiusRank ("U21"): ista kategorija = ista lista.
  const listOf = (g: string) => {
    const u = odf.find((o) => relayCategory(o.group, o.eventName) === relayCategory(g));
    return u ? listKey(u) : listKey({ group: g, eventName: null });
  };
  const member = new Map<string, string[]>();
  for (const u of odf) for (const r of u.rows) if (r.bib) member.set(r.bib, [...(member.get(r.bib) ?? []), listKey(u)]);
  const groupOfKey = (k: string) => k.slice(k.indexOf("|") + 1);
  const eventsOf = (bib: string | null, discipline: string | null | undefined) =>
    ((entries.get(bib) as { events?: string[] } | undefined)?.events ?? []).filter((x) => `A${x[1]}${x.at(-1)}` === discipline);

  // Junior sa otvorene senior liste (SiusRank je u nju stavio sve) stoji i na junior listi od početka, i pre prvog hica;
  // red se kopira sa SiusRank liste, pa ima ime i naciju kako ih SiusRank piše.
  for (const u of odf) {
    if (u.phase !== "qual") continue;
    const k = listOf("JUNIORI");
    if (odf.some((o) => listKey(o) === k)) continue; // SiusRank ima otvorenu i junior listu
    for (const r of u.rows) {
      if (!eventsOf(r.bib, u.discipline).some((x) => x[2] === "J")) continue;
      let ju = units.get(k);
      if (!ju) {
        ju = { ...u, unitCode: `${u.discipline}|${u.phase}|JUNIORI`, group: "JUNIORI", rows: [] };
        units.set(k, ju);
      }
      if (!ju.rows.some((x) => x.bib === r.bib)) ju.rows.push({ ...r });
    }
  }

  const unplaced: LiveRow[] = [];
  for (const row of mqtt?.rows ?? []) {
    if (!row.shotNum && !row.irm) continue; // probni hici / nije počeo (DNS ide i bez hitaca)
    const entry = entries.get(row.bib);
    // SiusRank startne liste: junior je i u junior i u senior događaju svoje discipline (ARJM + ARM)
    const events = eventsOf(row.bib, mqtt?.discipline);
    const fromStart = events.length ? [...new Set(events.map((x) => (x[2] === "J" ? "JUNIORI" : "SENIORI")))] : entry?.group ? [entry.group] : [];
    const names = new Map(fromStart.map((g) => [listOf(g), g])); // ključ liste → naziv grupe za novu listu
    const odfLists = member.get(row.bib ?? "");
    // Junior iz startnih lista ide i na junior listu kad SiusRank ima otvorenu samo senior (u njoj su svi).
    const lists = odfLists ? [...new Set([...odfLists, ...(events.length ? names.keys() : [])])]
      : fromStart.length ? [...names.keys()] : row.group && row.group !== "?" ? [listOf(row.group)] : [];
    if (lists.length === 0) unplaced.push(row);
    for (const k of lists) {
      let u = units.get(k);
      if (!u) {
        const g = names.get(k) ?? entry?.group ?? row.group ?? groupOfKey(k);
        u = { ...mqtt!, unitCode: `${mqtt!.discipline}|${mqtt!.phase}|${g}`, group: g, rows: [] };
        units.set(k, u);
      }
      if (DONE.has(u.status)) continue; // zvanična lista se ne dira
      const i = u.rows.findIndex((r) => r.bib === row.bib);
      if (i >= 0 && (u.rows[i].shotNum ?? 0) >= (row.shotNum ?? 0) && !(row.irm && !u.rows[i].irm)) {
        // ODF pobeđuje, ali sačuvana ODF lista nema pogotke: nov MQTT hit se ne gubi.
        if (u.rows[i].shotNum === row.shotNum && !u.rows[i].shots?.length && row.shots?.length) u.rows[i] = { ...u.rows[i], shots: row.shots };
        continue;
      }
      const { group: _, ...live } = { ...row, birthYear: row.birthYear ?? entry?.birthYear ?? null };
      u.rows[i >= 0 ? i : u.rows.length] = i >= 0
        ? { ...u.rows[i], total: live.total, inners: live.inners, series: live.series, shotNum: live.shotNum, shots: live.shots, irm: live.irm ?? u.rows[i].irm }
        : live;
    }
  }
  for (const u of units.values()) if (u.phase === "qual" && !DONE.has(u.status)) u.rows = rankLive(u.rows);
  return { units: [...units.values()], unplaced };
}

/**
 * ODF liste čija grupa nije uzrast ni Regulars (domaći operater grupiše po klubu): strelci se razvrstavaju po
 * grupama iz prijava, a lista se rangira iznova preko svih. Bez prijava za strelca → izostaje (ne pogađa se).
 */
export function byEntryGroups(odf: LiveUnit[], start?: LiveUnit): LiveUnit[] {
  const unknown = (u: LiveUnit) => !relayCategory(u.group, u.eventName);
  if (!start || !odf.some(unknown)) return odf;
  const entry = new Map(start.rows.map((r) => [r.bib, r.group ?? ""]));
  const out = odf.filter((u) => !unknown(u)).map((u) => ({ ...u, rows: [...u.rows] }));
  const regrouped = new Set<LiveUnit>();
  for (const u of odf.filter(unknown)) {
    for (const r of u.rows) {
      const g = entry.get(r.bib);
      if (!g || !relayCategory(g)) continue;
      let x = out.find((o) => relayCategory(o.group, o.eventName) === relayCategory(g));
      if (!x) {
        x = { ...u, unitCode: `${u.discipline}|${u.phase}|${g}`, group: g, rows: [] };
        out.push(x);
      } else if (!regrouped.has(x)) x.status = u.status;
      regrouped.add(x);
      // Lista ostaje zvanična samo ako su sve njene klupske liste zvanične.
      if (x.status !== u.status) x.status = DONE.has(x.status) && DONE.has(u.status) ? "UNOFFICIAL" : "LIVE";
      if (!x.rows.some((o) => o.bib === r.bib)) x.rows.push(r);
    }
  }
  for (const x of regrouped) if (x.phase === "qual") x.rows = rankLive(x.rows);
  return out;
}

/** Miks: sastav timova daje ODF ekipna lista, a MQTT dopunjuje hice članova; zbir tima je zbir članova. */
function mergeTeams(odf: LiveUnit[], mqtt: LiveUnit | undefined): { units: LiveUnit[]; unplaced: LiveRow[] } {
  const live = new Map((mqtt?.rows ?? []).filter((r) => r.shotNum).map((r) => [r.bib, r]));
  const newer = (m: LiveRow) => { const l = live.get(m.bib); return l && l.shotNum! > (m.shotNum ?? 0) ? l : null; };
  const units = odf.map((u) => {
    const done = DONE.has(u.status) && !u.rows.some((t) => !t.irm && t.members?.some(newer));
    if (done || u.phase !== "qual") return { ...u };
    const rows = u.rows.map((t) => {
      if (!t.members?.some(newer)) return t;
      const members = t.members.map((m) => {
        const l = newer(m);
        return l ? { ...m, total: l.total, inners: l.inners, series: l.series, shotNum: l.shotNum, shots: l.shots } : m;
      });
      const sum = (f: (m: LiveRow) => number | null) => Math.round(members.reduce((a, m) => a + (f(m) ?? 0), 0) * 10) / 10;
      return { ...t, members, total: sum((m) => m.total), inners: sum((m) => m.inners), shotNum: sum((m) => m.shotNum), series: sumSeries(members) };
    });
    return { ...u, status: "LIVE", rows: rankLive(rows) };
  });
  const listed = new Set(odf.flatMap((u) => u.rows).flatMap((t) => t.members ?? []).map((m) => m.bib));
  return { units, unplaced: [...live.values()].filter((r) => !listed.has(r.bib)) };
}

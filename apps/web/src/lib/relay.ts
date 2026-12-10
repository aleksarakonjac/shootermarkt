import { timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { SiusLiveData, SiusLiveResult } from "@shootermarkt/adapters/sius/public-adapter";
import type { AgeCategory } from "@shootermarkt/db/schema";
import type { LaneRow, LiveRow, LiveUnit } from "@shootermarkt/sius-relay/odf";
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

function toSiusResult(r: LiveRow, unit: LiveUnit): SiusLiveResult {
  const firstName = r.firstName ?? "";
  return {
    rank: r.irm ? null : r.rank,
    displayName: `${r.lastName} ${firstName}`.trim(),
    firstName,
    lastName: r.lastName,
    // Domaći operater može u Organisation da upiše klub; kao nacija važi samo NOC kod.
    nation: /^[A-Z]{3}$/.test(r.organisation ?? "") ? r.organisation! : "",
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
    ...(unit.phase === "qual" && !DONE.has(unit.status) && !r.irm && r.shotNum && r.planned && r.shotNum < r.planned
      ? { live: { shots: r.shotNum, of: r.planned } } : {}),
    ...(r.shots?.length ? { relayShots: { shots: r.shots, done: DONE.has(unit.status) } } : {}),
  };
}

/** Ključ = SIUS event code (ARM, ARWJ…), kao u fetchLiveSiusResults. Jedinice bez discipline se preskaču. */
export function relayToSiusData(units: LiveUnit[]): Map<string, SiusLiveData> {
  const out = new Map<string, SiusLiveData>();
  for (const u of units) {
    const category = relayCategory(u.group, u.eventName);
    if (!u.discipline || !u.phase || !category || u.status === "START_LIST" || u.rows.length === 0) continue;
    const eventCode = siusEventCodes(u.discipline, category)[0];
    if (!eventCode) continue;
    const data = out.get(eventCode) ?? { qual: [], elim: [], final: [] };
    const rows = u.rows.filter((r) => r.total != null || r.irm).map((r) => toSiusResult(r, u));
    if (u.phase === "qual") data.qual = rows;
    else data.final = rows;
    out.set(eventCode, data);
  }
  return out;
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

/** Jedinica za relay_snapshots: pogoci idu u result_shots, ovde bi se svakih 10 s čitali i prepisivali. */
export const withoutShots = (u: LiveUnit): LiveUnit => ({ ...u, rows: u.rows.map(({ shots: _, ...r }) => r) });

/** 32-bit otisak sadržaja: verzija MQTT jedinice menja se i kad se hitac ispravi (isti broj hitaca). */
function fingerprint(rows: LiveRow[]): number {
  let h = 0;
  for (const c of JSON.stringify(rows.map((r) => [r.bib, r.total, r.inners, r.shotNum, r.rank, r.group]))) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
}

/**
 * Nove MQTT poruke upisane preko sačuvane MQTT jedinice (jedna po disciplini|fazi, ključ po broju strelca).
 * Sačuvani redovi ostaju: agent posle restarta više nema strelce ranijih smena. Grupa rešena ranije se čuva.
 */
export function mqttUnits(lanes: LaneRow[], stored: Map<string, LiveUnit>): LiveUnit[] {
  const out = new Map<string, LiveUnit>();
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
    if (i < 0) {
      if (u.rows.length < MQTT_MAX_ROWS) u.rows.push(l.row);
    } else if ((l.row.shotNum ?? 0) >= (u.rows[i].shotNum ?? 0)) u.rows[i] = { ...l.row, group: u.rows[i].group };
  }
  for (const u of out.values()) u.version = fingerprint(u.rows);
  return [...out.values()];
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

const byScore = (a: LiveRow, b: LiveRow) => {
  if (a.total == null || b.total == null) return (a.total == null ? 1 : 0) - (b.total == null ? 1 : 0);
  if (b.total !== a.total) return b.total - a.total;
  if ((b.inners ?? 0) !== (a.inners ?? 0)) return (b.inners ?? 0) - (a.inners ?? 0);
  for (let i = Math.max(a.series.length, b.series.length) - 1; i >= 0; i--) {
    if ((b.series[i] ?? 0) !== (a.series[i] ?? 0)) return (b.series[i] ?? 0) - (a.series[i] ?? 0);
  }
  return 0;
};

/** Hitaca u kvalifikacijama 10 m kad ih ODF ne navede. */
const QUAL_SHOTS = 60;
/**
 * Koliko hitaca vredi prosek cele liste pri predviđanju: posle prve serije prosek strelca nosi pola težine,
 * posle tri serije tri četvrtine. Izmereno na 187 kvalifikacija u bazi (2026-12-11): 10 daje najmanju grešku;
 * plasman posle 2 serije promaši u proseku 13 mesta, a po trenutnom zbiru 27.
 */
const PRIOR_SHOTS = 10;

/**
 * Plasman dok meč traje, po predviđenom krajnjem rezultatu (zbir + preostali hici × očekivani prosek), da strelci
 * kasnije smene ne stoje na dnu. Ko je završio, predviđanje mu je stvarni rezultat, pa na kraju ostaje običan rang.
 */
export function rankLive(rows: LiveRow[]): LiveRow[] {
  // Nije počeo: SiusRank mu ume da pošalje 0 — to nije rezultat.
  const list = rows.map((r) => (!r.irm && !r.shotNum && r.total === 0 ? { ...r, total: null } : r));
  const planned = Math.max(0, ...list.map((r) => r.planned ?? 0)) || QUAL_SHOTS;
  const started = list.filter((r) => !r.irm && r.total != null).map((r) => {
    const of = Math.max(planned, r.shotNum ?? 0);
    return { row: { ...r, planned: of }, total: r.total!, of, fired: r.shotNum || of };
  });
  const avg = started.reduce((a, s) => a + s.total, 0) / (started.reduce((a, s) => a + s.fired, 0) || 1);
  const ranked = started
    .map((s) => ({ row: s.row, expected: s.total + ((s.of - s.fired) * (s.total + PRIOR_SHOTS * avg)) / (s.fired + PRIOR_SHOTS) }))
    .sort((a, b) => (Math.abs(b.expected - a.expected) > 1e-6 ? b.expected - a.expected : byScore(a.row, b.row)))
    .map(({ row }, i) => ({ ...row, rank: i + 1 }));
  const rest = list.filter((r) => r.irm || r.total == null).map((r) => ({ ...r, rank: null }));
  return [...ranked, ...rest].map((r, i) => ({ ...r, sortOrder: i + 1 }));
}

/**
 * Žive liste jedne discipline|faze: ODF liste + MQTT strelci. Grupa MQTT strelca = ODF lista u kojoj je
 * njegov broj (može ih biti više, npr. Regulars i U21), inače prijave (`start`), inače `row.group` (iz
 * godišta). Bez grupe → `unplaced`.
 */
export function mergeLive(odf: LiveUnit[], mqtt: LiveUnit | undefined, start?: LiveUnit): { units: LiveUnit[]; unplaced: LiveRow[] } {
  const units = new Map(odf.map((u) => [groupKey(u.group), { ...u, rows: [...u.rows] }]));
  const entries = new Map((start?.rows ?? []).map((r) => [r.bib, r]));
  // Prijave mogu grupu da zovu drugačije ("Juniori") nego SiusRank ("U21"): ista kategorija = ista lista.
  const odfName = (g: string) => odf.find((u) => relayCategory(u.group) === relayCategory(g))?.group ?? g;
  const member = new Map<string, string[]>();
  for (const u of odf) for (const r of u.rows) if (r.bib) member.set(r.bib, [...(member.get(r.bib) ?? []), u.group ?? ""]);

  const unplaced: LiveRow[] = [];
  for (const row of mqtt?.rows ?? []) {
    if (!row.shotNum) continue; // probni hici / nije počeo
    const entry = entries.get(row.bib);
    const groups = member.get(row.bib ?? "") ?? (entry?.group ? [odfName(entry.group)] : row.group && row.group !== "?" ? [row.group] : []);
    if (groups.length === 0) unplaced.push(row);
    for (const g of groups) {
      let u = units.get(groupKey(g));
      if (!u) {
        u = { ...mqtt!, unitCode: `${mqtt!.discipline}|${mqtt!.phase}|${g}`, group: g, rows: [] };
        units.set(groupKey(g), u);
      }
      if (DONE.has(u.status)) continue; // zvanična lista se ne dira
      const i = u.rows.findIndex((r) => r.bib === row.bib);
      if (i >= 0 && (u.rows[i].shotNum ?? 0) >= row.shotNum) {
        // ODF pobeđuje, ali sačuvana ODF lista nema pogotke: nov MQTT hit se ne gubi.
        if (u.rows[i].shotNum === row.shotNum && !u.rows[i].shots?.length && row.shots?.length) u.rows[i] = { ...u.rows[i], shots: row.shots };
        continue;
      }
      const { group: _, ...live } = { ...row, birthYear: row.birthYear ?? entry?.birthYear ?? null };
      u.rows[i >= 0 ? i : u.rows.length] = i >= 0
        ? { ...u.rows[i], total: live.total, inners: live.inners, series: live.series, shotNum: live.shotNum, shots: live.shots }
        : live;
    }
  }
  for (const u of units.values()) if (u.phase === "qual" && !DONE.has(u.status)) u.rows = rankLive(u.rows);
  return { units: [...units.values()], unplaced };
}

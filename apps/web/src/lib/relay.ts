import { timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { SiusLiveData, SiusLiveResult } from "@shootermarkt/adapters/sius/public-adapter";
import type { AgeCategory } from "@shootermarkt/db/schema";
import type { LiveRow, LiveUnit } from "@shootermarkt/sius-relay/odf";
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

function toSiusResult(r: LiveRow): SiusLiveResult {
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
  };
}

/** Ključ = SIUS event code (ARM, ARWJ…), kao u fetchLiveSiusResults. Jedinice bez discipline se preskaču. */
export function relayToSiusData(units: LiveUnit[]): Map<string, SiusLiveData> {
  const out = new Map<string, SiusLiveData>();
  for (const u of units) {
    const category = relayCategory(u.group, u.eventName);
    if (!u.discipline || !u.phase || !category || u.status === "START_LIST") continue;
    const eventCode = siusEventCodes(u.discipline, category)[0];
    if (!eventCode) continue;
    const data = out.get(eventCode) ?? { qual: [], elim: [], final: [] };
    const rows = u.rows.filter((r) => r.total != null || r.irm).map(toSiusResult);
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
    if (!disciplineId || !u.phase || !category || u.status === "START_LIST") continue;
    const done = u.status === "OFFICIAL" || u.status === "UNOFFICIAL";
    slots.set(`${u.discipline}|${category}|${u.phase}`, {
      competitionId, disciplineId, stage: u.phase, category, issfId: null, siusId: null,
      disciplineCode: u.discipline!, startTime: receivedAt, endTime: done ? receivedAt : null,
    });
  }
  return [...slots.values()];
}

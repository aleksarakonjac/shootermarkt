// Obrada live rezultata (SIUS / ISSF / sius-relay) → results. Zovu je live-fetch cron i /api/relay/ingest.
import { asIssfId, foldName, type AgeContext } from "@shootermarkt/db/name-match";
import { siusEventCodes } from "@/lib/sius-event-code";
import { db } from "@shootermarkt/db";
import { mixedTeamResults, relayIssues, results, shooters } from "@shootermarkt/db/schema";
import type { AgeCategory } from "@shootermarkt/db/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import { fetchCompetitionResults, extractMvpEvents, fetchQualResultsFromHtml, fetchElimResultsFromHtml, fetchFinalResultsFromHtml, extractMixedTeamEvents, fetchMixedTeamQualFromHtml, fetchMixedTeamFinalFromHtml } from "@shootermarkt/adapters/issf/adapter";
import { fetchLiveSiusResults, fetchLiveSiusMixedTeamResults, mixedTeamIdentity, parseSiusMatchKey, MIXED_TEAM_CODES, type SiusLiveData, type SiusLiveResult, type SiusMixedTeamData, type SiusTeamAthlete, type SiusTeamResult } from "@shootermarkt/adapters/sius/public-adapter";
import { ensureCompetitionEvent, ensureMatchOnDate, matchEventName } from "@/lib/competition-events";
import { buildIssfFinalDetails, buildSiusFinalDetails } from "@/lib/final-detail";
import { recomputeFormaCache } from "@/lib/forma-cache";
import { FORMA_DISCIPLINE_CODES } from "@/lib/forma";
import type { ShooterRoster } from "@/lib/live-shooter-roster";
import { stageRemarks } from "@/lib/sius-merge";
import { alignTeamNumbers, pairKey, teamLinkOnConflict } from "@/lib/mixed-team-link";
import { isUnrankedRemark } from "@shootermarkt/db/pdf-import-types";
import { relayTeams, relayToSiusData } from "@/lib/relay";
import { writeRelayShots, writeTeamShots, type RelayShots, type TeamShots } from "@/lib/relay-shots";
import { syncCompetitionShots } from "@/lib/shots-sync";
import { after } from "next/server";
import { applyCorrections, loadCorrections, rerankGroup } from "@/lib/result-corrections";
import type { LiveUnit } from "@shootermarkt/sius-relay/odf";

// Same per-stage jsonb merge as the manual/CLI import (lib/import-commit.ts): one stage never wipes another.
const mergeRemarks = (col: typeof results.remarkDetails | typeof mixedTeamResults.remarkDetails) =>
  sql`coalesce(${col} || excluded.remark_details, excluded.remark_details, ${col})`;


// Poslednji upisani snapshot po takmičenju. Cron radi svakog minuta, a SIUS se između dva poziva
// često ne promeni: isti snapshot → bez upsert-a, preračuna forme i revalidacije stranica
// (koja bi sledećem posetiocu pokrenula novi render + ISR write).
// ponytail: memorija po instanci (Fluid je reuse-uje između poziva); nova instanca jednom upiše sve.
const lastWritten = new Map<string, string>();
// Kvalifikacije za koje je forma već preračunata posle kraja meča (ista ponytail granica: nova instanca preračuna jednom više).
const formaFinalized = new Set<string>();

export async function processCompetition(
  competitionId: number,
  slots: Array<{ competitionId: number; disciplineId: number; stage: string; category: AgeCategory; issfId: string | null; siusId: string | null; disciplineCode: string; startTime: Date; endTime: Date | null }>,
  roster: ShooterRoster,
  /** sius-relay: ODF snapshot sa laptopa SIUS operatera umesto results.sius.com. */
  relayUnits?: LiveUnit[],
  /** Puni se tokom obrade: "ARW|startni broj" → strelac (za hice uživo, api/relay/live). */
  relayBibs?: Map<string, number>,
  /** sius-relay, višednevno takmičenje: dan = poseban meč (competition_events), kao ponovljeni SIUS meč. */
  relayMatch?: { match: number; date: string },
): Promise<number> {
  const { siusId, issfId } = slots[0];
  const resolve = async (r: SiusLiveResult, slot: { category: AgeCategory; startTime: Date; disciplineCode: string }) => {
    const age = { category: slot.category, date: slot.startTime };
    if (!relayUnits) return resolveOrCreateShooter(r, roster, age);
    const id = await resolveOrCreateRelayShooter(r, roster, { ...age, gender: slot.disciplineCode.endsWith("W") ? "F" : "M", birthYear: r.birthYear }, competitionId, slot.disciplineCode);
    if (r.bib) relayBibs?.set(`${slot.disciplineCode}|${r.bib}`, id);
    return id;
  };
  const rows: Array<typeof results.$inferInsert> = [];
  const relayShots: RelayShots[] = [];
  const collectShots = (r: SiusLiveResult, shooterId: number, slot: { disciplineId: number; disciplineCode: string; category: AgeCategory }, stage: "qual" | "final", competitionEventId: number | null) => {
    if (r.relayShots) relayShots.push({ shooterId, disciplineId: slot.disciplineId, disciplineCode: slot.disciplineCode, category: slot.category, stage, total: r.total, competitionEventId, ...r.relayShots });
  };
  // Pogoci su dodatak: greška pri njihovom upisu ne sme da zadrži rezultate.
  const saveShots = () => writeRelayShots(competitionId, relayShots).catch((e) => console.error(`[relay] comp ${competitionId} shots:`, e));

  // A discipline/category can have multiple "qual" schedule rows at different
  // times (e.g. SPW: precizna + brza paljba are separate time slots but share
  // one combined qual ranking). SIUS already returns that merged qual result
  // under a single discipline code, so collapse the schedule rows down to one
  // slot per (discipline, category, stage-kind) before processing — otherwise
  // we'd push the same merged result twice into one insert batch.
  const dedupedSlots = [...new Map(
    slots.map((s) => [`${s.disciplineId}|${s.category}|${s.stage.startsWith("qual") ? "qual" : s.stage}`, s])
  ).values()];

  let mixedUpserted = 0;

  if (siusId || relayUnits) {
    // Mixed team (ARMT/APMT) writes to mixed_team_results, not results —
    // handle it separately, then fall through to the individual-discipline path.
    const mixedSlots = dedupedSlots.filter((s) => MIXED_TEAM_CODES.has(s.disciplineCode));
    if (mixedSlots.length > 0) {
      mixedUpserted = await processMixedTeamSlots(competitionId, siusId, issfId, mixedSlots, roster, relayUnits && { teams: relayTeams(relayUnits), bibs: relayBibs });
    }

    // ── SIUS primary source ─────────────────────────────────────────────
    // Juniorski / U16 / U18 slot čita svoj SIUS event (ARWJ…), ne seniorski sa istim kodom.
    const disciplineCodes = [...new Set(
      dedupedSlots.filter((s) => !MIXED_TEAM_CODES.has(s.disciplineCode)).flatMap((s) => siusEventCodes(s.disciplineCode, s.category))
    )];

    console.log("[cron] SIUS disciplineCodes:", disciplineCodes);
    let siusData: Map<string, SiusLiveData> = new Map();
    if (relayUnits) {
      siusData = relayToSiusData(relayUnits);
      console.log("[cron] relay data:", [...siusData.entries()].map(([k, v]) => `${k}: qual=${v.qual.length} final=${v.final.length}`));
    } else if (disciplineCodes.length > 0 && siusId) {
      try {
        siusData = await fetchLiveSiusResults(siusId, disciplineCodes, { includeUnranked: true });
        console.log("[cron] SIUS data:", [...siusData.entries()].map(([k, v]) => `${k}: qual=${v.qual.length} elim=${v.elim.length} final=${v.final.length}`));
      } catch (e) {
        console.error("[cron] SIUS fetch failed:", e);
      }
    }

    for (const slot of dedupedSlots) {
      if (MIXED_TEAM_CODES.has(slot.disciplineCode)) continue;
      // Ponovljen meč iste discipline (npr. drugi dan pojedinačnog): uzmi SIUS meč tog dana.
      const slotDate = slot.startTime.toISOString().slice(0, 10);
      const candidates = siusEventCodes(slot.disciplineCode, slot.category);
      if (candidates.length === 0) { console.log(`[cron] nema SIUS eventa za ${slot.disciplineCode}/${slot.category}, preskačem`); continue; }
      const slotEventCode = candidates.find((code) => [...siusData.keys()].some((key) => parseSiusMatchKey(key).eventCode === code));
      const matches = [...siusData.entries()].filter(([key]) => parseSiusMatchKey(key).eventCode === slotEventCode).map(([, data]) => data);
      const eventData = matches.find((m) => m.date === slotDate) ?? matches.filter((m) => !m.date || m.date <= slotDate).at(-1) ?? matches[0];
      if (!eventData) continue;
      const competitionEventId = relayMatch
        ? await ensureMatchOnDate(competitionId, relayMatch.date, matchEventName(relayMatch.match, relayMatch.date))
        : eventData.match && (eventData.matchCount ?? 1) > 1 && eventData.date
          ? await ensureCompetitionEvent(competitionId, matchEventName(eventData.match, eventData.date), eventData.date)
          : null;

      if (slot.stage.startsWith("qual") && eventData.qual.length > 0) {
        for (const r of eventData.qual) {
          const shooterId = await resolve(r, slot);
          if (!shooterId) continue;
          collectShots(r, shooterId, slot, "qual", competitionEventId);
          rows.push({
            shooterId,
            competitionId,
            disciplineId: slot.disciplineId, competitionEventId,
            category: slot.category,
            // DSQ/DNS without a rank: no score (null, never 0) — coalesce keeps any earlier real value.
            qualTotal: r.rank === null ? null : r.total.toFixed(1),
            qualInners: r.rank === null ? null : r.inners ?? null,
            qualRank: isUnrankedRemark(r.remark) ? null : r.rank,
            qualified: r.qualified || null,
            qualRemark: r.remark,
            ...(stageRemarks(r) ? { remarkDetails: { qual: stageRemarks(r) } } : {}),
            ...(r.series.length > 0 || r.live ? { qualDetail: { series: r.series, ...(r.live ? { live: r.live } : {}) } } : {}),
            source: "sius_import",
          });
        }
      }

      if (slot.stage === "elimination") {
        for (const { round, results: elimResults } of eventData.elim) {
          for (const r of elimResults) {
            const shooterId = await resolve(r, slot);
            if (!shooterId) continue;
            rows.push({
              shooterId,
              competitionId,
              disciplineId: slot.disciplineId, competitionEventId,
              category: slot.category,
              elimRound: round,
              elimTotal: r.rank === null ? null : Math.round(r.total),
              elimRank: r.rank,
              ...(stageRemarks(r) ? { remarkDetails: { elim: stageRemarks(r) } } : {}),
              elimDetail: { series: r.series.map(Math.round), inners: r.inners },
              qualified: r.qualified || null,
              elimRemark: r.remark,
              source: "sius_import",
            });
          }
        }
      }

      if (slot.stage === "final" && eventData.final.length > 0) {
        // Kumulativni zbir po seriji (kao ISSF sajt) — vidi lib/final-detail.ts.
        const finalists = [...eventData.final].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
        const withSeries = finalists.filter((r) => r.series.length > 0);
        const detailOf = new Map(buildSiusFinalDetails(slot.disciplineCode, withSeries).map((d, i) => [withSeries[i], d]));
        for (const r of finalists) {
          const shooterId = await resolve(r, slot);
          if (!shooterId) continue;
          collectShots(r, shooterId, slot, "final", competitionEventId);
          rows.push({
            shooterId,
            competitionId,
            disciplineId: slot.disciplineId, competitionEventId,
            category: slot.category,
            finalTotal: r.rank === null ? null : r.total.toFixed(1),
            finalRank: r.rank,
            finalRemark: r.remark,
            ...(detailOf.has(r) ? { finalDetail: { ...detailOf.get(r)!, ...(r.shootOff ? { shootOff: true } : {}), ...(r.finalLive ? { live: true } : {}) } } : {}),
            ...(stageRemarks(r) ? { remarkDetails: { final: stageRemarks(r) } } : {}),
            source: "sius_import",
          });
        }
      }
    }

    // Pogoci (posle odgovora, sa budžetom — spor shotgroups nikad ne zadržava upis rezultata):
    // dok faza traje samo refs + otisak sa rang liste (bez SIUS poziva; live pogotke route povlači kad neko
    // otvori strelca), a za završene faze povlači sve i označava ih gotovim. Zakazuje se pre ranog izlaska
    // za nepromenjen snapshot, pa dopunjava i posle kraja meča; novi rezultati dolaze u sledećem krugu.
    if (!relayUnits && siusId && siusData.size > 0) {
      const shotsData = siusData;
      after(() => syncCompetitionShots(competitionId, { siusData: shotsData, limit: 20, budgetMs: 10_000 })
        .catch((e) => console.error("[cron] shots sync failed:", e)));
    }

    // if SIUS returned nothing, fall back to ISSF
    if (rows.length === 0 && issfId) {
      await fetchFromIssf(parseInt(issfId), dedupedSlots, competitionId, roster, rows);
    }
  } else if (issfId) {
    // ── ISSF only ───────────────────────────────────────────────────────
    await fetchFromIssf(parseInt(issfId), dedupedSlots, competitionId, roster, rows);

    const mixedSlots = dedupedSlots.filter((s) => MIXED_TEAM_CODES.has(s.disciplineCode));
    if (mixedSlots.length > 0) {
      mixedUpserted = await processMixedTeamSlots(competitionId, null, issfId, mixedSlots, roster);
    }
  }

  // Ručne ispravke iz admina važe i kad izvor ponovo pošalje staro.
  const corrected = applyCorrections(rows, relayShots, relayBibs, await loadCorrections(competitionId));

  // Defensive dedup: a single insert batch can't touch the same
  // (shooter, comp, disc, cat) conflict target twice — Postgres throws
  // "ON CONFLICT DO UPDATE command cannot affect row a second time" and
  // fails the whole batch. Merge stages into one row per key.
  const dedupedRows = [...corrected.rows.reduce((byKey, row) => {
    const key = `${row.shooterId}|${row.competitionId}|${row.competitionEventId ?? ""}|${row.disciplineId}|${row.category}`;
    const prev = byKey.get(key);
    byKey.set(key, { ...prev, ...row, remarkDetails: prev?.remarkDetails || row.remarkDetails ? { ...prev?.remarkDetails, ...row.remarkDetails } : undefined });
    return byKey;
  }, new Map<string, typeof results.$inferInsert>()).values()];

  console.log(`[cron] comp ${competitionId}: ${rows.length} rows fetched, ${dedupedRows.length} after dedup`);
  if (dedupedRows.length === 0) return mixedUpserted;

  // Forma zavisi samo od kvalifikacija: tokom meča se skor menja svakog minuta, a elim/finale ne ulaze u formu.
  // Zato se forma računa tek kad se kvalifikacija završi — jednom za sve strelce tog meča, a posle samo za izmenjene (ispravke).
  const now = new Date();
  const qualKey = (r: { disciplineId: number; category?: AgeCategory; competitionEventId?: number | null }) => `${r.disciplineId}|${r.category}|${r.competitionEventId ?? ""}`;
  const isQualRow = (r: typeof results.$inferInsert) => r.qualTotal !== undefined; // samo qual grana postavlja qualTotal
  const finishedQual = new Set(
    dedupedRows.filter(isQualRow).map(qualKey).filter((key) => {
      const [disciplineId, category] = key.split("|");
      const qualSlots = slots.filter((s) => s.stage.startsWith("qual") && String(s.disciplineId) === disciplineId && s.category === category);
      // SPW precizna+brza: gotovo tek kad se završi poslednji termin.
      // ponytail: bez end_time (neki SPW/RFP termini) uzima start + 3h; cron prozor ionako traje 4h.
      // Discipline bez forme (300m, ležeći, standard…) nikad ne pokreću preračun.
      return qualSlots.length > 0 && FORMA_DISCIPLINE_CODES.includes(qualSlots[0].disciplineCode) && qualSlots.every((s) => (s.endTime ?? new Date(s.startTime.getTime() + 3 * 3600_000)) <= now);
    }),
  );
  const formaIds = new Set<number>();
  const newlyFinalized = [...finishedQual].map((key) => `${competitionId}|${key}`).filter((k) => !formaFinalized.has(k));
  for (const r of dedupedRows) if (isQualRow(r) && newlyFinalized.includes(`${competitionId}|${qualKey(r)}`)) formaIds.add(r.shooterId);
  const recomputeForma = async () => {
    if (formaIds.size) await recomputeFormaCache([...formaIds]);
    for (const k of newlyFinalized) formaFinalized.add(k);
  };

  const snapshotKey = `results:${competitionId}`;
  const snapshot = JSON.stringify(dedupedRows);
  // Relay ionako obrađuje samo promenjeno; posle otključavanja ispravke mora da upiše isto ponovo.
  if (!relayUnits && lastWritten.get(snapshotKey) === snapshot) {
    await saveShots();
    await recomputeForma();
    return mixedUpserted;
  }

  // Qual rows: upsert by (shooter, comp, disc, cat)
  const qualRows = dedupedRows.filter((r) => r.elimRound == null);
  const elimRowsToInsert = dedupedRows.filter((r) => r.elimRound != null);

  const changed = new Set<number>();
  if (qualRows.length > 0) {
    const written = await db
      .insert(results)
      .values(qualRows)
      .onConflictDoUpdate({
        target: [results.shooterId, results.competitionId, results.competitionEventId, results.disciplineId, results.category],
        set: {
          // Coalesce: red samo sa finalom (kvalifikacije van 4h prozora) ne sme da obriše kvalifikacije.
          qualTotal: sql`coalesce(excluded.qual_total, ${results.qualTotal})`,
          qualInners: sql`coalesce(excluded.qual_inners, ${results.qualInners})`,
          qualRank: sql`coalesce(excluded.qual_rank, ${results.qualRank})`,
          // SIUS only tags QualificationRemark/StatusRemark once that shooter's
          // status is officially decided — until then the row has neither, so
          // we push null. Coalesce so an in-progress fetch never clobbers an
          // already-decided flag from an earlier run (or the ISSF path).
          qualified: sql`coalesce(excluded.qualified, ${results.qualified})`,
          qualRemark: sql`coalesce(excluded.qual_remark, ${results.qualRemark})`,
          qualDetail: sql`coalesce(excluded.qual_detail, ${results.qualDetail})`,
          finalTotal: sql`coalesce(excluded.final_total, ${results.finalTotal})`,
          finalRank: sql`coalesce(excluded.final_rank, ${results.finalRank})`,
          finalDetail: sql`coalesce(excluded.final_detail, ${results.finalDetail})`,
          finalRemark: sql`coalesce(excluded.final_remark, ${results.finalRemark})`,
          remarkDetails: mergeRemarks(results.remarkDetails),
        },
      })
      // Trigger z_suppress_redundant_updates preskače nepromenjene redove → RETURNING vraća samo izmenjene.
      .returning({ shooterId: results.shooterId, disciplineId: results.disciplineId, category: results.category, competitionEventId: results.competitionEventId });
    for (const r of written) {
      changed.add(r.shooterId);
      if (finishedQual.has(qualKey(r))) formaIds.add(r.shooterId);
    }
  }

  // Relay: ko je stajao na listi pre prvog hica (bez rezultata, live 0 hitaca), a više ga nema na listi
  // (zvanična lista ga ne navodi — nije ni nastupio), briše se da ne ostane nastup bez rezultata.
  if (relayUnits) {
    const lists = new Map<string, number[]>();
    for (const r of qualRows) {
      const k = JSON.stringify([r.disciplineId, r.category, r.competitionEventId ?? null]);
      lists.set(k, [...(lists.get(k) ?? []), r.shooterId]);
    }
    for (const [k, ids] of lists) {
      const [disciplineId, category, eventId] = JSON.parse(k) as [number, string, number | null];
      await db.execute(sql`delete from results where competition_id = ${competitionId} and discipline_id = ${disciplineId}
        and category::text = ${category} and competition_event_id is not distinct from ${eventId}
        and source = 'sius_import' and qual_total is null and qual_remark is null and qual_rank is null
        and final_total is null and elim_round is null and qual_detail->'live'->>'shots' = '0'
        and shooter_id <> all(${sql.raw(`'{${ids.join(",")}}'::int[]`)})`);
    }
  }

  // Elim rows: upsert by (shooter, comp, disc, cat) — elim_round stored on the existing row
  // Each shooter appears in exactly one elim round so this updates the single row.
  for (const row of elimRowsToInsert) {
    const written = await db
      .insert(results)
      .values(row)
      .onConflictDoUpdate({
        target: [results.shooterId, results.competitionId, results.competitionEventId, results.disciplineId, results.category],
        set: {
          elimRound: sql`excluded.elim_round`,
          elimTotal: sql`excluded.elim_total`,
          elimRank: sql`excluded.elim_rank`,
          elimDetail: sql`excluded.elim_detail`,
          qualified: sql`coalesce(excluded.qualified, ${results.qualified})`,
          elimRemark: sql`coalesce(excluded.elim_remark, ${results.elimRemark})`,
          remarkDetails: mergeRemarks(results.remarkDetails),
        },
      })
      .returning({ shooterId: results.shooterId });
    for (const r of written) changed.add(r.shooterId);
  }

  for (const g of corrected.rerank) await rerankGroup(g);
  await saveShots();
  await recomputeForma();
  lastWritten.set(snapshotKey, snapshot);

  return changed.size + mixedUpserted;
}

// ── Mixed team (ARMT / APMT) ─────────────────────────────────────────────────

async function processMixedTeamSlots(
  competitionId: number,
  siusId: string | null,
  issfId: string | null,
  mixedSlots: Array<{ disciplineId: number; stage: string; disciplineCode: string; category: AgeCategory; startTime: Date }>,
  roster: ShooterRoster,
  /** sius-relay: timovi iz ODF-a, ključ "APMT|junior"; `bibs` kao relayBibs u processCompetition. */
  relay?: { teams: Map<string, SiusMixedTeamData>; bibs?: Map<string, number> },
): Promise<number> {
  // SIUS vodi juniorski mixed team kao poseban događaj (APMTJ); druge mlađe kategorije za mixed ne postoje.
  const siusSlots = mixedSlots.filter((s) => relay || s.category === "senior" || s.category === "junior");
  const disciplineCodes = [...new Set(siusSlots.flatMap((s) => siusEventCodes(s.disciplineCode, s.category)))];
  const rows: Array<typeof mixedTeamResults.$inferInsert> = [];
  const teamNumbersByDiscipline = new Map<string, Map<string, number>>();
  const usedByDiscipline = new Map<string, Set<string>>();
  const teamShots: Array<Omit<TeamShots, "teamId"> & { team: string }> = [];

  if (siusId || relay) {
    let siusData: Map<string, SiusMixedTeamData> = new Map();
    if (siusId) try {
      siusData = await fetchLiveSiusMixedTeamResults(siusId, disciplineCodes, { includeUnranked: true });
    } catch (e) {
      console.error("[cron] SIUS mixed-team fetch failed:", e);
    }

    for (const slot of siusSlots) {
      const eventCode = relay ? `${slot.disciplineCode}|${slot.category}` : siusEventCodes(slot.disciplineCode, slot.category)[0];
      const eventData = (relay?.teams ?? siusData).get(eventCode);
      if (!eventData) continue;

      const resolveMember = async (a: SiusTeamAthlete | undefined, team: SiusTeamResult) => {
        if (!a) return null;
        const age = { category: slot.category, date: slot.startTime };
        if (!relay) return resolveOrCreateShooter({ ...a, nation: team.nocCode }, roster, age);
        const id = await resolveOrCreateRelayShooter(a, roster, age, competitionId, slot.disciplineCode);
        if (a.bib) relay.bibs?.set(`${slot.disciplineCode}|${a.bib}`, id);
        return id;
      };
      const teamNumbers = teamNumbersByDiscipline.get(eventCode) ?? new Map<string, number>();
      teamNumbersByDiscipline.set(eventCode, teamNumbers);
      const used = usedByDiscipline.get(eventCode) ?? new Set<string>();
      usedByDiscipline.set(eventCode, used);
      const teamNumberFor = (r: SiusTeamResult) => {
        const identity = mixedTeamIdentity(r.athletes);
        const existing = teamNumbers.get(identity);
        if (existing) return existing;
        const taken = (n: number) => used.has(`${r.nocCode}#${n}`);
        let teamNumber = r.teamNumber && !taken(r.teamNumber) ? r.teamNumber : 1;
        while (taken(teamNumber)) teamNumber++;
        used.add(`${r.nocCode}#${teamNumber}`);
        teamNumbers.set(identity, teamNumber);
        return teamNumber;
      };

      const push = async (r: SiusTeamResult, isFinal: boolean) => {
        const [a1, a2] = r.athletes;
        const shooter1Id = await resolveMember(a1, r);
        const shooter2Id = await resolveMember(a2, r);
        const qualDetail = (a: SiusTeamAthlete) => ({ series: a.series, inners: a.inners, total: a.total, ...(a.live ? { live: a.live } : {}) });
        const finalDetail = (a: SiusTeamAthlete) => ({ series: a.series, ...(r.finalLive ? { live: true } : {}) });
        const teamNumber = teamNumberFor(r);
        const names = {
          nocCode: r.nocCode, teamNumber,
          shooter1Name: a1 ? `${a1.lastName} ${a1.firstName}`.trim() : null,
          shooter2Name: a2 ? `${a2.lastName} ${a2.firstName}`.trim() : null,
        };
        for (const [i, a] of [a1, a2].entries()) {
          if (a?.relayShots) teamShots.push({ team: `${slot.disciplineId}|${slot.category}|${pairKey(names)}`, member: i === 0 ? 1 : 2, disciplineCode: slot.disciplineCode, stage: isFinal ? "final" : "qual", total: a.total, ...a.relayShots });
        }
        rows.push({
          competitionId,
          disciplineId: slot.disciplineId,
          category: slot.category,
          ...names,
          shooter1Id,
          shooter2Id,
          ...(r.clubName ? { clubName: r.clubName } : {}),
          ...(a1 ? isFinal ? { shooter1FinalDetail: finalDetail(a1) } : { shooter1Detail: qualDetail(a1) } : {}),
          ...(a2 ? isFinal ? { shooter2FinalDetail: finalDetail(a2) } : { shooter2Detail: qualDetail(a2) } : {}),
          ...(isFinal
            ? { finalRank: r.rank, finalTotal: r.rank === null ? null : r.total.toFixed(1), finalRemark: r.remark }
            // qual_remark is varchar(10): only the short status mark; the penalty sentence goes to remark_details.
            : { qualRank: isUnrankedRemark(r.statusRemark) ? null : r.rank, qualTotal: r.rank === null ? null : r.total.toFixed(1), qualInners: r.inners, qualified: r.qualified || null, qualRemark: r.statusRemark }),
          ...(stageRemarks(r) ? { remarkDetails: isFinal ? { final: stageRemarks(r) } : { qual: stageRemarks(r) } } : {}),
          source: "sius_import",
        });
      };

      if (slot.stage.startsWith("qual")) for (const r of eventData.qual) await push(r, false);
      if (slot.stage === "final" || slot.stage === "elimination") for (const r of eventData.final) await push(r, true);
    }
  }

  // SIUS gave nothing (not scheduled there, or no siusId at all) — fall back to
  // the ISSF HTML scraper, same as the individual-discipline path above.
  if (rows.length === 0 && issfId) {
    await fetchMixedTeamFromIssf(parseInt(issfId), mixedSlots, competitionId, roster, rows);
  }

  // Isti tim ume da dođe i iz kvalifikacionog i iz finalnog termina istog prolaza — spoji ga po članovima,
  // jer broj tima zavisi od redosleda liste u toj fazi.
  const merged = new Map<string, typeof mixedTeamResults.$inferInsert & { teamNumber: number }>();
  for (const r of rows) {
    const row = { ...r, teamNumber: r.teamNumber ?? 1 };
    const key = `${r.disciplineId}|${r.category}|${pairKey(row)}`;
    const prev = merged.get(key);
    merged.set(key, { ...prev, ...row, remarkDetails: prev?.remarkDetails || r.remarkDetails ? { ...prev?.remarkDetails, ...r.remarkDetails } : undefined });
  }
  const dedupedRows = [...merged.values()];
  if (dedupedRows.length === 0) return 0;
  const snapshotKey = `mixed:${competitionId}`;
  const snapshot = JSON.stringify(dedupedRows);
  if (lastWritten.get(snapshotKey) === snapshot) return 0;

  // Tim ostaje u svom redu: broj se uzima od upisanog reda sa istim članovima.
  const stored = await db.select({
    disciplineId: mixedTeamResults.disciplineId, category: mixedTeamResults.category, nocCode: mixedTeamResults.nocCode, teamNumber: mixedTeamResults.teamNumber,
    shooter1Name: mixedTeamResults.shooter1Name, shooter2Name: mixedTeamResults.shooter2Name, shooter1Id: mixedTeamResults.shooter1Id, shooter2Id: mixedTeamResults.shooter2Id,
  }).from(mixedTeamResults).where(and(eq(mixedTeamResults.competitionId, competitionId), isNull(mixedTeamResults.competitionEventId)));
  const eventOf = (r: { disciplineId: number; category?: AgeCategory | null }) => `${r.disciplineId}|${r.category}`;
  const alignedRows = [...new Set(dedupedRows.map(eventOf))].flatMap((event) =>
    alignTeamNumbers(dedupedRows.filter((r) => eventOf(r) === event), stored.filter((r) => eventOf(r) === event)));

  const written = await db
    .insert(mixedTeamResults)
    .values(alignedRows)
    .onConflictDoUpdate({
      // live upisuje samo glavni meč (competition_event_id null)
      target: [mixedTeamResults.competitionId, mixedTeamResults.competitionEventId, mixedTeamResults.disciplineId, mixedTeamResults.category, mixedTeamResults.nocCode, mixedTeamResults.teamNumber],
      set: {
        shooter1Id: teamLinkOnConflict(1, "incoming"),
        shooter2Id: teamLinkOnConflict(2, "incoming"),
        clubName: sql`coalesce(excluded.club_name, ${mixedTeamResults.clubName})`,
        shooter1Name: sql`excluded.shooter1_name`,
        shooter2Name: sql`excluded.shooter2_name`,
        shooter1Detail: sql`coalesce(excluded.shooter1_detail, ${mixedTeamResults.shooter1Detail})`,
        shooter2Detail: sql`coalesce(excluded.shooter2_detail, ${mixedTeamResults.shooter2Detail})`,
        qualRank: sql`coalesce(excluded.qual_rank, ${mixedTeamResults.qualRank})`,
        qualTotal: sql`coalesce(excluded.qual_total, ${mixedTeamResults.qualTotal})`,
        qualInners: sql`coalesce(excluded.qual_inners, ${mixedTeamResults.qualInners})`,
        qualified: sql`coalesce(excluded.qualified, ${mixedTeamResults.qualified})`,
        qualRemark: sql`coalesce(excluded.qual_remark, ${mixedTeamResults.qualRemark})`,
        finalRank: sql`coalesce(excluded.final_rank, ${mixedTeamResults.finalRank})`,
        finalTotal: sql`coalesce(excluded.final_total, ${mixedTeamResults.finalTotal})`,
        shooter1FinalDetail: sql`coalesce(excluded.shooter1_final_detail, ${mixedTeamResults.shooter1FinalDetail})`,
        shooter2FinalDetail: sql`coalesce(excluded.shooter2_final_detail, ${mixedTeamResults.shooter2FinalDetail})`,
        finalRemark: sql`coalesce(excluded.final_remark, ${mixedTeamResults.finalRemark})`,
        remarkDetails: mergeRemarks(mixedTeamResults.remarkDetails),
      },
    })
    .returning({ id: mixedTeamResults.id, disciplineId: mixedTeamResults.disciplineId, category: mixedTeamResults.category, nocCode: mixedTeamResults.nocCode, teamNumber: mixedTeamResults.teamNumber, shooter1Name: mixedTeamResults.shooter1Name, shooter2Name: mixedTeamResults.shooter2Name });
  lastWritten.set(snapshotKey, snapshot);

  if (teamShots.length) {
    // Pogoci su dodatak: greška pri njihovom upisu ne sme da zadrži rezultate.
    const teamIds = new Map(written.map((w) => [`${w.disciplineId}|${w.category}|${pairKey(w)}`, w.id]));
    await writeTeamShots(teamShots.flatMap(({ team, ...s }) => { const teamId = teamIds.get(team); return teamId == null ? [] : [{ ...s, teamId }]; }))
      .catch((e) => console.error(`[relay] comp ${competitionId} team shots:`, e));
  }

  return written.length;
}

// ── Shared helpers ────────────────────────────────────────────────────────────

async function resolveOrCreateShooter(
  r: { firstName: string; lastName: string; nation?: string; siusAthleteId?: string | null },
  roster: ShooterRoster,
  age: AgeContext
): Promise<number | null> {
  const found = await roster.matchSius(r, age);
  if (found) return found;

  if (r.siusAthleteId) {
    const [created] = await db
      .insert(shooters)
      .values({
        firstName: r.firstName,
        lastName: r.lastName,
        nationality: r.nation ?? null,
        verified: false,
        createdBySelf: false,
        siusAthleteId: r.siusAthleteId,
        issfId: asIssfId(r.siusAthleteId),
      })
      .onConflictDoUpdate({
        target: [shooters.siusAthleteId],
        set: { firstName: r.firstName, lastName: r.lastName, nationality: r.nation ?? null },
      })
      .returning({ id: shooters.id });
    roster.add({ id: created.id, firstName: r.firstName, lastName: r.lastName, nationality: r.nation ?? null, issfId: asIssfId(r.siusAthleteId) });
    return created.id;
  }

  return null;
}

/**
 * sius-relay nema ID strelca: tačno poklapanje (ime + pol + godište) → postojeći profil; inače novi profil
 * i poruka operateru/adminu. Ključ poruke pamti napravljeni profil, pa ponovljeno slanje ne pravi duplikat.
 */
async function resolveOrCreateRelayShooter(
  r: Pick<SiusLiveResult, "firstName" | "lastName" | "nation" | "birthYear">,
  roster: ShooterRoster,
  age: AgeContext,
  competitionId: number,
  disciplineCode: string,
): Promise<number> {
  const match = await roster.match(r.firstName, r.lastName, r.nation || null, null, age);
  if (match.kind === "exact") return match.id;

  const key = `new:${foldName(r.lastName)}|${foldName(r.firstName)}|${age.gender ?? ""}`;
  const [seen] = await db.select({ shooterId: relayIssues.shooterId }).from(relayIssues)
    .where(and(eq(relayIssues.competitionId, competitionId), eq(relayIssues.key, key))).limit(1);
  if (seen?.shooterId) return seen.shooterId;
  if (seen && match.kind === "suggestion") return match.id; // admin je spojio napravljeni profil sa predloženim

  // Bez NOC-a (domaći operater u Organisation može da upiše klub) nacija ostaje prazna; admin je dopuni
  // u Strelci → Nepovezani → "sa live meča".
  const nationality = r.nation || null;
  const gender = age.gender ?? null;
  const birthYear = r.birthYear ?? null;
  const [created] = await db
    .insert(shooters)
    .values({ firstName: r.firstName, lastName: r.lastName, nationality, gender, birthYear, verified: false, createdBySelf: false })
    .returning({ id: shooters.id });
  roster.add({ id: created.id, firstName: r.firstName, lastName: r.lastName, nationality, issfId: null, gender, birthYear });

  const who = `${r.lastName.toUpperCase()} ${r.firstName}`.trim();
  const message = match.kind === "suggestion"
    ? `${who} (${disciplineCode}): napravljen novi profil, a možda je isti kao ${match.name} — proveri i spoji u adminu.`
    : `${who} (${disciplineCode}): nov strelac, napravljen profil.`;
  const fullMessage = nationality ? message : `${message} Nacija nepoznata — dopuni u adminu.`;
  await db.insert(relayIssues).values({ competitionId, key, message: fullMessage, shooterId: created.id, suggestedShooterId: match.kind === "suggestion" ? match.id : null }).onConflictDoNothing();
  return created.id;
}

// ── ISSF HTML scraper (mixed team) ───────────────────────────────────────────

async function fetchMixedTeamFromIssf(
  issfCompId: number,
  slots: Array<{ disciplineCode: string; stage: string; disciplineId: number; category: AgeCategory; startTime: Date }>,
  competitionId: number,
  roster: ShooterRoster,
  rows: Array<typeof mixedTeamResults.$inferInsert>
) {
  if (isNaN(issfCompId)) return;

  let groups;
  try {
    groups = await fetchCompetitionResults(issfCompId);
  } catch {
    return;
  }

  const mixedEvents = extractMixedTeamEvents(groups);

  for (const slot of slots) {
    const event = mixedEvents.find((e) => e.disciplineCode === slot.disciplineCode && e.category === slot.category);
    if (!event) continue;

    // Same nation can enter 2 teams — number them in table order, and match
    // final rows back to their qual entry by shared athlete issfId (nocCode
    // alone can't tell the 2 teams apart).
    const nocCounts = new Map<string, number>();
    const teamRows: Array<typeof mixedTeamResults.$inferInsert & { mIssfId: string | null; fIssfId: string | null }> = [];

    if (slot.stage.startsWith("qual") && event.qualPhase?.resultKey) {
      let qualResults;
      try {
        qualResults = await fetchMixedTeamQualFromHtml(issfCompId, event.qualPhase.resultKey, true);
      } catch { continue; }

      for (const r of qualResults) {
        const teamNumber = (nocCounts.get(r.nocCode) ?? 0) + 1;
        nocCounts.set(r.nocCode, teamNumber);
        teamRows.push({
          competitionId,
          disciplineId: slot.disciplineId,
          category: slot.category,
          nocCode: r.nocCode,
          teamNumber,
          mIssfId: r.mIssfId,
          fIssfId: r.fIssfId,
          shooter1Id: await roster.matchIssf(r.mIssfId, r.mFirstName, r.mLastName, r.nocCode, { category: slot.category, date: slot.startTime }),
          shooter2Id: await roster.matchIssf(r.fIssfId, r.fFirstName, r.fLastName, r.nocCode, { category: slot.category, date: slot.startTime }),
          shooter1Name: `${r.mLastName} ${r.mFirstName}`.trim() || null,
          shooter2Name: `${r.fLastName} ${r.fFirstName}`.trim() || null,
          shooter1Detail: { series: r.mSeries, inners: r.mInners, total: r.mTotal },
          shooter2Detail: { series: r.fSeries, inners: r.fInners, total: r.fTotal },
          qualRank: r.rank,
          qualTotal: r.total.toString(),
          qualInners: r.inners,
          qualified: r.qualified,
          source: "issf_import",
        });
      }
    }

    if ((slot.stage === "final" || slot.stage === "elimination") && event.finalPhase?.resultKey) {
      let finalResults;
      try {
        finalResults = await fetchMixedTeamFinalFromHtml(issfCompId, event.finalPhase.resultKey, true);
      } catch { continue; }

      for (const r of finalResults) {
        const existing = teamRows.find(
          (t) => t.nocCode === r.nocCode &&
            ((r.mIssfId && t.mIssfId === r.mIssfId) || (r.fIssfId && t.fIssfId === r.fIssfId))
        );
        if (existing) {
          existing.finalRank = r.rank;
          existing.finalTotal = r.total.toFixed(1);
        } else {
          const teamNumber = (nocCounts.get(r.nocCode) ?? 0) + 1;
          nocCounts.set(r.nocCode, teamNumber);
          teamRows.push({
            competitionId,
            disciplineId: slot.disciplineId,
            category: slot.category,
            nocCode: r.nocCode,
            teamNumber,
            mIssfId: r.mIssfId,
            fIssfId: r.fIssfId,
            shooter1Id: await roster.matchIssf(r.mIssfId, r.mFirstName, r.mLastName, r.nocCode, { category: slot.category, date: slot.startTime }),
            shooter2Id: await roster.matchIssf(r.fIssfId, r.fFirstName, r.fLastName, r.nocCode, { category: slot.category, date: slot.startTime }),
            shooter1Name: `${r.mLastName} ${r.mFirstName}`.trim() || null,
            shooter2Name: `${r.fLastName} ${r.fFirstName}`.trim() || null,
            finalRank: r.rank,
            finalTotal: r.total.toFixed(1),
            source: "issf_import",
          });
        }
      }
    }

    rows.push(...teamRows.map(({ mIssfId: _m, fIssfId: _f, ...row }) => row));
  }
}

// ── ISSF HTML scraper ─────────────────────────────────────────────────────────

async function fetchFromIssf(
  issfCompId: number,
  slots: Array<{ disciplineCode: string; stage: string; disciplineId: number; category: AgeCategory; startTime: Date }>,
  competitionId: number,
  roster: ShooterRoster,
  rows: Array<typeof results.$inferInsert>
) {
  if (isNaN(issfCompId)) return;

  let groups;
  try {
    groups = await fetchCompetitionResults(issfCompId);
  } catch {
    return;
  }

  const mvpEvents = extractMvpEvents(groups);

  for (const slot of slots) {
    const event = mvpEvents.find(
      (e) => e.disciplineCode === slot.disciplineCode && e.category === slot.category
    );
    if (!event) continue;

    if (slot.stage.startsWith("qual") && event.qualPhase?.resultKey) {
      let issfResults;
      try {
        issfResults = await fetchQualResultsFromHtml(issfCompId, event.qualPhase.resultKey, true);
      } catch { continue; }

      for (const r of issfResults) {
        const shooterId = await roster.matchIssf(r.issfId, r.firstName, r.lastName, r.nationCode, { category: slot.category, date: slot.startTime });
        if (!shooterId) continue;

        rows.push({
          shooterId,
          competitionId,
          disciplineId: slot.disciplineId,
          category: slot.category,
          qualTotal: r.total.toString(),
          qualInners: r.inners ?? null,
          qualRank: r.rank,
          qualified: r.qualified,
          ...(r.series.length > 0 ? { qualDetail: { series: r.series } } : {}),
          source: "issf_import",
        });
      }
    }

    if (slot.stage === "elimination" && event.elimPhases.length > 0) {
      for (const { round, phase } of event.elimPhases) {
        if (!phase.resultKey) continue;
        let issfResults;
        try {
          issfResults = await fetchElimResultsFromHtml(issfCompId, phase.resultKey, true);
        } catch { continue; }

        for (const r of issfResults) {
          const shooterId = await roster.matchIssf(r.issfId, r.firstName, r.lastName, r.nationCode, { category: slot.category, date: slot.startTime });
          if (!shooterId) continue;

          rows.push({
            shooterId,
            competitionId,
            disciplineId: slot.disciplineId,
            category: slot.category,
            elimRound: round,
            elimTotal: Math.round(r.total),
            elimRank: r.rank,
            elimDetail: { series: r.series.map(Math.round), inners: r.inners },
            qualified: r.qualified,
            source: "issf_import",
          });
        }
      }
    }

    // Finale uživo: ISSF objavljuje kumulativ posle svake faze dok finale traje.
    if (slot.stage === "final" && event.finalPhase?.resultKey) {
      let finalResults;
      try {
        finalResults = await fetchFinalResultsFromHtml(issfCompId, event.finalPhase.resultKey, true);
      } catch { continue; }
      // Kumulativ po seriji discipline (trostav 10/10/5/5, vazdušno 5/5, pa hici) — vidi lib/final-detail.ts.
      const finalists = [...finalResults].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
      const finalDetails = buildIssfFinalDetails(slot.disciplineCode, finalists);

      for (const [index, r] of finalists.entries()) {
        const shooterId = await roster.matchIssf(r.issfId, r.firstName, r.lastName, r.nationCode, { category: slot.category, date: slot.startTime });
        if (!shooterId) continue;

        rows.push({
          shooterId,
          competitionId,
          disciplineId: slot.disciplineId,
          category: slot.category,
          finalTotal: r.total.toFixed(1),
          finalRank: r.rank,
          finalDetail: finalDetails[index],
          qualified: true,
          source: "issf_import",
        });
      }
    }
  }
}

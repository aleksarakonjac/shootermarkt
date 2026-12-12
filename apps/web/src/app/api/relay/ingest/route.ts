import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { MIXED_TEAM_CODES } from "@shootermarkt/adapters/sius/public-adapter";
import { competitions, disciplines, relayIssues, relaySnapshots, shooters } from "@shootermarkt/db/schema";
import { laneRemarks, parseLane, parseResult, unknownLanes, type LaneRow, type LiveRow, type LiveUnit } from "@shootermarkt/sius-relay/odf";
import { parseSdLane, type SdLane } from "@shootermarkt/sius-relay/siusdata";
import { processCompetition } from "@/lib/live-process";
import { loadShooterRoster } from "@/lib/live-shooter-roster";
import { ageGroupsOnly, GROUP_ISSUE, groupFromBirthYear, mergeLive, MQTT_UNIT, mqttUnits, readRelayJson, relayAuthorized, relayCategory, relaySlots, REPROCESS, sdLaneRows, START_UNIT, startListUnits, withoutShots, youthGroup, type SdKnown } from "@/lib/relay";
import { broadcastLive, liveInterval, liveState, touchRelay } from "@/lib/live-viewers";
import { packShots, type LiveTuple } from "@/lib/live-patch";
import { toShots } from "@/lib/relay-shots";
import { revalidateCompetitionPages } from "@/lib/revalidate-public";

export const maxDuration = 60;

/** RECENT_SHOTS u agentu (relay.rs): toliko hitaca po strelcu nosi obična poruka. */
const RECENT_SHOTS = 20;
const MAX_JSON = 30 * 1024 * 1024; // posle gunzip-a; XML sa SHOTINFO po hicu je velik, ali se odlično pakuje

// sius-relay agent (laptop SIUS operatera) šalje sirove ODF poruke — parsira se ovde, pa se ispravka
// parsera posle pravog dump-a svodi na deploy sajta, bez ponovne instalacije kod operatera.
// Rezultati se upisuju odmah (bez satnice i crona), samo za jedinice koje su se promenile — heartbeat
// (agent ponovo pošalje sve na ~30 s) samo osveži received_at. Snapshot se upisuje tek posle
// uspešne obrade: ako obrada pukne, agent dobije 500, pošalje ponovo i obrada se ponovi.
// Agent šalje jedan po jedan zahtev, pa se obrade istog takmičenja ne preklapaju.
/** SiusData hici po strelcu u poruci uživo: ingest stiže na ~30 s, pa poslednjih 10 pokriva i brzog strelca. */
const SD_SHOTS_PER_MESSAGE = 10;

export async function POST(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });
  }
  const body = (await readRelayJson(req, MAX_JSON)) as { competitionId?: unknown; messages?: unknown; lanes?: unknown; sdLanes?: unknown } | null;
  const { competitionId, messages } = body ?? {};
  // lanes: siusrank/exerciseviewdata (MQTT), jedan JSON po strelcu — agent v0.3+. Neispravan MQTT deo se
  // preskače, a ODF iz istog zahteva se obrađuje: MQTT nikad ne sme da obori zvanični izvor.
  const lanes = Array.isArray(body?.lanes) && body.lanes.length <= 1000 ? body.lanes.filter((m): m is string => typeof m === "string") : [];
  // sdLanes: SiusData linije po liniji gađanja (agent 0.6+, samo kad operater uključi prekidač). Isto pravilo kao MQTT.
  const sdLanes = Array.isArray(body?.sdLanes) && body.sdLanes.length <= 1000
    ? body.sdLanes.filter((m): m is string => typeof m === "string" && m.length <= 200_000) : [];
  if (
    !Number.isInteger(competitionId) || !Array.isArray(messages) || messages.length > 200 ||
    !messages.every((m) => typeof m === "string")
  ) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }

  const [comp] = await db
    .select({
      id: competitions.id,
      year: sql<number>`extract(year from ${competitions.date}::date)::int`,
      external: sql<boolean>`${competitions.issfId} is not null or ${competitions.siusId} is not null`,
      // ±2 dana oko takmičenja, po satu baze (operator postavlja dan ranije, bilten stiže dan kasnije)
      inWindow: sql<boolean>`current_date between ${competitions.date}::date - 2 and coalesce(${competitions.dateEnd}, ${competitions.date})::date + 2`,
      date: competitions.date,
      // Višednevno takmičenje: svaki dan je poseban meč (competition_events), kao ponovljeni SIUS meč (WYC, H&N Cup).
      // Dan pre početka važi kao prvi dan, posle kraja kao poslednji.
      matchDate: sql<string | null>`case when ${competitions.dateEnd} > ${competitions.date} then to_char(least(greatest((now() at time zone 'Europe/Belgrade')::date, ${competitions.date}::date), ${competitions.dateEnd}::date), 'YYYY-MM-DD') end`,
      today: sql<string | null>`(select coalesce(o.name_sr, o.name) from competitions o
        where o.id <> ${competitions.id} and o.issf_id is null and o.scius_id is null
          and (now() at time zone 'Europe/Belgrade')::date between o.date::date and coalesce(o.date_end, o.date)::date
          and (now() at time zone 'Europe/Belgrade')::date not between ${competitions.date}::date and coalesce(${competitions.dateEnd}, ${competitions.date})::date
        order by o.id limit 1)`,
    })
    .from(competitions)
    .where(eq(competitions.id, competitionId as number))
    .limit(1);
  if (!comp) return NextResponse.json({ error: "Takmičenje ne postoji" }, { status: 404 });
  // Token stoji na laptopu operatera: ako procuri, ne sme da piše po ISSF/SIUS takmičenjima ni po starim rezultatima.
  if (comp.external) return NextResponse.json({ error: "Ovo takmičenje dobija rezultate sa ISSF/SIUS sajta — izaberi drugo" }, { status: 403 });
  if (!comp.inWindow) return NextResponse.json({ error: "Takmičenje nije danas — izaberi tekuće takmičenje" }, { status: 403 });
  if (comp.today) return NextResponse.json({ error: `Danas je „${comp.today}“ — izaberi njega u Relay-u` }, { status: 403 });
  // ponytail: miks ekipe (mixed_team_results) još nemaju meč po danu; domaća višednevna takmičenja ih nemaju.
  const relayMatch = comp.matchDate ? { match: Math.round((Date.parse(comp.matchDate) - Date.parse(comp.date)) / 86_400_000) + 1, date: comp.matchDate } : undefined;
  // Snapshot ranijeg dana ne postoji za današnji meč (iste jedinice ARM|qual|… bi prepisale ili dopunile prvi dan).
  const fresh = comp.matchDate ? sql`${relaySnapshots.receivedAt} >= (${comp.matchDate}::date::timestamp at time zone 'Europe/Belgrade')` : undefined;

  // Ista jedinica više puta u jednom slanju → važi najnovija verzija.
  const units = new Map<string, LiveUnit>();
  for (const xml of messages as string[]) {
    const u = parseResult(xml);
    // Relay ponovo šalje poruke koje drži u memoriji: lista od juče (ODF Date) nije današnji meč.
    const madeOn = /^(\d{4})(\d{2})(\d{2})/.exec(u?.generatedAt ?? "");
    if (comp.matchDate && madeOn && `${madeOn[1]}-${madeOn[2]}-${madeOn[3]}` < comp.matchDate) continue;
    if (u && u.unitCode && u.unitCode.length <= 64 && u.status.length <= 20 && (units.get(u.unitCode)?.version ?? -Infinity) <= u.version) {
      units.set(u.unitCode, u);
    }
  }

  const stored = await db
    .select({ unitCode: relaySnapshots.unitCode, version: relaySnapshots.version, status: relaySnapshots.status })
    .from(relaySnapshots)
    .where(and(eq(relaySnapshots.competitionId, comp.id), fresh));
  const known = new Map(stored.map((s) => [s.unitCode, s]));
  const isChanged = (u: LiveUnit) => known.get(u.unitCode)?.version !== u.version || known.get(u.unitCode)?.status !== u.status;

  // MQTT: novi hici se upisuju preko sačuvane MQTT jedinice discipline (strelci ranijih smena ostaju).
  // Hici koje sajt ne ume da svrsta ne smeju da nestanu bez traga: poruka u admin → Live relay.
  const unknown = unknownLanes(lanes);
  if (unknown.length > 0) {
    const message = `Hici stižu, ali sajt ne prepoznaje disciplinu / fazu: ${unknown.join(", ")}.`;
    await db.insert(relayIssues).values({ competitionId: comp.id, key: "mqtt-name", message }).onConflictDoUpdate({
      target: [relayIssues.competitionId, relayIssues.key],
      set: { message, resolvedAt: null },
      setWhere: ne(relayIssues.message, message),
    }).catch((e) => console.error(`[relay] comp ${comp.id} unknown lanes:`, e));
  }
  // Privremeno: kako SiusRank u MQTT-u označava DNS/DNF/DSQ još nije provereno; poruka pokazuje šta stiže.
  const remarks = laneRemarks(lanes);
  if (remarks.length > 0) {
    const message = `Status sa SiusRank-a (MQTT): ${remarks.join("; ")}`;
    await db.insert(relayIssues).values({ competitionId: comp.id, key: "mqtt-status", message }).onConflictDoUpdate({
      target: [relayIssues.competitionId, relayIssues.key],
      set: { message, resolvedAt: null },
      setWhere: ne(relayIssues.message, message),
    }).catch((e) => console.error(`[relay] comp ${comp.id} lane remarks:`, e));
  }
  const laneRows = lanes.map(parseLane).filter((l): l is LaneRow => !!l);
  if (sdLanes.length > 0) {
    try {
      laneRows.push(...await siusDataRows(comp.id, sdLanes, comp.matchDate));
    } catch (e) {
      console.error(`[relay] comp ${comp.id} siusdata:`, e); // rezervni izvor nikad ne obara SiusRank podatke
    }
  }
  const reprocess = stored.filter((s) => s.unitCode.startsWith(MQTT_UNIT) && s.version === REPROCESS).map((s) => s.unitCode);
  const mqttCodes = [...new Set([...laneRows.map((l) => MQTT_UNIT + l.key), ...reprocess])];
  const prevMqtt = mqttCodes.length
    ? await db.select({ unitCode: relaySnapshots.unitCode, payload: relaySnapshots.payload }).from(relaySnapshots)
      .where(and(eq(relaySnapshots.competitionId, comp.id), inArray(relaySnapshots.unitCode, mqttCodes), fresh))
    : [];
  const mqtt = mqttUnits(laneRows, new Map(prevMqtt.map((s) => [s.unitCode, s.payload as LiveUnit])), reprocess);

  // Obrađuju se i upisuju samo promenjene jedinice; ostale (heartbeat na ~30 s) samo osvežavaju received_at.
  // Agent na 10 min šalje sve hice strelca (inače poslednjih 20): ta poruka se obrađuje i bez novog rezultata, jer
  // samo ona nosi ranije hice strelca koji je dopucao dok njegova disciplina u SiusRank-u nije bila aktivna.
  const allShots = (u: LiveUnit) => u.unitCode.startsWith(MQTT_UNIT) && u.rows.some((r) => (r.shots?.length ?? 0) > RECENT_SHOTS);
  const changed = [...units.values(), ...mqtt].filter((u) => isChanged(u) || allShots(u));
  const unchanged = [...units.keys(), ...mqtt.map((u) => u.unitCode)].filter((code) => !changed.some((u) => u.unitCode === code));

  let upserted = 0;
  const bibs = new Map<string, number>(); // "ARW|startni broj" → strelac, za hice uživo
  if (changed.length > 0) {
    const now = new Date();
    let live: LiveUnit[];
    let roster: Awaited<ReturnType<typeof loadShooterRoster>>;
    try {
      roster = await loadShooterRoster([comp.id]);
      const [start] = await db.select({ payload: relaySnapshots.payload }).from(relaySnapshots)
        .where(and(eq(relaySnapshots.competitionId, comp.id), eq(relaySnapshots.unitCode, START_UNIT)));
      live = await liveUnits(comp.id, comp.year, changed, roster, start?.payload as LiveUnit | undefined, fresh);
      // Discipline koje SiusRank danas još nije otvorio: lista sa svim strelcima iz startnih lista, bez rezultata.
      const seen = await db.selectDistinct({ d: sql<string>`${relaySnapshots.payload}->>'discipline'` }).from(relaySnapshots)
        .where(and(eq(relaySnapshots.competitionId, comp.id), ne(relaySnapshots.unitCode, START_UNIT), fresh));
      live.push(...startListUnits(start?.payload as LiveUnit | undefined, new Set([...seen.map((s) => s.d), ...changed.map((u) => u.discipline ?? "")])));
    } catch (e) {
      console.error(`[relay] comp ${comp.id} merge failed:`, e);
      return NextResponse.json({ error: "Obrada rezultata nije uspela, šaljem ponovo" }, { status: 500 });
    }
    const codes = [...new Set(live.map((u) => u.discipline).filter((c): c is string => !!c))];
    const ids = codes.length ? await db.select({ id: disciplines.id, code: disciplines.code }).from(disciplines).where(inArray(disciplines.code, codes as (typeof disciplines.code.enumValues)[number][])) : [];
    const slots = relaySlots(comp.id, live.map((payload) => ({ payload, receivedAt: now })), new Map(ids.map((d) => [d.code as string, d.id])));
    if (slots.length > 0) {
      try {
        upserted = await processCompetition(comp.id, slots, roster, live, bibs, relayMatch);
      } catch (e) {
        console.error(`[relay] comp ${comp.id} failed:`, e);
        return NextResponse.json({ error: "Obrada rezultata nije uspela, šaljem ponovo" }, { status: 500 });
      }
      if (upserted > 0) revalidateCompetitionPages([comp.id]);
    }
    await db
      .insert(relaySnapshots)
      .values(changed.map((u) => ({ competitionId: comp.id, unitCode: u.unitCode, version: u.version, status: u.status, payload: withoutShots(u) })))
      .onConflictDoUpdate({
        target: [relaySnapshots.competitionId, relaySnapshots.unitCode],
        set: { version: sql`excluded.version`, status: sql`excluded.status`, payload: sql`excluded.payload`, receivedAt: sql`now()` },
      });
  }
  if (unchanged.length > 0) {
    await db.update(relaySnapshots).set({ receivedAt: sql`now()` })
      .where(and(eq(relaySnapshots.competitionId, comp.id), inArray(relaySnapshots.unitCode, unchanged)));
  }

  // Hici uživo su dodatak: greška ovde ne sme da vrati 500 za rezultate koji su već upisani.
  const viewers = await touchRelay(comp.id, bibs).then(() => liveState(comp.id)).catch((e) => {
    console.error(`[live] comp ${comp.id}:`, e);
    return null;
  });
  // Lista je postala zvanična ili se puca finale: gledaoci povlače stranicu (hici uživo to ne nose).
  const official = [...new Set(changed.filter((u) => u.discipline && (u.phase === "final" || (/OFFICIAL$/.test(u.status) && known.get(u.unitCode)?.status !== u.status))).map((u) => u.discipline!))];
  if (viewers && official.length > 0) await broadcastLive(comp.id, viewers, official.map((discipline) => ({ discipline, event: "refresh", payload: { within: Math.min(5_000, viewers.total * 50) } })));
  // SiusData hici (strelci van aktivne faze SiusRank-a) ne prolaze kroz /api/relay/live: gledaocima idu odavde.
  if (viewers && viewers.total > 0) {
    const sd = new Map<string, LiveTuple[]>();
    for (const u of mqtt) {
      if (!u.discipline || !changed.includes(u)) continue;
      for (const r of u.rows) {
        const shooterId = r.sd && r.shotNum && r.total != null ? viewers.bibs[`${u.discipline}|${r.bib}`] : undefined;
        if (!shooterId) continue;
        sd.set(u.discipline, [...(sd.get(u.discipline) ?? []), [shooterId, r.total!, r.inners, r.series, r.shotNum!, packShots(toShots(u.discipline, "qual", (r.shots ?? []).slice(-SD_SHOTS_PER_MESSAGE)))]]);
      }
    }
    if (sd.size > 0) await broadcastLive(comp.id, viewers, [...sd].map(([discipline, r]) => ({ discipline, event: "shots" as const, payload: { r } })));
  }

  const [summary, issues, [start]] = await Promise.all([
    db
      .select({
        unitCode: relaySnapshots.unitCode,
        discipline: sql<string | null>`${relaySnapshots.payload}->>'discipline'`,
        phase: sql<string | null>`${relaySnapshots.payload}->>'phase'`,
        eventName: sql<string | null>`${relaySnapshots.payload}->>'eventName'`,
        group: sql<string | null>`${relaySnapshots.payload}->>'group'`,
        status: relaySnapshots.status,
        shooters: sql<number>`jsonb_array_length(${relaySnapshots.payload}->'rows')`,
      })
      .from(relaySnapshots)
      .where(and(eq(relaySnapshots.competitionId, comp.id), ne(relaySnapshots.unitCode, START_UNIT), fresh)),
    db
      .select({ message: relayIssues.message, at: relayIssues.createdAt })
      .from(relayIssues)
      .where(and(eq(relayIssues.competitionId, comp.id), isNull(relayIssues.resolvedAt), sql`starts_with(${relayIssues.key}, ${GROUP_ISSUE})`))
      .orderBy(desc(relayIssues.createdAt))
      .limit(50),
    db.select({ n: sql<number>`jsonb_array_length(${relaySnapshots.payload}->'rows')` }).from(relaySnapshots)
      .where(and(eq(relaySnapshots.competitionId, comp.id), eq(relaySnapshots.unitCode, START_UNIT))),
  ]);

  return NextResponse.json({
    ok: true,
    received: units.size,
    upserted,
    units: summary.map(({ unitCode, ...u }) => ({
      ...u,
      category: unitCode.startsWith(MQTT_UNIT) ? "MQTT (svi strelci)" : relayCategory(u.group, u.eventName) ?? `? ${u.group}`,
    })),
    issues,
    liveMs: liveInterval(viewers && !viewers.overBudget ? viewers.total : 0),
    startList: start?.n ?? 0, // strelaca sa grupom iz prijava
  });
}

/**
 * Liste za obradu: za svaku disciplinu|fazu sa promenom, sve ODF liste (sačuvane + nove) spojene sa MQTT
 * strelcima (lib/relay.ts mergeLive). U takmičenju samo sa uzrasnim grupama grupa MQTT strelca bez ODF liste
 * dolazi iz godišta u bazi (upisuje se u MQTT jedinicu, traži se jednom). Ostali bez grupe → poruka operateru.
 */
async function liveUnits(competitionId: number, year: number, changed: LiveUnit[], roster: Awaited<ReturnType<typeof loadShooterRoster>>, start?: LiveUnit, fresh?: SQL): Promise<LiveUnit[]> {
  const keyOf = (u: LiveUnit) => `${u.discipline}|${u.phase}`;
  const keys = [...new Set(changed.filter((u) => u.discipline && u.phase).map(keyOf))];
  const loaded = keys.length
    ? (await db.select({ payload: relaySnapshots.payload }).from(relaySnapshots).where(and(
      eq(relaySnapshots.competitionId, competitionId),
      inArray(sql<string>`(${relaySnapshots.payload}->>'discipline') || '|' || (${relaySnapshots.payload}->>'phase')`, keys),
      fresh,
    ))).map((s) => s.payload as LiveUnit)
    : [];
  const all = new Map(loaded.map((u) => [u.unitCode, u]));
  for (const u of changed) all.set(u.unitCode, u); // najnovije iz ovog zahteva

  const out: LiveUnit[] = changed.filter((u) => !u.discipline || !u.phase);
  for (const key of keys) {
    const units = [...all.values()].filter((u) => keyOf(u) === key);
    const odf = units.filter((u) => !u.unitCode.startsWith(MQTT_UNIT));
    const mqtt = units.find((u) => u.unitCode.startsWith(MQTT_UNIT));
    if (mqtt && ageGroupsOnly(odf) && await groupsFromBirthYear(mqtt, [...odf, ...(start ? [start] : [])], year, roster) && !changed.includes(mqtt)) {
      changed.push(mqtt); // nove grupe se čuvaju i kad u ovom zahtevu nije bilo novih hitaca
    }
    const { units: merged, unplaced } = mergeLive(odf, mqtt, start);
    const mixed = MIXED_TEAM_CODES.has(key.split("|")[0]);
    if (mixed || key.endsWith("|final")) {
      const groupsOf = await knownGroups(competitionId, mixed ? null : key.split("|")[0]);
      for (const u of merged) {
        const group = youthGroup(u, groupsOf);
        // ako ta grupa već ima svoju listu, ona važi
        if (!merged.some((o) => o !== u && relayCategory(o.group) === relayCategory(group))) u.group = group;
      }
    }
    out.push(...merged);
    if (!mqtt) continue;
    const issueKey = GROUP_ISSUE + key;
    if (unplaced.length > 0) {
      const names = unplaced.slice(0, 3).map((r) => `${r.lastName} ${r.firstName ?? ""} (${r.bib})`.trim()).join(", ");
      const message = `${key.replace("|", " ")}: ${unplaced.length} strelaca bez grupe (npr. ${names}) se ne vidi na sajtu. ${mixed ? "Otvori ekipnu rang listu u SiusRank-u (Relay mora biti 0.5.1 ili noviji)." : "Otvori rang listu njihove grupe u SiusRank-u ili ubaci tabelu prijava."}`;
      // Poruka prati stanje: ponovo se otvara dok ih ima, a zatvara sama kad svi dobiju grupu.
      await db.insert(relayIssues).values({ competitionId, key: issueKey, message }).onConflictDoUpdate({
        target: [relayIssues.competitionId, relayIssues.key],
        set: { message, resolvedAt: null },
        setWhere: or(isNotNull(relayIssues.resolvedAt), ne(relayIssues.message, message)),
      });
    } else {
      await db.update(relayIssues).set({ resolvedAt: sql`now()` })
        .where(and(eq(relayIssues.competitionId, competitionId), eq(relayIssues.key, issueKey), isNull(relayIssues.resolvedAt)));
    }
  }
  return out;
}

/**
 * SiusData linije → MQTT redovi strelaca koje rang liste / MQTT ovog takmičenja već poznaju. Ostali se javljaju
 * operateru (Relay), a uzorak sirovih linija se čuva za proveru formata (prvi put na pravom SiusData-u).
 */
async function siusDataRows(competitionId: number, texts: string[], matchDate: string | null): Promise<LaneRow[]> {
  const lanes = texts.map(parseSdLane).filter((l): l is SdLane => !!l);
  const sample = texts.find((t) => t.includes("_SHOT;"));
  if (sample) {
    const message = sample.slice(-6000);
    await db.insert(relayIssues).values({ competitionId, key: "siusdata-sample", message, resolvedAt: sql`now()` }).onConflictDoUpdate({
      target: [relayIssues.competitionId, relayIssues.key], set: { message }, setWhere: ne(relayIssues.message, message),
    });
  }
  const bibs = [...new Set(lanes.filter((l) => l.shots.length > 0).map((l) => l.bib))];
  const known = new Map<string, SdKnown[]>();
  if (bibs.length > 0) {
    // rang liste i MQTT (imena kako ih SiusRank piše), pa prijave sa disciplinom (agent: tabela prijava)
    const rows = await db.execute<{ discipline: string; status: string; mqtt: boolean; row: LiveRow }>(sql`
      select coalesce(s.payload->>'discipline', r->>'discipline') as discipline, s.status, starts_with(s.unit_code, ${MQTT_UNIT}) as mqtt, r as row
      from relay_snapshots s, jsonb_array_elements(s.payload->'rows') r
      where s.competition_id = ${competitionId} and (s.payload->>'phase' = 'qual' or s.unit_code = ${START_UNIT})
        and (s.unit_code = ${START_UNIT} or ${matchDate === null ? sql`true` : sql`s.received_at >= (${matchDate}::date::timestamp at time zone 'Europe/Belgrade')`})
        and coalesce(s.payload->>'discipline', r->>'discipline') is not null
        and r->>'bib' in (${sql.join(bibs.map((b) => sql`${b}`), sql`, `)})
      order by (s.unit_code = ${START_UNIT})
    `);
    for (const r of rows) {
      // gotov = zvanična lista na kojoj već ima rezultat (prazna "Approved" lista neaktivne faze nije gotova)
      const done = !r.mqtt && /OFFICIAL$/.test(r.status) && r.row.total != null && !r.row.irm;
      known.set(r.row.bib!, [...(known.get(r.row.bib!) ?? []), { discipline: r.discipline, row: r.row, done }]);
    }
  }
  const { rows, unknown } = sdLaneRows(lanes, known);
  const key = `${GROUP_ISSUE}siusdata`;
  if (unknown.length > 0) {
    const list = unknown.slice(0, 5).map((l) => `${l.bib} (linija ${l.lane})`).join(", ");
    const message = `SiusData: za ${unknown.length} strelaca disciplina nije poznata (${list}) — ubaci tabelu prijava sa disciplinom (AR60/AP60) i kategorijom (M/W/JM/JW) ili otvori rang listu njihove discipline u SiusRank-u.`;
    await db.insert(relayIssues).values({ competitionId, key, message }).onConflictDoUpdate({
      target: [relayIssues.competitionId, relayIssues.key],
      set: { message, resolvedAt: null },
      setWhere: or(isNotNull(relayIssues.resolvedAt), ne(relayIssues.message, message)),
    });
  } else {
    await db.update(relayIssues).set({ resolvedAt: sql`now()` })
      .where(and(eq(relayIssues.competitionId, competitionId), eq(relayIssues.key, key), isNull(relayIssues.resolvedAt)));
  }
  return rows;
}

/** Startni broj → grupe iz kvalifikacija (jedne discipline, ili svih pojedinačnih za miks) i prijava. */
async function knownGroups(competitionId: number, discipline: string | null): Promise<Map<string, string[]>> {
  const rows = await db.execute<{ bib: string; grp: string }>(sql`
    select distinct r->>'bib' as bib, coalesce(r->>'group', s.payload->>'group') as grp
    from relay_snapshots s, jsonb_array_elements(s.payload->'rows') r
    where s.competition_id = ${competitionId} and r->>'bib' is not null
      and (s.unit_code = ${START_UNIT} or (s.payload->>'phase' = 'qual'
        and ${discipline ? sql`s.payload->>'discipline' = ${discipline}` : sql`s.payload->>'discipline' !~ 'MT$'`}))
  `);
  const out = new Map<string, string[]>();
  for (const { bib, grp } of rows) if (relayCategory(grp) && grp) out.set(bib, [...(out.get(bib) ?? []), grp]);
  return out;
}

/** Grupa iz godišta za MQTT strelce koji nisu ni u jednoj ODF listi; "?" = nije nađen (ne traži se ponovo). */
async function groupsFromBirthYear(mqtt: LiveUnit, odf: LiveUnit[], year: number, roster: Awaited<ReturnType<typeof loadShooterRoster>>): Promise<boolean> {
  const listed = new Set(odf.flatMap((u) => u.rows.map((r) => r.bib)));
  const todo = mqtt.rows.filter((r) => r.group == null && r.shotNum && !listed.has(r.bib));
  if (todo.length === 0) return false;
  const ids = new Map<typeof todo[number], number>();
  for (const r of todo) {
    const m = await roster.match(r.firstName ?? "", r.lastName, r.organisation);
    if (m.kind === "exact") ids.set(r, m.id);
  }
  const years = ids.size
    ? new Map((await db.select({ id: shooters.id, birthYear: shooters.birthYear }).from(shooters).where(inArray(shooters.id, [...ids.values()]))).map((s) => [s.id, s.birthYear]))
    : new Map<number, number | null>();
  for (const r of todo) r.group = groupFromBirthYear(years.get(ids.get(r) ?? -1), year);
  mqtt.version = (mqtt.version + 1) | 0; // grupa je deo sadržaja: sačuvaj je
  return true;
}

import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions, disciplines, relayIssues, relaySnapshots } from "@shootermarkt/db/schema";
import { parseResult, type LiveUnit } from "@shootermarkt/sius-relay/odf";
import { processCompetition } from "@/lib/live-process";
import { loadShooterRoster } from "@/lib/live-shooter-roster";
import { readRelayJson, relayAuthorized, relayCategory, relaySlots } from "@/lib/relay";
import { revalidateCompetitionPages } from "@/lib/revalidate-public";

export const maxDuration = 60;

const MAX_JSON = 30 * 1024 * 1024; // posle gunzip-a; XML sa SHOTINFO po hicu je velik, ali se odlično pakuje

// sius-relay agent (laptop SIUS operatera) šalje sirove ODF poruke — parsira se ovde, pa se ispravka
// parsera posle pravog dump-a svodi na deploy sajta, bez ponovne instalacije kod operatera.
// Rezultati se upisuju odmah (bez satnice i crona), samo za jedinice koje su se promenile — heartbeat
// (agent ponovo pošalje sve na ~30 s) samo osveži received_at. Snapshot se upisuje tek posle
// uspešne obrade: ako obrada pukne, agent dobije 500, pošalje ponovo i obrada se ponovi.
// Agent šalje jedan po jedan zahtev, pa se obrade istog takmičenja ne preklapaju.
export async function POST(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });
  }
  const body = (await readRelayJson(req, MAX_JSON)) as { competitionId?: unknown; messages?: unknown } | null;
  const { competitionId, messages } = body ?? {};
  if (
    !Number.isInteger(competitionId) || !Array.isArray(messages) || messages.length > 200 ||
    !messages.every((m) => typeof m === "string")
  ) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }

  const [comp] = await db
    .select({
      id: competitions.id,
      external: sql<boolean>`${competitions.issfId} is not null or ${competitions.siusId} is not null`,
      // ±2 dana oko takmičenja, po satu baze (operator postavlja dan ranije, bilten stiže dan kasnije)
      inWindow: sql<boolean>`current_date between ${competitions.date}::date - 2 and coalesce(${competitions.dateEnd}, ${competitions.date})::date + 2`,
    })
    .from(competitions)
    .where(eq(competitions.id, competitionId as number))
    .limit(1);
  if (!comp) return NextResponse.json({ error: "Takmičenje ne postoji" }, { status: 404 });
  // Token stoji na laptopu operatera: ako procuri, ne sme da piše po ISSF/SIUS takmičenjima ni po starim rezultatima.
  if (comp.external) return NextResponse.json({ error: "Ovo takmičenje dobija rezultate sa ISSF/SIUS sajta — izaberi drugo" }, { status: 403 });
  if (!comp.inWindow) return NextResponse.json({ error: "Takmičenje nije danas — izaberi tekuće takmičenje" }, { status: 403 });

  // Ista jedinica više puta u jednom slanju → važi najnovija verzija.
  const units = new Map<string, LiveUnit>();
  for (const xml of messages as string[]) {
    const u = parseResult(xml);
    if (u && u.unitCode && u.unitCode.length <= 64 && u.status.length <= 20 && (units.get(u.unitCode)?.version ?? -Infinity) <= u.version) {
      units.set(u.unitCode, u);
    }
  }

  const stored = await db
    .select({ unitCode: relaySnapshots.unitCode, version: relaySnapshots.version, status: relaySnapshots.status })
    .from(relaySnapshots)
    .where(eq(relaySnapshots.competitionId, comp.id));
  const known = new Map(stored.map((s) => [s.unitCode, s]));
  // Obrađuju se i upisuju samo promenjene jedinice; ostale (heartbeat na ~30 s) samo osvežavaju received_at.
  const changed = [...units.values()].filter((u) => known.get(u.unitCode)?.version !== u.version || known.get(u.unitCode)?.status !== u.status);
  const unchanged = [...units.keys()].filter((code) => !changed.some((u) => u.unitCode === code));

  let upserted = 0;
  if (changed.length > 0) {
    const now = new Date();
    const codes = [...new Set(changed.map((u) => u.discipline).filter((c): c is string => !!c))];
    const ids = codes.length ? await db.select({ id: disciplines.id, code: disciplines.code }).from(disciplines).where(inArray(disciplines.code, codes as (typeof disciplines.code.enumValues)[number][])) : [];
    const slots = relaySlots(comp.id, changed.map((payload) => ({ payload, receivedAt: now })), new Map(ids.map((d) => [d.code as string, d.id])));
    if (slots.length > 0) {
      try {
        upserted = await processCompetition(comp.id, slots, await loadShooterRoster([comp.id]), changed);
      } catch (e) {
        console.error(`[relay] comp ${comp.id} failed:`, e);
        return NextResponse.json({ error: "Obrada rezultata nije uspela, šaljem ponovo" }, { status: 500 });
      }
      if (upserted > 0) revalidateCompetitionPages([comp.id]);
    }
    await db
      .insert(relaySnapshots)
      .values(changed.map((u) => ({ competitionId: comp.id, unitCode: u.unitCode, version: u.version, status: u.status, payload: u })))
      .onConflictDoUpdate({
        target: [relaySnapshots.competitionId, relaySnapshots.unitCode],
        set: { version: sql`excluded.version`, status: sql`excluded.status`, payload: sql`excluded.payload`, receivedAt: sql`now()` },
      });
  }
  if (unchanged.length > 0) {
    await db.update(relaySnapshots).set({ receivedAt: sql`now()` })
      .where(and(eq(relaySnapshots.competitionId, comp.id), inArray(relaySnapshots.unitCode, unchanged)));
  }

  const [summary, issues] = await Promise.all([
    db
      .select({
        discipline: sql<string | null>`${relaySnapshots.payload}->>'discipline'`,
        phase: sql<string | null>`${relaySnapshots.payload}->>'phase'`,
        eventName: sql<string | null>`${relaySnapshots.payload}->>'eventName'`,
        group: sql<string | null>`${relaySnapshots.payload}->>'group'`,
        status: relaySnapshots.status,
        shooters: sql<number>`jsonb_array_length(${relaySnapshots.payload}->'rows')`,
      })
      .from(relaySnapshots)
      .where(eq(relaySnapshots.competitionId, comp.id)),
    db
      .select({ message: relayIssues.message, at: relayIssues.createdAt })
      .from(relayIssues)
      .where(and(eq(relayIssues.competitionId, comp.id), isNull(relayIssues.resolvedAt)))
      .orderBy(desc(relayIssues.createdAt))
      .limit(50),
  ]);

  return NextResponse.json({
    ok: true,
    received: units.size,
    upserted,
    units: summary.map((u) => ({ ...u, category: relayCategory(u.group, u.eventName) ?? `? ${u.group}` })),
    issues,
  });
}

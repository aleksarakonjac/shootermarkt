import { NextRequest, NextResponse } from "next/server";
import { parseLane } from "@shootermarkt/sius-relay/odf";
import { packShots, type LiveTuple } from "@/lib/live-patch";
import { broadcastLive, IDLE_MS, liveInterval, liveState } from "@/lib/live-viewers";
import { readRelayJson, relayAuthorized } from "@/lib/relay";
import { toShots } from "@/lib/relay-shots";

const MAX_JSON = 8 * 1024 * 1024;
/** Hitaca po strelcu u poruci: poslednjih par pokriva jednu propuštenu poruku. */
const SHOTS_PER_MESSAGE = 3;

/**
 * Brza putanja: novi hici (MQTT) pravo gledaocima, bez upisa u bazu. Rezultate upisuje /api/relay/ingest na 30 s;
 * on proverava takmičenje i pravi `relay_live`, pa bez skorašnjeg ingest-a ovde nema šta da se pošalje.
 * `liveMs` kaže relay-u koliko da čeka do sledećeg slanja (retko kad niko ne gleda).
 */
export async function POST(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });
  const body = (await readRelayJson(req, MAX_JSON)) as { competitionId?: unknown; lanes?: unknown } | null;
  const competitionId = body?.competitionId;
  if (!Number.isInteger(competitionId) || !Array.isArray(body?.lanes) || body.lanes.length > 1000) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }
  const state = await liveState(competitionId as number);
  if (!state || state.total === 0 || state.overBudget) return NextResponse.json({ ok: true, liveMs: IDLE_MS });

  const rows = new Map<string, LiveTuple[]>(); // po disciplini
  for (const json of body.lanes) {
    const lane = typeof json === "string" ? parseLane(json) : null;
    if (!lane || lane.row.total == null || !lane.row.shotNum) continue;
    const discipline = lane.key.split("|")[0];
    const shooterId = state.bibs[`${discipline}|${lane.row.bib}`];
    if (!shooterId) continue; // još nije upisan u bazu: stranica ga dobija posle prvog ingest-a
    const { total, inners, series, shotNum, shots } = lane.row;
    const tuple: LiveTuple = [shooterId, total, inners, series, shotNum, packShots(toShots(discipline, "qual", (shots ?? []).slice(-SHOTS_PER_MESSAGE)))];
    rows.set(discipline, [...(rows.get(discipline) ?? []), tuple]);
  }
  await broadcastLive(competitionId as number, state, [...rows].map(([discipline, r]) => ({ discipline, event: "shots" as const, payload: { r } })));
  return NextResponse.json({ ok: true, liveMs: liveInterval(state.total) });
}

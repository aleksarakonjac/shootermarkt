import { NextRequest, NextResponse } from "next/server";
import { joinLive, leaveLive } from "@/lib/live-viewers";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Gledalac traži (ili produžava) Realtime mesto, odnosno ga vraća (`leave`, preko sendBeacon). */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  let body: { id?: unknown; competitionId?: unknown; discipline?: unknown; leave?: unknown } | null = null;
  try { body = raw.length <= 500 ? JSON.parse(raw) : null; } catch { /* neispravan JSON → 400 */ }
  if (!body || typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  if (body.leave === true) {
    await leaveLive(body.id);
    return new NextResponse(null, { status: 204 });
  }
  const { competitionId, discipline } = body;
  if (!Number.isInteger(competitionId) || (competitionId as number) <= 0 || (competitionId as number) > 2 ** 31 - 1 || typeof discipline !== "string" || !/^[A-Z0-9]{0,16}$/.test(discipline)) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }
  return NextResponse.json(await joinLive(body.id, competitionId as number, discipline), { headers: { "Cache-Control": "no-store" } });
}

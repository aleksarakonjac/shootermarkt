import { NextRequest, NextResponse } from "next/server";
import { relayAuthorized } from "@/lib/relay";
import { saveStartList } from "@/lib/relay-start-list-save";

export const runtime = "nodejs";
export const maxDuration = 60;

// Agent (laptop operatera): POST ?competitionId=…&name=prijave.xlsx, telo = fajl (lib/relay-start-list-save).
export async function POST(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const { status, body } = await saveStartList(Number(q.get("competitionId")), q.get("name") ?? "", Buffer.from(await req.arrayBuffer()));
  return NextResponse.json(body, { status });
}

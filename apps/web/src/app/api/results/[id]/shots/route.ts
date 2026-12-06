import { NextResponse } from "next/server";
import { loadResultShots } from "@/lib/result-shots";
import { shotsCacheHeaders } from "@/lib/shots-cache";

/** Pogoci jednog rezultata po fazi; učitava se tek kad korisnik otvori metu. Keš: lib/shots-cache. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const { competitionId, stages } = await loadResultShots(id);
  const headers = shotsCacheHeaders({
    competitionId: competitionId ?? 0, resultId: id,
    live: stages.some((s) => s.live), empty: stages.length === 0 || competitionId == null,
  });
  return NextResponse.json({ stages }, { headers });
}

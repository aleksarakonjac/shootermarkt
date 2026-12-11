import { NextResponse } from "next/server";
import { loadTeamShots } from "@/lib/result-shots";
import { shotsCacheHeaders } from "@/lib/shots-cache";

/** Pogoci jednog člana miks tima (1 ili 2) po fazi; kao /api/results/[id]/shots. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; member: string }> }) {
  const { id, member } = await params;
  const teamId = Number(id);
  if (!Number.isInteger(teamId) || teamId <= 0 || teamId > 2_147_483_647 || !/^[12]$/.test(member)) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const { competitionId, stages } = await loadTeamShots(teamId, Number(member));
  const headers = shotsCacheHeaders({ competitionId: competitionId ?? 0, teamId, live: stages.some((s) => s.live), empty: stages.length === 0 || competitionId == null });
  return NextResponse.json({ stages }, { headers });
}

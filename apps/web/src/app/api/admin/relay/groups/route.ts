import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { saveGroups } from "@/lib/relay-start-list-save";

// Admin → Live relay: POST { competitionId, groups: { "<startni broj>": "U16" } } — ručna grupa strelaca koji je nemaju.
export async function POST(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const b = (await req.json().catch(() => null)) as { competitionId?: unknown; groups?: unknown } | null;
  const { status, body } = await saveGroups(Number(b?.competitionId), b?.groups);
  return NextResponse.json(body, { status });
}

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { saveStartList } from "@/lib/relay-start-list-save";

export const runtime = "nodejs";
export const maxDuration = 60;

// Admin → Live relay: POST multipart { competitionId, file } — prijave sa grupama (lib/relay-start-list-save).
export async function POST(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Izaberi Excel ili CSV fajl." }, { status: 400 });
  const { status, body } = await saveStartList(Number(form?.get("competitionId")), file.name, Buffer.from(await file.arrayBuffer()));
  return NextResponse.json(body, { status });
}

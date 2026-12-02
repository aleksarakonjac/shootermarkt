import { NextRequest, NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { relayIssues } from "@shootermarkt/db/schema";
import { requireAdmin } from "@/lib/admin-auth";

// PATCH { resolved: boolean } → poruka live relay-a rešena / ponovo otvorena (admin → Live relay).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const id = Number((await params).id);
  const { resolved } = (await req.json().catch(() => ({}))) as { resolved?: unknown };
  if (!Number.isInteger(id) || typeof resolved !== "boolean") return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  const [row] = await db
    .update(relayIssues)
    .set({ resolvedAt: resolved ? sql`now()` : null })
    .where(eq(relayIssues.id, id))
    .returning({ id: relayIssues.id });
  if (!row) return NextResponse.json({ error: "Nije pronađeno" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

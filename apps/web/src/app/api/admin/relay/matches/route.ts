import { NextRequest, NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitionEvents, competitions } from "@shootermarkt/db/schema";
import { requireAdmin } from "@/lib/admin-auth";
import { revalidateCompetitionPages } from "@/lib/revalidate-public";

export const runtime = "nodejs";

// Admin → Live relay → Priprema: nazivi mečeva višednevnog takmičenja (meč = dan, vidi docs/priprema-takmicenja.md).
// POST { competitionId, matches: [{ date: "YYYY-MM-DD", name }] }. Meč se vezuje za datum; postojeći se preimenuje.
export async function POST(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const body = await req.json().catch(() => null) as { competitionId?: unknown; matches?: unknown } | null;
  const competitionId = Number(body?.competitionId);
  const list = Array.isArray(body?.matches) ? body.matches as { date?: unknown; name?: unknown }[] : [];
  const matches = list.map((m) => ({ date: String(m?.date ?? ""), name: String(m?.name ?? "").trim().replace(/\s+/g, " ") })).filter((m) => m.name);
  if (!Number.isInteger(competitionId) || matches.length === 0 || matches.length > 31) return NextResponse.json({ error: "Upiši bar jedan naziv meča." }, { status: 400 });

  const [comp] = await db.select({ date: competitions.date, dateEnd: competitions.dateEnd }).from(competitions).where(eq(competitions.id, competitionId)).limit(1);
  if (!comp) return NextResponse.json({ error: "Takmičenje ne postoji." }, { status: 404 });
  const last = comp.dateEnd ?? comp.date;
  if (matches.some((m) => !/^\d{4}-\d{2}-\d{2}$/.test(m.date) || m.date < comp.date || m.date > last || m.name.length > 300)) {
    return NextResponse.json({ error: "Datum meča mora biti u trajanju takmičenja, a naziv najviše 300 znakova." }, { status: 400 });
  }
  if (new Set(matches.map((m) => m.name.toLowerCase())).size !== matches.length) return NextResponse.json({ error: "Svaki meč mora imati drugačiji naziv." }, { status: 400 });

  try {
    await db.transaction(async (tx) => {
      for (const m of matches) {
        const [found] = await tx.select({ id: competitionEvents.id }).from(competitionEvents)
          .where(and(eq(competitionEvents.competitionId, competitionId), eq(competitionEvents.date, m.date))).orderBy(competitionEvents.id).limit(1);
        const [taken] = await tx.select({ id: competitionEvents.id }).from(competitionEvents)
          .where(and(eq(competitionEvents.competitionId, competitionId), eq(competitionEvents.name, m.name), ...(found ? [ne(competitionEvents.id, found.id)] : []))).limit(1);
        if (taken) throw new Error(`Naziv „${m.name}“ već ima drugi meč ovog takmičenja.`);
        if (found) await tx.update(competitionEvents).set({ name: m.name }).where(eq(competitionEvents.id, found.id));
        else await tx.insert(competitionEvents).values({ competitionId, name: m.name, date: m.date });
      }
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error && e.message.startsWith("Naziv") ? e.message : "Čuvanje nije uspelo." }, { status: 409 });
  }
  revalidateCompetitionPages([competitionId]);
  return NextResponse.json({ ok: true });
}

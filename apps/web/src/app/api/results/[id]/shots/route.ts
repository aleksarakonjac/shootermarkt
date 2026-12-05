import { NextResponse } from "next/server";
import { loadResultShots } from "@/lib/result-shots";

/** Pogoci jednog rezultata po fazi; učitava se tek kad korisnik otvori metu. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid id" }, { status: 400 });

  const stages = await loadResultShots(id);
  // Završeno: dugo. Faza u toku: kratko, da gledaoci istog strelca dele jedan odgovor.
  // Bez ičega: 5 min — cron/backfill mogu uskoro dopuniti.
  const cache = stages.some((s) => s.live)
    ? "public, s-maxage=10"
    : stages.length ? "public, s-maxage=86400, stale-while-revalidate=604800" : "public, s-maxage=300";
  return NextResponse.json({ stages }, { headers: { "Cache-Control": cache } });
}

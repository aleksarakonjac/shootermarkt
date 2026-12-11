import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@shootermarkt/db";
import { ageCategoryEnum, resultCorrections, results, resultShots, shooters, type AgeCategory, type ResultFix, type Shot } from "@shootermarkt/db/schema";
import { purgeShotsCache } from "@/lib/shots-cache";
import { requireAdmin } from "@/lib/admin-auth";
import { recomputeFormaCache } from "@/lib/forma-cache";
import { CorrectionError, correctResult, deleteResult, FIX_FIELDS, unlockCorrection, type Touched } from "@/lib/result-corrections";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

export type ResultEntry = {
  id: number;
  shooterId: number;
  firstName: string;
  lastName: string;
  category: AgeCategory;
  qualRank: number | null;
  live: boolean;
  correctionId: number | null;
  /** Odakle je rezultat prebačen, npr. "Petrović Ana · kadet". */
  from: { name: string; category: AgeCategory } | null;
} & Required<Omit<ResultFix, "qualSeries" | "qualShots">> & { qualSeries: number[] };
export type DeletedEntry = { correctionId: number; name: string };

type Ctx = { params: Promise<{ id: string }> };
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
const isCategory = (v: unknown): v is AgeCategory => (ageCategoryEnum.enumValues as readonly unknown[]).includes(v);
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** Strelci jedne grupe (disciplina × meč × kategorija), sa ispravkama. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const competitionId = Number((await params).id);
  const q = req.nextUrl.searchParams;
  // Pogoci kvalifikacije jednog rezultata, za ispravku (pravo iz baze, bez keša sa javne stranice).
  const shotsOf = Number(q.get("shotsOf"));
  if (isId(shotsOf)) {
    const [s] = await db.select({ shots: resultShots.shots }).from(resultShots).innerJoin(results, eq(results.id, resultShots.resultId))
      .where(and(eq(resultShots.resultId, shotsOf), eq(resultShots.stage, "qual"), eq(results.competitionId, competitionId)));
    return NextResponse.json({ shots: (s?.shots ?? []) satisfies Shot[] });
  }
  const disciplineId = Number(q.get("disciplineId")), category = q.get("category");
  const eventId = q.get("eventId") ? Number(q.get("eventId")) : null;
  if (!isId(competitionId) || !isId(disciplineId) || !isCategory(category) || (eventId !== null && !isId(eventId))) return bad("Neispravan zahtev");

  const source = alias(shooters, "source");
  const [rows, deleted] = await Promise.all([
    db.select({
      id: results.id, shooterId: shooters.id, firstName: shooters.firstName, lastName: shooters.lastName, category: results.category,
      qualRank: results.qualRank, qualTotal: results.qualTotal, qualInners: results.qualInners, qualRemark: results.qualRemark,
      finalTotal: results.finalTotal, finalRank: results.finalRank, finalRemark: results.finalRemark,
      live: sql<boolean>`coalesce(${results.qualDetail} ? 'live', false)`,
      qualSeries: sql<number[]>`coalesce(${results.qualDetail}->'series', '[]'::jsonb)`,
      correctionId: resultCorrections.id, fromShooterId: source.id, fromCategory: resultCorrections.category,
      fromName: sql<string | null>`${source.lastName} || ' ' || ${source.firstName}`,
    })
      .from(results)
      .innerJoin(shooters, eq(shooters.id, results.shooterId))
      .leftJoin(resultCorrections, and(
        eq(resultCorrections.competitionId, results.competitionId), eq(resultCorrections.disciplineId, results.disciplineId),
        sql`${resultCorrections.competitionEventId} is not distinct from ${results.competitionEventId}`,
        eq(resultCorrections.toShooterId, results.shooterId), eq(resultCorrections.toCategory, results.category), eq(resultCorrections.deleted, false),
      ))
      .leftJoin(source, eq(source.id, resultCorrections.shooterId))
      .where(and(eq(results.competitionId, competitionId), eq(results.disciplineId, disciplineId), eq(results.category, category),
        eventId === null ? isNull(results.competitionEventId) : eq(results.competitionEventId, eventId)))
      .orderBy(sql`${results.qualRank} asc nulls last`, asc(shooters.lastName)),
    db.select({ correctionId: resultCorrections.id, name: sql<string>`${shooters.lastName} || ' ' || ${shooters.firstName}` })
      .from(resultCorrections).innerJoin(shooters, eq(shooters.id, resultCorrections.shooterId))
      .where(and(eq(resultCorrections.competitionId, competitionId), eq(resultCorrections.disciplineId, disciplineId),
        eq(resultCorrections.toCategory, category), eq(resultCorrections.deleted, true),
        eventId === null ? isNull(resultCorrections.competitionEventId) : eq(resultCorrections.competitionEventId, eventId))),
  ]);
  const seen = new Set<number>();
  const entries: ResultEntry[] = rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map(({ fromShooterId, fromCategory, fromName, ...r }) => ({
    ...r,
    from: fromName && fromCategory && (fromShooterId !== r.shooterId || fromCategory !== r.category) ? { name: fromName, category: fromCategory } : null,
  }));
  return NextResponse.json({ entries, deleted: deleted satisfies DeletedEntry[] });
}

/** null = neispravno. Skorovi se čuvaju kao tekst sa jednom decimalom (kolona numeric). */
function parseValues(raw: unknown): ResultFix | null {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string | number | null> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!(FIX_FIELDS as readonly string[]).includes(k)) return null;
    if (k === "qualSeries") {
      if (!Array.isArray(v) || v.length > 20 || !v.every((x) => typeof x === "number" && x >= 0 && x <= 1100)) return null;
      out[k] = v.map((x: number) => Math.round(x * 10) / 10) as never;
    } else if (k === "qualShots") {
      if (!v || typeof v !== "object" || Array.isArray(v)) return null;
      const shots = Object.entries(v);
      if (shots.length > 200 || !shots.every(([n, s]) => /^\d{1,3}$/.test(n) && Number(n) >= 1 && typeof s === "number" && s >= 0 && s <= 10.9)) return null;
      out[k] = Object.fromEntries(shots.map(([n, s]) => [n, Math.round((s as number) * 10) / 10])) as never;
    } else if (v === null) out[k] = null;
    else if (k === "qualTotal" || k === "finalTotal") {
      if (typeof v !== "number" || !(v >= 0 && v <= 1500)) return null;
      out[k] = v.toFixed(1);
    } else if (k === "qualInners" || k === "finalRank") {
      if (!Number.isInteger(v) || (v as number) < (k === "finalRank" ? 1 : 0) || (v as number) > 500) return null;
      out[k] = v as number;
    } else {
      if (typeof v !== "string" || !/^[A-Z0-9+]{1,10}$/.test(v)) return null;
      out[k] = v;
    }
  }
  return out as ResultFix;
}

async function apply(work: () => Promise<Touched>) {
  try {
    const { shooters: ids, shots } = await work();
    await recomputeFormaCache(ids);
    if (shots?.length) await purgeShotsCache(shots).catch((e) => console.error("[corrections] shots purge", e));
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof CorrectionError) return NextResponse.json({ error: e.message, canSwap: e.canSwap }, { status: e.status });
    throw e;
  }
}

/** Ispravka jednog rezultata: { resultId, shooterId?, category?, values?, swap? }. */
async function handlePATCH(req: NextRequest, { params }: Ctx) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const competitionId = Number((await params).id);
  const body = await req.json().catch(() => null);
  const values = parseValues(body?.values);
  if (!isId(competitionId) || !isId(body?.resultId) || !values
    || (body.shooterId !== undefined && !isId(body.shooterId)) || (body.category !== undefined && !isCategory(body.category))) return bad("Proveri unete vrednosti.");
  return apply(() => correctResult(competitionId, body.resultId, { shooterId: body.shooterId, category: body.category, values, swap: body.swap === true }));
}

/** Otključava ispravku: { correctionId }. */
async function handlePOST(req: NextRequest, { params }: Ctx) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const competitionId = Number((await params).id);
  const body = await req.json().catch(() => null);
  if (!isId(competitionId) || !isId(body?.correctionId)) return bad("Neispravan zahtev");
  return apply(() => unlockCorrection(competitionId, body.correctionId));
}

/** Briše jedan rezultat: { resultId }. */
async function handleDELETE(req: NextRequest, { params }: Ctx) {
  const denied = await requireAdmin();
  if (denied) return denied;
  const competitionId = Number((await params).id);
  const body = await req.json().catch(() => null);
  if (!isId(competitionId) || !isId(body?.resultId)) return bad("Neispravan zahtev");
  return apply(() => deleteResult(competitionId, body.resultId));
}

export const PATCH = revalidatesPublicSite(handlePATCH);
export const POST = revalidatesPublicSite(handlePOST);
export const DELETE = revalidatesPublicSite(handleDELETE);

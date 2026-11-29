import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitionAwards, competitions } from "@shootermarkt/db/schema";
import { requireAdmin } from "@/lib/admin-auth";
import { revalidatesPublicSite } from "@/lib/revalidate-public";
import { getCompetitionAwardOverview } from "@/lib/competition-award-data";
import {
  COMPETITION_AWARD_RULES,
  WALTHER_YOUTH_CUP_AWARD_SCHEME,
  type CompetitionAwardType,
} from "@/lib/competition-awards";

type RouteContext = { params: Promise<{ id: string }> };

function isAwardType(value: unknown): value is CompetitionAwardType {
  return typeof value === "string" && Object.hasOwn(COMPETITION_AWARD_RULES, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

async function getCompetitionId(id: string) {
  if (!/^\d{1,9}$/.test(id)) return null;
  const competitionId = Number(id);
  const [competition] = await db
    .select({ id: competitions.id, awardScheme: competitions.awardScheme })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  return competition ?? null;
}

function isWaltherAwardCompetition(competition: { awardScheme: string | null } | null) {
  return competition?.awardScheme === WALTHER_YOUTH_CUP_AWARD_SCHEME;
}

async function handleGET(_req: NextRequest, { params }: RouteContext) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  const competition = await getCompetitionId(id);
  if (!competition) return NextResponse.json({ error: "Takmičenje nije pronađeno" }, { status: 404 });
  if (!isWaltherAwardCompetition(competition)) {
    return NextResponse.json({ error: "Ovo takmičenje nema Walther Youth Cup nagradni prikaz" }, { status: 409 });
  }

  return NextResponse.json(await getCompetitionAwardOverview(competition.id));
}

async function handlePOST(req: NextRequest, { params }: RouteContext) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  const competition = await getCompetitionId(id);
  if (!competition) return NextResponse.json({ error: "Takmičenje nije pronađeno" }, { status: 404 });
  if (!isWaltherAwardCompetition(competition)) {
    return NextResponse.json({ error: "Ovo takmičenje nema Walther Youth Cup nagradni prikaz" }, { status: 409 });
  }
  const competitionId = competition.id;

  const body = await req.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }
  const { awardType, resultId } = body;
  if (!isAwardType(awardType) || !isInteger(resultId)) {
    return NextResponse.json({ error: "Izaberi važeću nagradu i rezultat" }, { status: 400 });
  }

  const overview = await getCompetitionAwardOverview(competitionId);
  const recommendation = overview.recommendations[awardType];
  if (recommendation.waitingForMainApproval) {
    return NextResponse.json({ error: "Prvo potvrdi glavnu nagradu za ovu grupu" }, { status: 409 });
  }
  if (!recommendation.candidates.some((candidate) => candidate.resultId === resultId)) {
    return NextResponse.json({ error: "Rezultat više nije predlog za ovu nagradu" }, { status: 409 });
  }

  const previous = await db
    .select({ resultId: competitionAwards.resultId })
    .from(competitionAwards)
    .where(and(
      eq(competitionAwards.competitionId, competitionId),
      eq(competitionAwards.awardType, awardType),
    ))
    .limit(1);

  await db
    .insert(competitionAwards)
    .values({ competitionId, awardType, resultId })
    .onConflictDoUpdate({
      target: [competitionAwards.competitionId, competitionAwards.awardType],
      set: { resultId, approvedAt: new Date() },
    });

  if (
    (awardType === "rifle_main" && previous[0]?.resultId !== resultId)
    || (awardType === "pistol_main" && previous[0]?.resultId !== resultId)
  ) {
    const secondType = awardType === "rifle_main" ? "rifle_second" : "pistol_second";
    await db
      .delete(competitionAwards)
      .where(and(
        eq(competitionAwards.competitionId, competitionId),
        eq(competitionAwards.awardType, secondType),
      ));
  }

  return NextResponse.json({ ok: true });
}

async function handleDELETE(req: NextRequest, { params }: RouteContext) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  const competition = await getCompetitionId(id);
  if (!competition) return NextResponse.json({ error: "Takmičenje nije pronađeno" }, { status: 404 });
  if (!isWaltherAwardCompetition(competition)) {
    return NextResponse.json({ error: "Ovo takmičenje nema Walther Youth Cup nagradni prikaz" }, { status: 409 });
  }
  const competitionId = competition.id;

  const body = await req.json().catch(() => null);
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Neispravan zahtev" }, { status: 400 });
  }
  const { awardType } = body;
  if (!isAwardType(awardType)) {
    return NextResponse.json({ error: "Izaberi važeću nagradu" }, { status: 400 });
  }

  const types = awardType === "rifle_main"
    ? ["rifle_main", "rifle_second"]
    : awardType === "pistol_main"
      ? ["pistol_main", "pistol_second"]
      : [awardType];
  await db
    .delete(competitionAwards)
    .where(and(
      eq(competitionAwards.competitionId, competitionId),
      inArray(competitionAwards.awardType, types),
    ));

  return NextResponse.json({ ok: true });
}

export const GET = handleGET;
export const POST = revalidatesPublicSite(handlePOST);
export const DELETE = revalidatesPublicSite(handleDELETE);

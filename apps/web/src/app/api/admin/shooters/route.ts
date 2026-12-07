import { NextRequest, NextResponse } from "next/server";
import { db } from "@shootermarkt/db";
import { shooters, clubs } from "@shootermarkt/db/schema";
import { eq, ilike, or, and } from "drizzle-orm";
import { requireAdmin } from "@/lib/admin-auth";
import { matchedPreviousLastName, previousLastNameLike } from "@/lib/previous-last-name";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

export async function GET(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const q = req.nextUrl.searchParams.get("q");
  const data = await db
    .select({
      id: shooters.id,
      firstName: shooters.firstName,
      lastName: shooters.lastName,
      previousLastNames: shooters.previousLastNames,
      nationality: shooters.nationality,
      gender: shooters.gender,
      apparatus: shooters.apparatus,
      birthYear: shooters.birthYear,
      verified: shooters.verified,
      issfId: shooters.issfId,
      clubName: clubs.name,
    })
    .from(shooters)
    .leftJoin(clubs, eq(shooters.clubId, clubs.id))
    .where(
      q
        ? and(
            ...q
              .split(/\s+/)
              .filter(Boolean)
              .map((word) =>
                or(ilike(shooters.firstName, `%${word}%`), ilike(shooters.lastName, `%${word}%`), previousLastNameLike(shooters.previousLastNames, `%${word}%`))
              )
          )
        : undefined
    )
    .orderBy(shooters.lastName);

  return NextResponse.json(
    data.map(({ previousLastNames, ...s }) => ({
      ...s,
      matchedLastName: q ? matchedPreviousLastName(q, s.firstName, s.lastName, previousLastNames) : null,
    }))
  );
}

async function handlePOST(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const body = await req.json();
  const { firstName, lastName, nationality, gender, birthYear, birthDate, clubId, issfId } = body;

  if (!firstName?.trim() || !lastName?.trim()) {
    return NextResponse.json({ error: "Ime i prezime su obavezni" }, { status: 400 });
  }

  const [shooter] = await db
    .insert(shooters)
    .values({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      nationality: nationality?.trim() || null,
      gender: gender || null,
      birthYear: birthDate
        ? new Date(birthDate).getFullYear()
        : birthYear ? parseInt(birthYear) : null,
      birthDate: birthDate || null,
      clubId: clubId ? parseInt(clubId) : null,
      issfId: issfId?.trim() || null,
      verified: false,
      createdBySelf: false,
    })
    .returning({ id: shooters.id });

  return NextResponse.json({ id: shooter.id });
}

export const POST = revalidatesPublicSite(handlePOST);

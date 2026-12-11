import { NextRequest, NextResponse } from "next/server";
import { db } from "@shootermarkt/db";
import { shooters, clubs } from "@shootermarkt/db/schema";
import { eq, and } from "drizzle-orm";
import { requireAdmin } from "@/lib/admin-auth";
import { matchedPreviousLastName, shooterNameLike } from "@/lib/previous-last-name";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

export async function GET(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const q = req.nextUrl.searchParams.get("q");
  const words = (q ?? "").split(/\s+/).map((w) => shooterNameLike(w, "contains")).filter((w) => w !== undefined);
  if (q?.trim() && words.length === 0) return NextResponse.json([]); // upit bez ijednog slova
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
      and(...words) // bez upita: svi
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

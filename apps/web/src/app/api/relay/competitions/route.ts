import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions, countries } from "@shootermarkt/db/schema";
import { readRelayJson, relayAuthorized } from "@/lib/relay";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null);

// Agent (GUI operatera): takmičenja iz kalendara koja su u toku ili slede + države za kreiranje novog.
export async function GET(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });

  const [list, countryList] = await Promise.all([
    db
      .select({
        id: competitions.id,
        name: sql<string>`coalesce(${competitions.nameSr}, ${competitions.name})`,
        date: competitions.date,
        dateEnd: competitions.dateEnd,
        location: sql<string | null>`coalesce(${competitions.locationSr}, ${competitions.location})`,
        country: countries.code,
        level: competitions.level,
      })
      .from(competitions)
      .leftJoin(countries, eq(competitions.countryId, countries.id))
      // Ingest prima samo domaća takmičenja (bez ISSF/SIUS izvora) u ±2 dana; lista prikazuje i ona koja tek slede.
      .where(and(
        gte(sql`coalesce(${competitions.dateEnd}, ${competitions.date})`, day(-2)), lte(competitions.date, day(120)),
        isNull(competitions.issfId), isNull(competitions.siusId),
      ))
      .orderBy(asc(competitions.date))
      .limit(200),
    db
      .select({ id: countries.id, code: countries.code, name: sql<string>`coalesce(${countries.nameSr}, ${countries.name})` })
      .from(countries)
      .orderBy(asc(sql`coalesce(${countries.nameSr}, ${countries.name})`)),
  ]);
  return NextResponse.json({ competitions: list, countries: countryList });
}

// Operater pravi takmičenje kog nema u kalendaru (osnovni podaci; admin kasnije dopuni ostalo).
async function handlePOST(req: NextRequest) {
  if (!relayAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Pogrešan token" }, { status: 401 });
  const b = (await readRelayJson(req, 10_000)) as Record<string, unknown> | null;
  const name = text(b?.name, 300);
  const location = b?.location == null || b.location === "" ? null : text(b.location, 200);
  const { date, dateEnd, countryId, level } = b ?? {};
  if (!name || !isDate(date) || (dateEnd != null && dateEnd !== "" && (!isDate(dateEnd) || dateEnd < date))) {
    return NextResponse.json({ error: "Naziv i ispravni datumi su obavezni" }, { status: 400 });
  }
  if (level !== "national" && level !== "international") return NextResponse.json({ error: "Nivo: državno ili međunarodno" }, { status: 400 });
  if (!Number.isInteger(countryId)) return NextResponse.json({ error: "Izaberi državu" }, { status: 400 });
  const [country] = await db.select({ id: countries.id, code: countries.code }).from(countries).where(eq(countries.id, countryId as number)).limit(1);
  if (!country) return NextResponse.json({ error: "Nepoznata država" }, { status: 400 });

  // Dupli klik / dva operatera: isto ime i datum = isto takmičenje.
  const [existing] = await db
    .select({ id: competitions.id, name: competitions.name })
    .from(competitions)
    .where(and(eq(competitions.date, date), sql`lower(${competitions.name}) = lower(${name})`))
    .limit(1);
  if (existing) return NextResponse.json(existing);

  const [comp] = await db
    .insert(competitions)
    .values({
      name,
      date,
      dateEnd: isDate(dateEnd) && dateEnd !== date ? dateEnd : null,
      location,
      countryId: country.id,
      level,
      disciplineGroups: ["air"], // agent nosi samo 10m vazdušno (ARM/ARW/APM/APW)
      // ponytail: vremenska zona samo za Srbiju; ostale UTC dok admin ne ispravi
      timezone: country.code === "SRB" ? "Europe/Belgrade" : "UTC",
    })
    .returning({ id: competitions.id, name: competitions.name });
  return NextResponse.json(comp);
}

export const POST = revalidatesPublicSite(handlePOST);

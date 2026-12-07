import { notFound } from "next/navigation";
import { db } from "@shootermarkt/db";
import { competitions, countries, results } from "@shootermarkt/db/schema";
import { eq, count } from "drizzle-orm";
import { CompetitionEditClient } from "./competition-edit-client";
import type { Metadata } from "next";
import type { CompetitionLevel } from "@shootermarkt/db/pdf-import-types";
import { getCompetitionAwardOverview } from "@/lib/competition-award-data";

export const metadata: Metadata = { title: "Admin · Uredi takmičenje" };

export default async function CompetitionEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const compId = parseInt(id);
  if (isNaN(compId)) notFound();

  const [comp, [{ resultCount }], countryRows, awardOverview] = await Promise.all([
    db.query.competitions.findFirst({ where: eq(competitions.id, compId) }),
    db.select({ resultCount: count() }).from(results).where(eq(results.competitionId, compId)),
    db.select({ id: countries.id, name: countries.name, nameSr: countries.nameSr, nameEn: countries.nameEn, code2: countries.code2, code: countries.code, nocCode: countries.nocCode }).from(countries).orderBy(countries.name),
    getCompetitionAwardOverview(compId),
  ]);

  if (!comp) notFound();

  return (
    <CompetitionEditClient
      competition={{
        id: comp.id,
        name: comp.name,
        nameSr: comp.nameSr,
        nameEn: comp.nameEn,
        date: comp.date,
        dateEnd: comp.dateEnd,
        location: comp.location,
        locationSr: comp.locationSr,
        locationEn: comp.locationEn,
        countryId: comp.countryId,
        level: comp.level as CompetitionLevel,
        issfId: comp.issfId,
        siusId: comp.siusId,
        tags: comp.tags ?? [],
        disciplineGroups: comp.disciplineGroups ?? [],
        eventType: comp.eventType,
        ageCategory: comp.ageCategory,
        focusPriority: comp.focusPriority,
        resultCount,
        logoUrl: comp.logoUrl,
        awardScheme: comp.awardScheme,
        awardsDate: comp.awardsDate,
        honors: comp.honors,
        honorsHomepageUntil: comp.honorsHomepageUntil,
        honorsTitle: comp.honorsTitle,
        honorsTitleEn: comp.honorsTitleEn,
        honorsHomepageScopes: comp.honorsHomepageScopes,
        honorsLogoFramed: comp.honorsLogoFramed,
      }}
      countries={countryRows}
      awardOverview={awardOverview}
    />
  );
}

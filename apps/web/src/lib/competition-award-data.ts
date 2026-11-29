import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { clubs, competitionAwards, competitionEvents, competitions, countries, disciplines, results, shooters } from "@shootermarkt/db/schema";
import {
  COMPETITION_AWARD_TYPES,
  isCompetitionAwardDay,
  recommendCompetitionAwards,
  type ApprovedAwardIds,
  type CompetitionAwardType,
  type CompetitionAwardOverview,
  type QualificationAwardCandidate,
} from "./competition-awards";

const AWARD_TYPES = new Set<string>(COMPETITION_AWARD_TYPES);

function isAwardType(value: string): value is CompetitionAwardType {
  return AWARD_TYPES.has(value);
}

export async function getCompetitionAwardOverview(competitionId: number): Promise<CompetitionAwardOverview> {
  const [rows, approvedRows] = await Promise.all([
    db
      .select({
        resultId: results.id,
        shooterId: results.shooterId,
        firstName: shooters.firstName,
        lastName: shooters.lastName,
        clubName: clubs.name,
        avatarUrl: shooters.avatarUrl,
        countryCode2: countries.code2,
        disciplineCode: disciplines.code,
        category: results.category,
        qualTotal: results.qualTotal,
        qualRank: results.qualRank,
        qualRemark: results.qualRemark,
        eventDate: competitionEvents.date,
        competitionDate: competitions.date,
        competitionDateEnd: competitions.dateEnd,
        awardDate: competitions.awardsDate,
      })
      .from(results)
      .innerJoin(competitions, eq(results.competitionId, competitions.id))
      .innerJoin(shooters, eq(results.shooterId, shooters.id))
      .leftJoin(countries, eq(countries.nocCode, shooters.nationality))
      .innerJoin(disciplines, eq(results.disciplineId, disciplines.id))
      .leftJoin(competitionEvents, eq(results.competitionEventId, competitionEvents.id))
      .leftJoin(clubs, eq(results.clubId, clubs.id))
      .where(and(
        eq(results.competitionId, competitionId),
        inArray(disciplines.code, ["ARM", "ARW", "APM", "APW"]),
        isNotNull(results.qualTotal),
      )),
    db
      .select({ awardType: competitionAwards.awardType, resultId: competitionAwards.resultId })
      .from(competitionAwards)
      .where(eq(competitionAwards.competitionId, competitionId)),
  ]);

  const candidates: QualificationAwardCandidate[] = rows
    .filter((row) => row.qualTotal != null
      && isCompetitionAwardDay(
        row.eventDate,
        row.competitionDate,
        row.awardDate ?? row.competitionDateEnd ?? row.competitionDate,
      ))
    .map((row) => ({
      resultId: row.resultId,
      shooterId: row.shooterId,
      firstName: row.firstName,
      lastName: row.lastName,
      clubName: row.clubName,
      avatarUrl: row.avatarUrl,
      countryCode2: row.countryCode2,
      disciplineCode: row.disciplineCode,
      category: row.category,
      qualTotal: row.qualTotal!,
      qualRank: row.qualRank,
      qualRemark: row.qualRemark,
      gender: row.disciplineCode.endsWith("M") ? "M" : "F",
    }));

  const approved: ApprovedAwardIds = {};
  for (const row of approvedRows) {
    if (isAwardType(row.awardType)) approved[row.awardType] = row.resultId;
  }

  return { candidates, recommendations: recommendCompetitionAwards(candidates, approved) };
}

export async function getPublicCompetitionAwardWinners(competitionId: number) {
  const { recommendations } = await getCompetitionAwardOverview(competitionId);
  const winners: Record<CompetitionAwardType, QualificationAwardCandidate | null> = {
    rifle_main: null,
    rifle_second: null,
    pistol_main: null,
    pistol_second: null,
  };
  for (const type of COMPETITION_AWARD_TYPES) {
    const recommendation = recommendations[type];
    winners[type] = recommendation.approvedIsCurrent
      ? recommendation.candidates.find((candidate) => candidate.resultId === recommendation.approvedResultId) ?? null
      : null;
  }
  return winners;
}

export const COMPETITION_AWARD_RULES = {
  rifle_main: {
    group: "rifle",
    label: "Walther vazdušna puška",
    tier: "main",
  },
  rifle_second: {
    group: "rifle",
    label: "Meyer oprema za pušku",
    tier: "second",
  },
  pistol_main: {
    group: "pistol",
    label: "Walther vazdušni pištolj",
    tier: "main",
  },
  pistol_second: {
    group: "pistol",
    label: "Smart Grip rukohvat za pištolj",
    tier: "second",
  },
} as const;

export const COMPETITION_AWARD_TYPES = ["rifle_main", "rifle_second", "pistol_main", "pistol_second"] as const;
export const WALTHER_YOUTH_CUP_AWARD_SCHEME = "walther_youth_cup" as const;
export type CompetitionAwardType = (typeof COMPETITION_AWARD_TYPES)[number];
export type AwardGender = "M" | "F";

export type QualificationAwardCandidate = {
  resultId: number;
  shooterId: number;
  firstName: string;
  lastName: string;
  clubName: string | null;
  avatarUrl: string | null;
  countryCode2: string | null;
  disciplineCode: string;
  category: string;
  qualTotal: string;
  qualRank: number | null;
  qualRemark: string | null;
  gender: AwardGender;
};

export type ApprovedAwardIds = Partial<Record<CompetitionAwardType, number>>;

export type AwardRecommendation = {
  type: CompetitionAwardType;
  candidates: QualificationAwardCandidate[];
  approvedResultId: number | null;
  approvedIsCurrent: boolean;
  waitingForMainApproval: boolean;
};

export type CompetitionAwardOverview = {
  candidates: QualificationAwardCandidate[];
  recommendations: Record<CompetitionAwardType, AwardRecommendation>;
};

export function isCompetitionAwardDay(
  resultEventDate: string | null,
  competitionStartDate: string,
  awardDate: string,
) {
  return (resultEventDate ?? competitionStartDate) === awardDate;
}

export function formatCompetitionAwardDate(date: string, locale: string) {
  const formattedLocale = locale === "en" ? "en-GB" : "sr-Latn-RS";
  return new Intl.DateTimeFormat(formattedLocale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

const DISCIPLINES: Record<"rifle" | "pistol", ReadonlySet<string>> = {
  rifle: new Set(["ARM", "ARW"]),
  pistol: new Set(["APM", "APW"]),
};

const UNRANKED_REMARKS = new Set(["DSQ", "DNS", "DNF"]);

function validQualification(candidate: QualificationAwardCandidate) {
  return Number.isFinite(Number(candidate.qualTotal))
    && Number(candidate.qualTotal) > 0
    && !UNRANKED_REMARKS.has(candidate.qualRemark ?? "");
}

function highestScorers(candidates: QualificationAwardCandidate[]) {
  const valid = candidates.filter(validQualification);
  if (valid.length === 0) return [];
  const highest = Math.max(...valid.map((candidate) => Number(candidate.qualTotal)));
  return valid
    .filter((candidate) => Number(candidate.qualTotal) === highest)
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
}

export function recommendCompetitionAwards(
  input: QualificationAwardCandidate[],
  approved: ApprovedAwardIds = {},
): Record<CompetitionAwardType, AwardRecommendation> {
  const candidates = input.filter(validQualification);
  const rifle = candidates.filter((candidate) => DISCIPLINES.rifle.has(candidate.disciplineCode));
  const pistol = candidates.filter((candidate) => DISCIPLINES.pistol.has(candidate.disciplineCode));

  function groupRecommendations(
    mainType: "rifle_main" | "pistol_main",
    secondType: "rifle_second" | "pistol_second",
    groupCandidates: QualificationAwardCandidate[],
  ) {
    const mainCandidates = highestScorers(groupCandidates);
    const mainApprovedId = approved[mainType] ?? null;
    const mainApprovedIsCurrent = mainApprovedId != null && mainCandidates.some((candidate) => candidate.resultId === mainApprovedId);
    const approvedMain = mainApprovedIsCurrent
      ? mainCandidates.find((candidate) => candidate.resultId === mainApprovedId)
      : undefined;
    const topGenders = new Set(mainCandidates.map((candidate) => candidate.gender));
    const awardBasisGender = approvedMain?.gender ?? (topGenders.size === 1 ? mainCandidates[0]?.gender : undefined);
    const waitingForMainApproval = !approvedMain;
    const secondCandidates = awardBasisGender
      ? highestScorers(groupCandidates.filter((candidate) => candidate.gender !== awardBasisGender))
      : [];
    const secondApprovedId = approved[secondType] ?? null;
    const secondApprovedIsCurrent = !waitingForMainApproval
      && secondApprovedId != null
      && secondCandidates.some((candidate) => candidate.resultId === secondApprovedId);

    return {
      main: {
        type: mainType,
        candidates: mainCandidates,
        approvedResultId: mainApprovedId,
        approvedIsCurrent: mainApprovedIsCurrent,
        waitingForMainApproval: false,
      } satisfies AwardRecommendation,
      second: {
        type: secondType,
        candidates: secondCandidates,
        approvedResultId: secondApprovedId,
        approvedIsCurrent: secondApprovedIsCurrent,
        waitingForMainApproval,
      } satisfies AwardRecommendation,
    };
  }

  const rifleRecommendations = groupRecommendations("rifle_main", "rifle_second", rifle);
  const pistolRecommendations = groupRecommendations("pistol_main", "pistol_second", pistol);
  return {
    rifle_main: rifleRecommendations.main,
    rifle_second: rifleRecommendations.second,
    pistol_main: pistolRecommendations.main,
    pistol_second: pistolRecommendations.second,
  };
}

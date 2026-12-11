import {
  pgTable,
  primaryKey,
  serial,
  varchar,
  text,
  boolean,
  integer,
  smallint,
  decimal,
  jsonb,
  timestamp,
  date,
  pgEnum,
  index,
  uniqueIndex,
  unique,
  check,
  customType,
  uuid,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { ReviewRow, RemarkDetails } from "./pdf-import-types";
import { foldNameSql } from "./name-match";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// ── Enums ─────────────────────────────────────────────────────────────────────

export const disciplineCodeEnum = pgEnum("discipline_code", [
  // 10m Air
  "ARM",  // Air Rifle Men
  "ARW",  // Air Rifle Women
  "APM",  // Air Pistol Men
  "APW",  // Air Pistol Women
  // 10m Mixed Team
  "ARMT", // Air Rifle Mixed Team
  "APMT", // Air Pistol Mixed Team
  // 50m Rifle (MK Puška)
  "R3PM", // Rifle 3-Position Men (3x40 Senior)
  "R3PW", // Rifle 3-Position Women (3x40 Senior)
  "R3JM", // Rifle 3-Position Junior Men (3x20)
  "R3JW", // Rifle 3-Position Junior Women (3x20)
  "RPRM", // 50m Rifle Prone Men (60 hitaca)
  "RPRW", // 50m Rifle Prone Women (60 hitaca)
  // Pistol
  "SPW",  // 25m Sport Pistol Women
  "SPM",  // 25m Sport Pistol Men (nacionalna disciplina, format kao SPW)
  "RFPM", // 25m Rapid Fire Pistol Men — finale broji pogotke (ISSF 6.17.4, docs/discipline-catalog.md)
  "FPM",  // 50m Free Pistol Men
  "FPW",  // 50m Free Pistol Women
  "STPM", // 25m Standard Pistol Men
  "STPW", // 25m Standard Pistol Women
  // 300m Rifle — sve celi brojevi, bez finala
  "R3P300M", // 300m Rifle 3x20 Men
  "R3P300W", // 300m Rifle 3x20 Women
  "RPR300M", // 300m Rifle Prone Men
  "RPR300W", // 300m Rifle Prone Women
  "STR300",  // 300m Standard Rifle 3x20 Open (mešana konkurencija, gender null)
  // ESC Challenge Solo — pogoci, ne ulazi u formu
  "SOLOARM", "SOLOARW", "SOLOAPM", "SOLOAPW",
]);

export const competitionLevelEnum = pgEnum("competition_level", [
  "club",
  "regional",
  "national",
  "international",
  "continental",
  "world",
  "olympic",
]);

export const eventTypeEnum = pgEnum("event_type", [
  "championship",
  "world_cup",
  "champions_league",
  "cup",
  "grand_prix",
  "league_round",
  "friendly",
  "other",
]);

export const ageCategoryEnum = pgEnum("age_category", [
  "pionir",
  "kadet",
  "mladji_junior",
  "junior",
  "mladji_senior",
  "senior",
  "master",
  "open",
]);

export const scoringTypeEnum = pgEnum("scoring_type", [
  "individual",
  "team",
  "both",
]);

export const structureTypeEnum = pgEnum("structure_type", [
  "series",
  "positions_series",
]);

export const resultSourceEnum = pgEnum("result_source", [
  "pdf_import",
  "manual",
  "issf_import",
  "esc_import",
  "sius_import",
]);

// ── JSONB Type Definitions ────────────────────────────────────────────────────

export type SeriesStructureDef = {
  seriesCount: number;
  shotsPerSeries: number;
  maxPerSeries: number;
};

export type PositionEntry = {
  code: "kneeling" | "prone" | "standing";
  shots: number;
  series: number;
  maxPerSeries: number;
  max: number;
};

export type PositionsStructureDef = {
  positions: PositionEntry[];
};

export type StructureDef = SeriesStructureDef | PositionsStructureDef;

export type ArApFinalStructureDef = {
  format: "ar_ap_10m";
  phase1Series: number;       // 2
  phase1ShotsEach: number;    // 5
  phase2MaxShots: number;     // 14
  startShooters: number;      // 8
};

export type PositionsFinalStructureDef = {
  format: "3x20_mk" | "3x40_mk";
  phase1: {
    kneeling: { shots: number };
    prone: { shots: number };
    standing: { series: number; shotsEach: number };
  };
  phase1EliminateRanks: number[]; // [7, 8]
  phase2StartShooters: number;    // 6
};

export type FinalStructureDef = ArApFinalStructureDef | PositionsFinalStructureDef;

// Qual detail stored per result
export type SeriesQualDetail = {
  series: number[];
  /** Samo dok strelac puca (sius-relay): ispaljeno / ukupno hitaca; qual_rank je tada predviđen plasman. */
  live?: { shots: number; of: number };
};

export type PositionsQualDetail = {
  kneeling: { series: number[][]; total: number };
  prone:    { series: number[][]; total: number };
  standing: { series: number[][]; total: number };
};

/** ESC Solo: K1 (30 hitaca) i K2 (+30, kumulativno). Pogoci, celi brojevi. K2 postoji samo za one koje je SIUS pustio dalje. */
export type EscSoloPart = { series: number[]; total: number | null; rank: number | null; remark: string | null };
export type EscSoloQualDetail = { format: "esc_solo"; part1: EscSoloPart; part2?: EscSoloPart };

export type QualDetail = SeriesQualDetail | PositionsQualDetail | EscSoloQualDetail;

// Final detail stored per result
export type ArApFinalDetail = {
  format: "ar_ap_10m";
  phase1: {
    series: [number[], number[]]; // 2 series of 5 shots
    subtotal: number;
  };
  phase2: {
    shots: number[];
    eliminatedAfterShot: number | null; // null = not eliminated (stayed to end)
  };
  total: number;
};

export type PositionsFinalDetail = {
  format: "3x20_mk" | "3x40_mk";
  phase1: {
    kneeling: { shots: number[]; total: number };
    prone:    { shots: number[]; total: number };
    standing: { series1: number[]; series2: number[]; total: number };
    subtotal: number;
  };
  phase1Eliminations: number[]; // ranks eliminated, e.g. [7, 8]
  phase2: {
    shots: number[];
    eliminatedAfterShot: number | null;
  };
  total: number;
};

/** Granularni tok finala iz PDF biltena, kada format ne može pouzdano da se
 * preslika u jednu od standardnih ISSF struktura iznad. */
export type BulletinFinalDetail = {
  format: "bulletin";
  /** Samo sius-relay: finale je u toku. */
  live?: boolean;
  /** SPW finale beleži broj pogodaka po seriji i kumulativno, ne decimalne hice. */
  scoring?: "decimal" | "hit_count";
  /** Zbirovi po prikazanoj seriji/fazi finala. */
  series?: number[];
  /** Nazivi serija/faza, npr. Klečeći, Ležeći, Stojeći 1, Stojeći 2. */
  seriesLabels?: string[];
  /** Pojedinačni hici, ako su eksplicitno navedeni u PDF-u. */
  shots?: number[];
  /** Hici po seriji (ISSF); u finalu na pogotke 1 = pogodak, 0 = promašaj. */
  shotsByStage?: number[][];
  /** Kumulativni rezultat posle svakog prikazanog hica/faze. */
  cumulative?: number[];
  /** Plasman posle svakog prikazanog hica/faze, izveden pri importu. */
  ranks?: Array<number | null>;
  /** ESC meč za medalju: rezultat i ime protivnika. */
  opponentTotal?: number | null;
  opponentName?: string | null;
};

export type FinalDetail = ArApFinalDetail | PositionsFinalDetail | BulletinFinalDetail;

// Elimination detail stored per result (R3P-style heats — always integer scores)
export type ElimDetail = {
  series: number[];
  inners?: number | null;
};

// ── Countries ─────────────────────────────────────────────────────────────────

export const countries = pgTable(
  "countries",
  {
    id: serial("id").primaryKey(),
    code: varchar("code", { length: 3 }).notNull().unique(),  // ISO 3166-1 alpha-3
    code2: varchar("code2", { length: 2 }),                   // alpha-2 (flag emoji, URLs)
    name: varchar("name", { length: 100 }).notNull(),
    nameSr: varchar("name_sr", { length: 100 }),              // Serbian display name (falls back to name)
    nameEn: varchar("name_en", { length: 100 }),              // English display name (falls back to name)
    nocCode: varchar("noc_code", { length: 10 }),
    flagUrl: text("flag_url"),
  },
  (t) => [
    uniqueIndex("countries_code_idx").on(t.code),
  ]
);

// ── Disciplines ───────────────────────────────────────────────────────────────

export const disciplines = pgTable("disciplines", {
  id: serial("id").primaryKey(),
  code: disciplineCodeEnum("code").notNull().unique(),
  name: varchar("name", { length: 100 }).notNull(),
  shortName: varchar("short_name", { length: 30 }),
  gender: varchar("gender", { length: 1 }), // 'M' | 'F' | null (open/mixed)
  distance: smallint("distance"),            // meters: 10, 25, 50
  apparatus: varchar("apparatus", { length: 20 }), // 'air_rifle' | 'air_pistol' | 'rifle' | 'pistol'
  // Default ISSF standard max score (denormalized for quick access in forma score computation)
  maxQualScore: decimal("max_qual_score", { precision: 7, scale: 1 }).notNull().default("600"),
});

// ── Discipline Variants ───────────────────────────────────────────────────────

export const disciplineVariants = pgTable(
  "discipline_variants",
  {
    id: serial("id").primaryKey(),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    code: varchar("code", { length: 40 }).notNull().unique(),
    name: varchar("name", { length: 100 }).notNull(),
    totalShots: smallint("total_shots").notNull(),
    maxScore: decimal("max_score", { precision: 7, scale: 1 }).notNull(),
    hasDecimals: boolean("has_decimals").notNull().default(true),
    structureType: structureTypeEnum("structure_type").notNull(),
    structureDef: jsonb("structure_def").$type<StructureDef>().notNull(),
    qualDisplayType: varchar("qual_display_type", { length: 30 }).notNull(),  // 'series_6' | 'series_4' | 'positions_3x2' | 'positions_3x4'
    finalDisplayType: varchar("final_display_type", { length: 30 }),          // 'ar_ap_10m' | '3x20_mk' | '3x40_mk' | null
    finalStructureDef: jsonb("final_structure_def").$type<FinalStructureDef>(),
    isDefault: boolean("is_default").notNull().default(false),
  },
  (t) => [
    index("discipline_variants_discipline_id_idx").on(t.disciplineId),
  ]
);

// ── Clubs ─────────────────────────────────────────────────────────────────────

export const clubs = pgTable(
  "clubs",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 200 }).notNull(),
    shortName: varchar("short_name", { length: 50 }),
    city: varchar("city", { length: 100 }),
    countryId: integer("country_id").references(() => countries.id),
    countryCode: varchar("country_code", { length: 3 }), // kept for legacy/quick access
    nocCode: varchar("noc_code", { length: 20 }),
    sssId: varchar("sss_id", { length: 50 }),
    foundedYear: smallint("founded_year"),
    logoUrl: text("logo_url"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("clubs_country_id_idx").on(t.countryId),
  ]
);

// ── Club Memberships ──────────────────────────────────────────────────────────

export const clubMemberships = pgTable(
  "club_memberships",
  {
    id: serial("id").primaryKey(),
    shooterId: integer("shooter_id").notNull().references(() => shooters.id),
    clubId: integer("club_id").notNull().references(() => clubs.id),
    fromDate: varchar("from_date", { length: 10 }), // YYYY-MM-DD
    toDate: varchar("to_date", { length: 10 }),     // null = current member
    transferType: varchar("transfer_type", { length: 20 }).default("registered"),
  },
  (t) => [
    index("club_memberships_shooter_idx").on(t.shooterId),
    index("club_memberships_club_idx").on(t.clubId),
  ]
);

// ── Shooters ──────────────────────────────────────────────────────────────────

export const shooters = pgTable(
  "shooters",
  {
    id: serial("id").primaryKey(),
    firstName: varchar("first_name", { length: 100 }).notNull(),
    lastName: varchar("last_name", { length: 100 }).notNull(),
    // Ranija prezimena (npr. devojačko) — matchShooter ih tretira kao isto lice
    previousLastNames: text("previous_last_names").array(),
    // Varijante imena iz spojenih duplikata (SIUS "Mariam" / ISSF "Mariami") — matchShooter ih tretira kao isto lice
    previousFirstNames: text("previous_first_names").array(),
    birthYear: smallint("birth_year"),
    birthDate: date("birth_date"),
    apparatus: varchar("apparatus", { length: 10 }),
    gender: varchar("gender", { length: 1 }),
    // Denormalized current club (source of truth: club_memberships)
    clubId: integer("club_id").references(() => clubs.id),
    countryId: integer("country_id").references(() => countries.id),
    // licenseNumber removed — was license_number, not used
    nationality: varchar("nationality", { length: 3 }), // ISO alpha-3 (legacy + quick access)
    createdBySelf: boolean("created_by_self").notNull().default(false),
    verified: boolean("verified").notNull().default(false),
    avatarUrl: text("avatar_url"),
    supabaseUserId: text("supabase_user_id").unique(),
    issfId: varchar("issf_id", { length: 50 }).unique(),
    siusAthleteId: varchar("sius_athlete_id", { length: 50 }).unique(),
    // Last ISSF refresh attempt (profile fill or name auto-link); NULL = never
    issfSyncedAt: timestamp("issf_synced_at"),
    // Admin pregledao nepovezanog strelca i odlučio da ostane bez ISSF profila; NULL = nije pregledan
    issfReviewedAt: timestamp("issf_reviewed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("shooters_last_name_idx").on(t.lastName),
    index("shooters_verified_apparatus_name_idx")
      .on(t.apparatus, t.lastName, t.firstName)
      .where(sql`${t.verified} = true`),
    index("shooters_club_id_idx").on(t.clubId),
    index("shooters_country_id_idx").on(t.countryId),
    index("shooters_nationality_idx").on(t.nationality),
    // Pretraga (ILIKE '%term%' / 'term%') — pg_trgm GIN; vidi previousLastNameLike za treću granu OR-a.
    index("shooters_first_name_trgm_idx").using("gin", t.firstName.op("gin_trgm_ops")),
    index("shooters_last_name_trgm_idx").using("gin", t.lastName.op("gin_trgm_ops")),
    index("shooters_previous_last_names_idx").on(t.previousLastNames).where(sql`${t.previousLastNames} IS NOT NULL`),
    // Predfiltriranje kandidata za name-match (takmičenje: mixed team bez shooter id-a).
    index("shooters_last_name_fold_idx").on(foldNameSql(t.lastName)),
    // Javna pretraga bez dijakritika (shooterNameLike): LIKE nad fold ključem.
    index("shooters_first_name_fold_trgm_idx").using("gin", sql`(${foldNameSql(t.firstName)}) gin_trgm_ops`),
    index("shooters_last_name_fold_trgm_idx").using("gin", sql`(${foldNameSql(t.lastName)}) gin_trgm_ops`),
  ]
);

// ── National Teams ────────────────────────────────────────────────────────────

export const nationalTeams = pgTable(
  "national_teams",
  {
    id: serial("id").primaryKey(),
    countryId: integer("country_id").notNull().references(() => countries.id),
    disciplineId: integer("discipline_id").references(() => disciplines.id), // null = all disciplines
    name: varchar("name", { length: 100 }).notNull(),
    shortName: varchar("short_name", { length: 30 }),
  },
  (t) => [
    index("national_teams_country_idx").on(t.countryId),
    uniqueIndex("national_teams_country_discipline_unique").on(t.countryId, t.disciplineId),
  ]
);

export const nationalTeamMemberships = pgTable(
  "national_team_memberships",
  {
    id: serial("id").primaryKey(),
    shooterId: integer("shooter_id").notNull().references(() => shooters.id),
    nationalTeamId: integer("national_team_id").notNull().references(() => nationalTeams.id),
    fromDate: varchar("from_date", { length: 10 }),
    toDate: varchar("to_date", { length: 10 }), // null = active member
    role: varchar("role", { length: 20 }).default("member"), // 'member' | 'captain'
  },
  (t) => [
    index("ntm_shooter_idx").on(t.shooterId),
    index("ntm_team_idx").on(t.nationalTeamId),
  ]
);

// ── Leagues ───────────────────────────────────────────────────────────────────

export const leagues = pgTable(
  "leagues",
  {
    id: serial("id").primaryKey(),
    countryId: integer("country_id").references(() => countries.id),
    disciplineId: integer("discipline_id").references(() => disciplines.id),
    defaultVariantId: integer("default_variant_id").references(() => disciplineVariants.id),
    name: varchar("name", { length: 200 }).notNull(),
    shortName: varchar("short_name", { length: 50 }),
    foundedYear: smallint("founded_year"),
    scoringType: scoringTypeEnum("scoring_type").notNull().default("individual"),
    teamSize: smallint("team_size"),
    pointsForWin: smallint("points_for_win").notNull().default(2),
    pointsForDraw: smallint("points_for_draw").notNull().default(1),
    pointsForLoss: smallint("points_for_loss").notNull().default(0),
  },
  (t) => [
    index("leagues_country_idx").on(t.countryId),
  ]
);

export const leagueSeasons = pgTable(
  "league_seasons",
  {
    id: serial("id").primaryKey(),
    leagueId: integer("league_id").notNull().references(() => leagues.id),
    year: smallint("year").notNull(),
    status: varchar("status", { length: 20 }).notNull().default("active"), // 'active' | 'finished'
    totalRounds: smallint("total_rounds"),
  },
  (t) => [
    uniqueIndex("league_seasons_league_year_unique").on(t.leagueId, t.year),
  ]
);

// ── Competitions ──────────────────────────────────────────────────────────────

export type CompetitionHonor = { titleSr: string; titleEn: string; name: string; shooterId: number | null; noc: string | null; event?: string | null; gender?: "M" | "F" | null };

export const competitions = pgTable(
  "competitions",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 300 }).notNull(),
    nameSr: varchar("name_sr", { length: 300 }),         // Serbian translation (if original is English)
    nameEn: varchar("name_en", { length: 300 }),         // English translation (if original is Serbian)
    date: varchar("date", { length: 10 }).notNull(),     // YYYY-MM-DD start date
    dateEnd: varchar("date_end", { length: 10 }),        // YYYY-MM-DD, null = single day
    location: varchar("location", { length: 200 }),
    locationSr: varchar("location_sr", { length: 200 }),
    locationEn: varchar("location_en", { length: 200 }),
    countryId: integer("country_id").references(() => countries.id), // null = ISSF/international
    level: competitionLevelEnum("level").notNull(),
    eventType: eventTypeEnum("event_type").notNull().default("other"),
    ageCategory: ageCategoryEnum("age_category").notNull().default("open"),
    // Prioritet u "In focus" sekciji: manji broj = važnije (0 = olimpijske igre).
    // NULL = automatski (vidi apps/web/src/lib/competition-priority.ts), broj = ručni override.
    focusPriority: smallint("focus_priority"),
    logoUrl: text("logo_url"),
    awardScheme: varchar("award_scheme", { length: 50 }),
    awardsDate: varchar("awards_date", { length: 10 }),
    // Priznanja proglašena na takmičenju (npr. ISSF strelci godine na finalu SK). Uvek na stranici takmičenja;
    // u In focus kartici na početnoj do uključno honors_homepage_until (YYYY-MM-DD).
    honors: jsonb("honors").$type<CompetitionHonor[]>().notNull().default([]),
    honorsHomepageUntil: varchar("honors_homepage_until", { length: 10 }),
    // Naslov ploče priznanja (npr. "Athlete of the Year 2026"); NULL = "Priznanja {godina}".
    honorsTitle: varchar("honors_title", { length: 120 }),
    honorsTitleEn: varchar("honors_title_en", { length: 120 }),
    // Na kojim scope-ovima početne ('srb' | 'issf') se priznanja prikazuju u In focus kartici.
    // Logo na ploči priznanja: true = na beloj pločici, false = bez pločice (providna pozadina, zlatni sjaj).
    honorsLogoFramed: boolean("honors_logo_framed").notNull().default(true),
    honorsHomepageScopes: varchar("honors_homepage_scopes", { length: 10 }).array().notNull().default(["srb", "issf"]),
    organizer: varchar("organizer", { length: 50 }), // 'ISSF' | 'ESC' | 'SSS' | 'DSB' ...
    // League linkage
    leagueSeasonId: integer("league_season_id").references(() => leagueSeasons.id),
    roundNumber: smallint("round_number"),
    // Forma score weight: auto-set on insert, admin can override
    formaWeight: decimal("forma_weight", { precision: 3, scale: 2 }).notNull().default("0.35"),
    sourcePdfUrl: text("source_pdf_url"),
    issfId: varchar("issf_id", { length: 50 }).unique(),
    siusId: varchar("scius_id", { length: 50 }).unique(),
    externalId: varchar("external_id", { length: 300 }),
    tags: varchar("tags", { length: 20 }).array().notNull().default([]),
    // Grupe disciplina za filter na /takmicenja: 'air' (10m vazdušno) i/ili 'smallbore' (MK: 25m / 50m).
    // Izvor istine su rezultati (disciplines.distance); za buduća takmičenja se izvodi iz naziva ili postavlja ručno.
    disciplineGroups: varchar("discipline_groups", { length: 12 }).array().notNull().default([]),
    // Admin oznake "nema finala" (medalje posle kvalifikacija): "ARM|senior", zaseban meč "ARM@12|senior".
    noFinalGroups: varchar("no_final_groups", { length: 40 }).array().notNull().default([]),
    timezone: varchar("timezone", { length: 100 }).notNull().default("UTC"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("competitions_date_idx").on(t.date),
    index("competitions_level_idx").on(t.level),
    index("competitions_country_id_idx").on(t.countryId),
    index("competitions_league_season_idx").on(t.leagueSeasonId),
    uniqueIndex("competitions_external_id_uidx").on(t.externalId).where(sql`${t.externalId} IS NOT NULL`),
  ]
);

// ── Competition Events ────────────────────────────────────────────────────────
// Zaseban meč u okviru istog takmičenja (npr. drugi dan Kupa = "Memorijal Zoran Zoki Stojilković").
// Rezultat bez eventa pripada glavnom takmičenju.

export const competitionEvents = pgTable(
  "competition_events",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 300 }).notNull(),
    date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD — forma koristi ovaj datum umesto datuma takmičenja
  },
  (t) => [uniqueIndex("competition_events_comp_name_unique").on(t.competitionId, t.name)]
);

// ── League Standings ──────────────────────────────────────────────────────────

export const leagueStandings = pgTable(
  "league_standings",
  {
    id: serial("id").primaryKey(),
    leagueSeasonId: integer("league_season_id").notNull().references(() => leagueSeasons.id),
    clubId: integer("club_id").notNull().references(() => clubs.id),
    rank: integer("rank"),
    points: integer("points").notNull().default(0),
    matchesPlayed: integer("matches_played").notNull().default(0),
    wins: integer("wins").notNull().default(0),
    draws: integer("draws").notNull().default(0),
    losses: integer("losses").notNull().default(0),
    totalScore: decimal("total_score", { precision: 10, scale: 1 }),
    avgScore: decimal("avg_score", { precision: 6, scale: 1 }),
  },
  (t) => [
    uniqueIndex("league_standings_season_club_unique").on(t.leagueSeasonId, t.clubId),
    index("league_standings_season_idx").on(t.leagueSeasonId),
  ]
);

// ── Results ───────────────────────────────────────────────────────────────────

export const results = pgTable(
  "results",
  {
    id: serial("id").primaryKey(),
    shooterId: integer("shooter_id").notNull().references(() => shooters.id),
    competitionId: integer("competition_id").notNull().references(() => competitions.id),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    disciplineVariantId: integer("discipline_variant_id").references(() => disciplineVariants.id),
    competitionEventId: integer("competition_event_id").references(() => competitionEvents.id),

    // Exactly one should be set: club (club context) OR country (national team context)
    clubId: integer("club_id").references(() => clubs.id),
    countryId: integer("country_id").references(() => countries.id),

    // Uzrasna kategorija pod kojom je rezultat postignut (iz biltena)
    category: ageCategoryEnum("category").notNull().default("senior"),

    // Elimination (R3P-style: runs before qual to reduce field; integer scores)
    // elim_round = which heat/group (1, 2, …); null = no elimination for this result
    elimRound: integer("elim_round"),
    elimTotal: integer("elim_total"),
    elimRank: integer("elim_rank"),
    elimDetail: jsonb("elim_detail").$type<ElimDetail>(),
    // ISSF/SIUS remark for the elimination performance: RPO, DSQ, DNS, DNF, SO —
    // independent of qualRemark, since elim and qual are separate performances
    // and a shooter can be penalized in one without the other.
    elimRemark: varchar("elim_remark", { length: 10 }),

    // Qualification
    qualTotal: decimal("qual_total", { precision: 6, scale: 1 }),
    qualInners: integer("qual_inners"),
    qualRank: integer("qual_rank"),
    qualDetail: jsonb("qual_detail").$type<QualDetail>(),
    // ISSF/SIUS remark for the qualification performance — see elimRemark above.
    qualRemark: varchar("qual_remark", { length: 10 }),

    // Final
    qualified: boolean("qualified"),
    finalTotal: decimal("final_total", { precision: 7, scale: 1 }),
    finalRank: integer("final_rank"),
    finalDetail: jsonb("final_detail").$type<FinalDetail>(),
    // ISSF/SIUS remark for the final performance — see elimRemark above.
    finalRemark: varchar("final_remark", { length: 10 }),
    // Kazna (PenaltyRemark), shoot-off (ShootOffRemark) i rekord (RecordRemark) po fazi.
    remarkDetails: jsonb("remark_details").$type<RemarkDetails>(),

    // Snapshot of competition forma_weight at time of recording (for audit/history)
    formaWeightSnapshot: decimal("forma_weight_snapshot", { precision: 3, scale: 2 }),

    source: resultSourceEnum("source").notNull().default("manual"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("results_shooter_id_idx").on(t.shooterId),
    index("results_competition_id_idx").on(t.competitionId),
    index("results_discipline_id_idx").on(t.disciplineId),
    // Jedan red po strelac + takmičenje + event + disciplina + kategorija: seniorska i
    // juniorska lista istog meča su dva reda; drugi dan (event) je zaseban meč.
    // NULLS NOT DISTINCT: rezultati bez eventa i dalje imaju jedan red po kategoriji.
    unique("results_shooter_comp_event_disc_cat_unique").on(
      t.shooterId,
      t.competitionId,
      t.competitionEventId,
      t.disciplineId,
      t.category
    ).nullsNotDistinct(),
  ]
);

// ── Result Shots ─────────────────────────────────────────────────────────────
// Pojedinačni pogoci sa SIUS javnog API-ja, jedan red po rezultatu i fazi. Odvojeno od `results`
// da rang/forma upiti ne vuku koordinate. Prazan niz = SIUS nije vratio pogotke (ne pokušavaj ponovo bez force).
export type ShotStage = "qual" | "final" | "elim";
/** n redni broj, g grupa/serija (od 0), s decimalni skor, w ceo prsten, i inner ten, x/y mm od centra (+y gore), t UTC. */
/** Gde povući pogotke jednog strelca u jednoj SIUS pod-fazi (isto kao ShotRef u adapters/sius/shots). */
export type ShotRef = { eventId: string; subEventId: string; runningId: string; shooterGroup: string; state: string };
export type Shot = { n: number; g: number; s: number; w: number | null; i: boolean; x: number | null; y: number | null; t: string | null };

export const resultShots = pgTable(
  "result_shots",
  {
    resultId: integer("result_id").notNull().references(() => results.id, { onDelete: "cascade" }),
    stage: varchar("stage", { length: 10 }).$type<ShotStage>().notNull(),
    shots: jsonb("shots").$type<Shot[]>().notNull(),
    fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
    // Live na zahtev: gde povući pogotke i otisak strelca sa rang liste (live_key) naspram otiska pri
    // poslednjem povlačenju (shots_key). Isti otisak = nema novih pogodaka, SIUS se ne pita.
    refs: jsonb("refs").$type<ShotRef[]>().notNull().default([]),
    liveKey: varchar("live_key", { length: 120 }),
    shotsKey: varchar("shots_key", { length: 120 }),
    // Faza završena i svi pogoci povučeni — više se ne osvežava (osim force).
    complete: boolean("complete").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.resultId, t.stage] })]
);

// ── Competition Awards ───────────────────────────────────────────────────────
// Admin-odobreni osvajači sponzorskih nagrada. Predlog se uvek računa iz qual_total.
export const competitionAwards = pgTable(
  "competition_awards",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    awardType: varchar("award_type", { length: 24 }).notNull(),
    resultId: integer("result_id").notNull().references(() => results.id, { onDelete: "cascade" }),
    approvedAt: timestamp("approved_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("competition_awards_comp_type_unique").on(t.competitionId, t.awardType),
    index("competition_awards_result_idx").on(t.resultId),
    check(
      "competition_awards_type_check",
      sql`${t.awardType} IN ('rifle_main', 'rifle_second', 'pistol_main', 'pistol_second')`
    ),
  ]
);

// ── Olympic Quota Allocations ─────────────────────────────────────────────────
// Koliko kvota određeno takmičenje deli u određenoj disciplini (npr. SP Doha 2026: 3 po disciplini).
// Izvor: zvanični ISSF dokument o kvalifikacionom sistemu. Admin ne može označiti više kvota od `places`.

export const olympicQuotaAllocations = pgTable(
  "olympic_quota_allocations",
  {
    id: serial("id").primaryKey(),
    // NULL za izvore koji nisu takmičenje (rang-lista, domaćin, univerzalnost).
    competitionId: integer("competition_id").references(() => competitions.id, { onDelete: "cascade" }),
    // 'competition' | 'ranking' | 'host' | 'universality'
    kind: varchar("kind", { length: 14 }).notNull().default("competition"),
    // Datum izvora kad nije takmičenje (npr. zaključenje olimpijske rang-liste 2028-05-01).
    date: varchar("date", { length: 10 }),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    games: varchar("games", { length: 10 }).notNull().default("LA2028"),
    places: smallint("places").notNull(),
    // Po kom plasmanu se kvote dele: 'final' (plasman u finalu) ili 'qualification' (plasman u kvalifikacijama,
    // kad kvotu uzimaju sledeći u kvalifikacijama jer svi iznad već imaju kvote).
    basis: varchar("basis", { length: 14 }).notNull().default("final"),
  },
  (t) => [
    uniqueIndex("olympic_quota_allocations_unique").on(t.competitionId, t.disciplineId, t.games),
    // Izvori bez takmičenja: jedan red po vrsti i disciplini.
    uniqueIndex("olympic_quota_allocations_kind_unique").on(t.kind, t.disciplineId, t.games).where(sql`${t.competitionId} IS NULL`),
  ]
);

// ── Olympic Quotas ────────────────────────────────────────────────────────────
// Rezultat (finale) kojim je osvojena olimpijska kvota. Kvota formalno pripada NOC-u, ne strelcu —
// red samo beleži nastup koji ju je doneo. Admin unosi ručno; zvanična lista je ISSF-ova.
// `games` omogućava kasnije cikluse (npr. 'BRI2032') bez nove tabele.

export const olympicQuotas = pgTable(
  "olympic_quotas",
  {
    id: serial("id").primaryKey(),
    // Kvota osvojena nastupom: rezultat. Kvota bez nastupa (rang-lista, domaćin, univerzalnost): izvor + strelac, ručno.
    resultId: integer("result_id").references(() => results.id, { onDelete: "cascade" }),
    allocationId: integer("allocation_id").references(() => olympicQuotaAllocations.id, { onDelete: "cascade" }),
    shooterId: integer("shooter_id").references(() => shooters.id),
    games: varchar("games", { length: 10 }).notNull().default("LA2028"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("olympic_quotas_result_games_unique").on(t.resultId, t.games),
    uniqueIndex("olympic_quotas_allocation_shooter_unique").on(t.allocationId, t.shooterId),
    check("olympic_quotas_source_check", sql`${t.resultId} IS NOT NULL OR (${t.allocationId} IS NOT NULL AND ${t.shooterId} IS NOT NULL)`),
  ]
);

// ── Mixed Team Results ────────────────────────────────────────────────────────

export const mixedTeamResults = pgTable(
  "mixed_team_results",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    // senior and junior mixed team are separate events of the same discipline
    category: ageCategoryEnum("category").notNull().default("senior"),
    // "HUN", ili "HUN/GBR" za par iz dve države
    nocCode: varchar("noc_code", { length: 7 }).notNull(),
    // A nation can enter 2 teams (e.g. "China 1", "China 2") — distinguishes them.
    teamNumber: smallint("team_number").notNull().default(1),
    // Zaseban meč istog takmičenja (drugi dan, memorijal); null = glavni meč. Isto kao results.competitionEventId.
    competitionEventId: integer("competition_event_id").references(() => competitionEvents.id),
    // Optional links to shooters in our DB
    shooter1Id: integer("shooter1_id").references(() => shooters.id, { onDelete: "set null" }),
    shooter2Id: integer("shooter2_id").references(() => shooters.id, { onDelete: "set null" }),
    // ISSF athlete IDs (for athletes not yet in our DB)
    shooter1IssfId: varchar("shooter1_issf_id", { length: 50 }),
    shooter2IssfId: varchar("shooter2_issf_id", { length: 50 }),
    // Naziv kluba/tima kako piše u domaćem biltenu; null = tim države
    clubName: varchar("club_name", { length: 200 }),
    shooter1Name: varchar("shooter1_name", { length: 200 }),
    shooter2Name: varchar("shooter2_name", { length: 200 }),
    // Individual shooter series within the mixed team event (separate from individual discipline results)
    // live: samo sius-relay, dok strelac još puca
    shooter1Detail: jsonb("shooter1_detail").$type<{ series: number[]; inners?: number | null; total: number; live?: { shots: number; of: number } }>(),
    shooter2Detail: jsonb("shooter2_detail").$type<{ series: number[]; inners?: number | null; total: number; live?: { shots: number; of: number } }>(),
    // Per-shooter final series (elimination shoot-off totals) — separate from qual shooter*Detail above
    shooter1FinalDetail: jsonb("shooter1_final_detail").$type<{ series: number[]; live?: boolean }>(),
    shooter2FinalDetail: jsonb("shooter2_final_detail").$type<{ series: number[]; live?: boolean }>(),
    // Qualification
    qualRank: integer("qual_rank"),
    qualTotal: decimal("qual_total", { precision: 7, scale: 1 }),
    qualInners: integer("qual_inners"), // APMT only (ARMT has no inners)
    qualified: boolean("qualified"),
    qualRemark: varchar("qual_remark", { length: 10 }),
    // Final
    finalRank: integer("final_rank"),
    finalTotal: decimal("final_total", { precision: 7, scale: 1 }),
    finalRemark: varchar("final_remark", { length: 200 }), // PenaltyRemark can be a long sentence
    remarkDetails: jsonb("remark_details").$type<RemarkDetails>(), // samo qual/final
    source: resultSourceEnum("source").notNull().default("manual"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("mixed_team_results_comp_idx").on(t.competitionId),
    // NULLS NOT DISTINCT: timovi bez zasebnog meča i dalje imaju jedan red po (takmičenje, disciplina, kategorija, NOC, broj tima).
    unique("mixed_team_results_comp_event_disc_cat_noc_unique")
      .on(t.competitionId, t.competitionEventId, t.disciplineId, t.category, t.nocCode, t.teamNumber)
      .nullsNotDistinct(),
  ]
);

// Pogoci člana miks tima (samo sius-relay); kao result_shots, koji je vezan za pojedinačan rezultat.
export const mixedTeamShots = pgTable(
  "mixed_team_shots",
  {
    teamId: integer("team_id").notNull().references(() => mixedTeamResults.id, { onDelete: "cascade" }),
    member: smallint("member").notNull(), // 1 ili 2, kao shooter1 / shooter2
    stage: varchar("stage", { length: 10 }).$type<ShotStage>().notNull(),
    shots: jsonb("shots").$type<Shot[]>().notNull(),
    fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
    liveKey: varchar("live_key", { length: 120 }),
    complete: boolean("complete").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.member, t.stage] })]
).enableRLS();

// ── Team Results ──────────────────────────────────────────────────────────────
// Klupski ekipni plasman iz biltena (npr. 3 strelca po ekipi). Ništa se ne računa: mesto, zbir i sastav su iz biltena.

export const teamResults = pgTable(
  "team_results",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    competitionEventId: integer("competition_event_id").references(() => competitionEvents.id),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    category: ageCategoryEnum("category").notNull().default("senior"),
    teamName: varchar("team_name", { length: 200 }).notNull(),
    rank: integer("rank"),
    total: decimal("total", { precision: 7, scale: 1 }),
    inners: integer("inners"),
    remark: varchar("remark", { length: 10 }),
    source: resultSourceEnum("source").notNull().default("pdf_import"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("team_results_comp_idx").on(t.competitionId),
    unique("team_results_comp_event_disc_cat_name_unique")
      .on(t.competitionId, t.competitionEventId, t.disciplineId, t.category, t.teamName).nullsNotDistinct(),
  ]
);

/** Članovi čiji rezultat ulazi u zbir ekipe. */
export const teamResultMembers = pgTable(
  "team_result_members",
  {
    id: serial("id").primaryKey(),
    teamResultId: integer("team_result_id").notNull().references(() => teamResults.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    shooterId: integer("shooter_id").references(() => shooters.id, { onDelete: "set null" }),
    name: varchar("name", { length: 200 }).notNull(),
    series: jsonb("series").$type<number[]>().notNull(),
    total: decimal("total", { precision: 6, scale: 1 }).notNull(),
    inners: integer("inners"),
  },
  (t) => [
    index("team_result_members_team_idx").on(t.teamResultId),
    index("team_result_members_shooter_idx").on(t.shooterId),
  ]
);

// ── PDF Import Jobs ──────────────────────────────────────────────────────────

export const pdfImportJobs = pgTable(
  "pdf_import_jobs",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    // Legacy fallback for imports created before PDFs moved to Storage.
    pdfData: bytea("pdf_data"),
    pdfStoragePath: varchar("pdf_storage_path", { length: 500 }),
    pdfDeletedAt: timestamp("pdf_deleted_at"),
    sourceUrl: varchar("source_url", { length: 1000 }),
    sourceLabel: varchar("source_label", { length: 500 }),
    tags: varchar("tags", { length: 20 }).array().notNull().default([]),
    result: jsonb("result").$type<unknown>(),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("pdf_import_jobs_status_idx").on(t.status),
    index("pdf_import_jobs_competition_idx").on(t.competitionId),
  ]
);

export const issfImportJobs = pgTable(
  "issf_import_jobs",
  {
    id: serial("id").primaryKey(),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    current: integer("current").notNull().default(0),
    total: integer("total").notNull(),
    currentNoc: varchar("current_noc", { length: 3 }),
    inserted: integer("inserted").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("issf_import_jobs_status_idx").on(t.status)]
);

export const issfDirectImportJobs = pgTable(
  "issf_direct_import_jobs",
  {
    id: serial("id").primaryKey(),
    input: jsonb("input").$type<{ competitionId: number; disciplineCodes?: string[] }>().notNull(),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    result: jsonb("result").$type<{ rows: ReviewRow[]; mixedEntries: unknown[]; eventCount: number; mixedErrors: string[] } | null>(),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("issf_direct_import_jobs_status_idx").on(t.status)]
);


export const issfRefreshJobs = pgTable(
  "issf_refresh_jobs",
  {
    id: serial("id").primaryKey(),
    status: varchar("status", { length: 20 }).notNull().default("queued"),
    total: integer("total").notNull(),
    processed: integer("processed").notNull().default(0),
    updated: integer("updated").notNull().default(0),
    linked: integer("linked").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("issf_refresh_jobs_status_idx").on(t.status)]
);

// ── Competition Schedule ──────────────────────────────────────────────────────

export const competitionSchedule = pgTable(
  "competition_schedule",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    stage: varchar("stage", { length: 30 }).notNull(), // 'qual'|'qual_rapid'|'qual_precision'|'elimination'|'final'
    category: ageCategoryEnum("category").notNull().default("senior"),
    startTime: timestamp("start_time").notNull(),
    endTime: timestamp("end_time"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("competition_schedule_comp_idx").on(t.competitionId),
    index("competition_schedule_start_idx").on(t.startTime),
  ]
);

// Stavke satnice koje nisu takmičenje: treninzi (pre-event, nezvanični), ceremonije, tehnički sastanci, kontrola opreme...
// Zasebna tabela da ostatak aplikacije (live prozori, finala, ticker) vidi samo prave termine takmičenja.
export const competitionScheduleExtras = pgTable(
  "competition_schedule_extras",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    // 'training' | 'ceremony' | 'other'
    kind: varchar("kind", { length: 12 }).notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    // Disciplina na koju se stavka odnosi (npr. trening za 10m vazdušnu pušku), kad je poznata.
    disciplineId: integer("discipline_id").references(() => disciplines.id),
    startTime: timestamp("start_time").notNull(),
    endTime: timestamp("end_time"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("competition_schedule_extras_comp_idx").on(t.competitionId),
    // Ponovni uvoz ne sme da duplira: isti naslov u isto vreme je ista stavka.
    uniqueIndex("competition_schedule_extras_unique").on(t.competitionId, t.title, t.startTime),
  ]
);

// Izmene satnice koje je schedule-sync cron našao (ISSF pomerio/dodao/uklonio termin). Admin ih potvrđuje.
export const competitionScheduleChanges = pgTable(
  "competition_schedule_changes",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    // 'changed' | 'added' | 'removed' | 'tz_missing'
    kind: varchar("kind", { length: 12 }).notNull(),
    disciplineId: integer("discipline_id").references(() => disciplines.id),
    stage: varchar("stage", { length: 30 }),
    category: ageCategoryEnum("category"),
    beforeStart: timestamp("before_start"),
    beforeEnd: timestamp("before_end"),
    afterStart: timestamp("after_start"),
    afterEnd: timestamp("after_end"),
    detectedAt: timestamp("detected_at").notNull().defaultNow(),
    acknowledgedAt: timestamp("acknowledged_at"),
  },
  (t) => [index("competition_schedule_changes_open_idx").on(t.acknowledgedAt)]
);

// Poslednji ODF snapshot po jedinici takmičenja koji šalje sius-relay agent sa laptopa SIUS operatera
// (domaća takmičenja bez results.sius.com). live-fetch cron ga čita umesto SIUS sajta.
export const relaySnapshots = pgTable(
  "relay_snapshots",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    unitCode: varchar("unit_code", { length: 64 }).notNull(), // ODF DocumentCode (RSC)
    version: integer("version").notNull(),
    status: varchar("status", { length: 20 }).notNull(), // ODF ResultStatus: START_LIST | LIVE | … | OFFICIAL
    payload: jsonb("payload").notNull(), // LiveUnit iz apps/sius-relay/src/odf.ts
    receivedAt: timestamp("received_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("relay_snapshots_unit_unique").on(t.competitionId, t.unitCode)]
);

// ── Hici uživo (Supabase Realtime). Pravila i budžet: apps/web/src/lib/live-viewers.ts ──
// Takmičenje koje relay trenutno šalje: kad se poslednji put javio i startni broj → strelac ("ARW|1062").
export const relayLive = pgTable("relay_live", {
  competitionId: integer("competition_id").primaryKey().references(() => competitions.id, { onDelete: "cascade" }),
  bibs: jsonb("bibs").$type<Record<string, number>>().notNull().default({}),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
});

// Gledaoci sa Realtime mestom; ko se ne javi, gubi mesto.
export const liveViewers = pgTable("live_viewers", {
  id: uuid("id").primaryKey(),
  competitionId: integer("competition_id").notNull(),
  discipline: varchar("discipline", { length: 16 }).notNull(),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
});

// Poslato Realtime poruka po mesecu ("2026-12"), da besplatni tier ne bude probijen.
export const liveUsage = pgTable("live_usage", {
  month: varchar("month", { length: 7 }).primaryKey(),
  messages: integer("messages").notNull().default(0),
});

// Ručne ispravke rezultata (admin): šta izvor šalje (strelac + grupa) → šta stvarno važi. Upis uživo ih poštuje
// (apps/web/src/lib/result-corrections.ts), pa izvor ne vraća ispravljeno na staro.
export type ResultFix = Partial<Pick<typeof results.$inferSelect, "qualTotal" | "qualInners" | "qualRemark" | "finalTotal" | "finalRank" | "finalRemark">> & {
  /** Serije kvalifikacije (results.qual_detail.series). */
  qualSeries?: number[];
  /** Ispravljeni pogoci kvalifikacije: redni broj hica → vrednost (result_shots). */
  qualShots?: Record<string, number>;
};
export const resultCorrections = pgTable(
  "result_corrections",
  {
    id: serial("id").primaryKey(),
    // izvor
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    competitionEventId: integer("competition_event_id").references(() => competitionEvents.id, { onDelete: "cascade" }),
    disciplineId: integer("discipline_id").notNull().references(() => disciplines.id),
    shooterId: integer("shooter_id").notNull().references(() => shooters.id, { onDelete: "cascade" }),
    category: ageCategoryEnum("category").notNull(),
    // ispravka
    toShooterId: integer("to_shooter_id").notNull().references(() => shooters.id, { onDelete: "cascade" }),
    toCategory: ageCategoryEnum("to_category").notNull(),
    values: jsonb("values").$type<ResultFix>().notNull().default({}),
    before: jsonb("before").$type<ResultFix>().notNull().default({}), // vrednosti pre ispravke, za otključavanje
    deleted: boolean("deleted").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("result_corrections_source_unique").on(t.competitionId, t.competitionEventId, t.disciplineId, t.shooterId, t.category).nullsNotDistinct(),
    index("result_corrections_shooter_id_idx").on(t.shooterId),
    index("result_corrections_to_shooter_id_idx").on(t.toShooterId),
  ]
);

// Poruke za operatera (GUI agenta) i admina: novi strelac, mogući duplikat… Ključ sprečava ponavljanje svakog minuta.
export const relayIssues = pgTable(
  "relay_issues",
  {
    id: serial("id").primaryKey(),
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 300 }).notNull(),
    message: text("message").notNull(),
    shooterId: integer("shooter_id").references(() => shooters.id, { onDelete: "set null" }),
    // Mogući isti strelac (fuzzy ime) → u adminu "spoji sa predlogom" jednim klikom.
    suggestedShooterId: integer("suggested_shooter_id").references(() => shooters.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at"), // admin rešio (spojio / dopunio / potvrdio da je nov)
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("relay_issues_key_unique").on(t.competitionId, t.key)]
);

// ── Homepage In focus overrides ───────────────────────────────────────────────
// Ručni izbor za "In focus" na početnoj (po scope-u). `position` != null = zakačeno (pin) na tom mestu,
// pinovi uvek idu ispred automatskog izbora; `hidden` = nikad ne prikazuj; `collapsed` = sažeta kartica.

export const homepageFocusOverrides = pgTable(
  "homepage_focus_overrides",
  {
    id: serial("id").primaryKey(),
    scope: varchar("scope", { length: 10 }).notNull(), // 'srb' | 'issf'
    competitionId: integer("competition_id").notNull().references(() => competitions.id, { onDelete: "cascade" }),
    position: smallint("position"),
    hidden: boolean("hidden").notNull().default(false),
    collapsed: boolean("collapsed").notNull().default(false),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("homepage_focus_overrides_scope_comp_idx").on(t.scope, t.competitionId),
  ]
);

// ── Ticker Live Overrides ─────────────────────────────────────────────────────

export const tickerLiveOverrides = pgTable(
  "ticker_live_overrides",
  {
    id: serial("id").primaryKey(),
    // type: 'live' = forced live, 'uskoro' = forced uskoro, 'article' = news article, 'custom' = free text
    type: varchar("type", { length: 20 }).notNull().default("live"),
    competitionId: integer("competition_id").references(() => competitions.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    customSlides: jsonb("custom_slides").$type<Array<{ label?: string; text: string }>>(),
    priority: integer("priority").notNull().default(0),
    label: varchar("label", { length: 200 }),
    href: varchar("href", { length: 500 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("ticker_overrides_comp_idx").on(t.competitionId),
  ]
);

// ── Ticker Custom Upcoming ────────────────────────────────────────────────────

export const tickerCustomUpcoming = pgTable(
  "ticker_custom_upcoming",
  {
    id: serial("id").primaryKey(),
    text: varchar("text", { length: 300 }).notNull(),
    date: varchar("date", { length: 10 }),
    href: varchar("href", { length: 500 }),
    displayUntil: varchar("display_until", { length: 10 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  }
);

// ── Forma Cache ───────────────────────────────────────────────────────────────
// Pre-computed per (shooter, discipline_code). Refreshed on every result commit.

export const shooterFormaCache = pgTable(
  "shooter_forma_cache",
  {
    id: serial("id").primaryKey(),
    shooterId: integer("shooter_id").notNull().references(() => shooters.id, { onDelete: "cascade" }),
    disciplineCode: varchar("discipline_code", { length: 10 }).notNull(),
    forma: decimal("forma", { precision: 6, scale: 1 }),
    level: decimal("level", { precision: 6, scale: 1 }),
    reliability: decimal("reliability", { precision: 6, scale: 1 }),
    trend: varchar("trend", { length: 10 }),
    momentum: decimal("momentum", { precision: 10, scale: 6 }),
    peak: decimal("peak", { precision: 6, scale: 1 }),
    peakProximity: decimal("peak_proximity", { precision: 7, scale: 6 }),
    consistency: decimal("consistency", { precision: 7, scale: 6 }),
    sampleSize: integer("sample_size").notNull().default(0),
    lowConfidence: boolean("low_confidence").notNull().default(true),
    // Career stats (deterministic, period-independent)
    peakCareer: decimal("peak_career", { precision: 6, scale: 1 }),
    best3Career: decimal("best3_career", { precision: 6, scale: 1 }),
    recent3Career: decimal("recent3_career", { precision: 6, scale: 1 }),
    seasonAvg: decimal("season_avg", { precision: 6, scale: 1 }),
    prevSeasonAvg: decimal("prev_season_avg", { precision: 6, scale: 1 }),
    improvement: decimal("improvement", { precision: 5, scale: 1 }),
    seasonCount: integer("season_count").notNull().default(0),
    careerCount: integer("career_count").notNull().default(0),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("shooter_forma_cache_shooter_disc_unique").on(t.shooterId, t.disciplineCode),
    index("shooter_forma_cache_discipline_idx").on(t.disciplineCode),
    index("shooter_forma_cache_forma_idx").on(t.disciplineCode, t.forma),
  ]
);

// ── Relations ─────────────────────────────────────────────────────────────────

export const countryRelations = relations(countries, ({ many }) => ({
  clubs: many(clubs),
  competitions: many(competitions),
  nationalTeams: many(nationalTeams),
  shooters: many(shooters),
}));

export const disciplineRelations = relations(disciplines, ({ many }) => ({
  variants: many(disciplineVariants),
  results: many(results),
  nationalTeams: many(nationalTeams),
  leagues: many(leagues),
  scheduleSlots: many(competitionSchedule),
}));

export const disciplineVariantRelations = relations(disciplineVariants, ({ one, many }) => ({
  discipline: one(disciplines, {
    fields: [disciplineVariants.disciplineId],
    references: [disciplines.id],
  }),
  results: many(results),
}));

export const clubRelations = relations(clubs, ({ one, many }) => ({
  country: one(countries, { fields: [clubs.countryId], references: [countries.id] }),
  shooters: many(shooters),
  memberships: many(clubMemberships),
  leagueStandings: many(leagueStandings),
  results: many(results),
}));

export const clubMembershipRelations = relations(clubMemberships, ({ one }) => ({
  shooter: one(shooters, { fields: [clubMemberships.shooterId], references: [shooters.id] }),
  club: one(clubs, { fields: [clubMemberships.clubId], references: [clubs.id] }),
}));

export const shooterRelations = relations(shooters, ({ one, many }) => ({
  club: one(clubs, { fields: [shooters.clubId], references: [clubs.id] }),
  country: one(countries, { fields: [shooters.countryId], references: [countries.id] }),
  results: many(results),
  clubMemberships: many(clubMemberships),
  nationalTeamMemberships: many(nationalTeamMemberships),
}));

export const nationalTeamRelations = relations(nationalTeams, ({ one, many }) => ({
  country: one(countries, { fields: [nationalTeams.countryId], references: [countries.id] }),
  discipline: one(disciplines, { fields: [nationalTeams.disciplineId], references: [disciplines.id] }),
  memberships: many(nationalTeamMemberships),
}));

export const nationalTeamMembershipRelations = relations(nationalTeamMemberships, ({ one }) => ({
  shooter: one(shooters, { fields: [nationalTeamMemberships.shooterId], references: [shooters.id] }),
  nationalTeam: one(nationalTeams, { fields: [nationalTeamMemberships.nationalTeamId], references: [nationalTeams.id] }),
}));

export const leagueRelations = relations(leagues, ({ one, many }) => ({
  country: one(countries, { fields: [leagues.countryId], references: [countries.id] }),
  discipline: one(disciplines, { fields: [leagues.disciplineId], references: [disciplines.id] }),
  defaultVariant: one(disciplineVariants, { fields: [leagues.defaultVariantId], references: [disciplineVariants.id] }),
  seasons: many(leagueSeasons),
}));

export const leagueSeasonRelations = relations(leagueSeasons, ({ one, many }) => ({
  league: one(leagues, { fields: [leagueSeasons.leagueId], references: [leagues.id] }),
  competitions: many(competitions),
  standings: many(leagueStandings),
}));

export const leagueStandingRelations = relations(leagueStandings, ({ one }) => ({
  leagueSeason: one(leagueSeasons, { fields: [leagueStandings.leagueSeasonId], references: [leagueSeasons.id] }),
  club: one(clubs, { fields: [leagueStandings.clubId], references: [clubs.id] }),
}));

export const competitionRelations = relations(competitions, ({ one, many }) => ({
  country: one(countries, { fields: [competitions.countryId], references: [countries.id] }),
  leagueSeason: one(leagueSeasons, { fields: [competitions.leagueSeasonId], references: [leagueSeasons.id] }),
  results: many(results),
  schedule: many(competitionSchedule),
  liveOverrides: many(tickerLiveOverrides),
}));

export const competitionScheduleRelations = relations(competitionSchedule, ({ one }) => ({
  competition: one(competitions, { fields: [competitionSchedule.competitionId], references: [competitions.id] }),
  discipline: one(disciplines, { fields: [competitionSchedule.disciplineId], references: [disciplines.id] }),
}));

export const tickerLiveOverrideRelations = relations(tickerLiveOverrides, ({ one }) => ({
  competition: one(competitions, { fields: [tickerLiveOverrides.competitionId], references: [competitions.id] }),
}));

export const shooterFormaCacheRelations = relations(shooterFormaCache, ({ one }) => ({
  shooter: one(shooters, { fields: [shooterFormaCache.shooterId], references: [shooters.id] }),
}));

export const resultRelations = relations(results, ({ one }) => ({
  shooter: one(shooters, { fields: [results.shooterId], references: [shooters.id] }),
  competition: one(competitions, { fields: [results.competitionId], references: [competitions.id] }),
  discipline: one(disciplines, { fields: [results.disciplineId], references: [disciplines.id] }),
  disciplineVariant: one(disciplineVariants, { fields: [results.disciplineVariantId], references: [disciplineVariants.id] }),
  club: one(clubs, { fields: [results.clubId], references: [clubs.id] }),
  country: one(countries, { fields: [results.countryId], references: [countries.id] }),
}));

export const mixedTeamResultRelations = relations(mixedTeamResults, ({ one }) => ({
  competition: one(competitions, { fields: [mixedTeamResults.competitionId], references: [competitions.id] }),
  discipline: one(disciplines, { fields: [mixedTeamResults.disciplineId], references: [disciplines.id] }),
  shooter1: one(shooters, { fields: [mixedTeamResults.shooter1Id], references: [shooters.id] }),
  shooter2: one(shooters, { fields: [mixedTeamResults.shooter2Id], references: [shooters.id] }),
}));

// ── Exported Types ────────────────────────────────────────────────────────────

export type Country = typeof countries.$inferSelect;
export type NewCountry = typeof countries.$inferInsert;

export type Discipline = typeof disciplines.$inferSelect;
export type NewDiscipline = typeof disciplines.$inferInsert;

export type DisciplineVariant = typeof disciplineVariants.$inferSelect;
export type NewDisciplineVariant = typeof disciplineVariants.$inferInsert;

export type Club = typeof clubs.$inferSelect;
export type NewClub = typeof clubs.$inferInsert;

export type ClubMembership = typeof clubMemberships.$inferSelect;
export type NewClubMembership = typeof clubMemberships.$inferInsert;

export type Shooter = typeof shooters.$inferSelect;
export type NewShooter = typeof shooters.$inferInsert;

export type NationalTeam = typeof nationalTeams.$inferSelect;
export type NewNationalTeam = typeof nationalTeams.$inferInsert;

export type NationalTeamMembership = typeof nationalTeamMemberships.$inferSelect;
export type NewNationalTeamMembership = typeof nationalTeamMemberships.$inferInsert;

export type League = typeof leagues.$inferSelect;
export type NewLeague = typeof leagues.$inferInsert;

export type LeagueSeason = typeof leagueSeasons.$inferSelect;
export type NewLeagueSeason = typeof leagueSeasons.$inferInsert;

export type LeagueStanding = typeof leagueStandings.$inferSelect;
export type NewLeagueStanding = typeof leagueStandings.$inferInsert;

export type Competition = typeof competitions.$inferSelect;
export type NewCompetition = typeof competitions.$inferInsert;

export type Result = typeof results.$inferSelect;
export type NewResult = typeof results.$inferInsert;

export type CompetitionScheduleSlot = typeof competitionSchedule.$inferSelect;
export type NewCompetitionScheduleSlot = typeof competitionSchedule.$inferInsert;

export type TickerLiveOverride = typeof tickerLiveOverrides.$inferSelect;
export type NewTickerLiveOverride = typeof tickerLiveOverrides.$inferInsert;

export type MixedTeamResult = typeof mixedTeamResults.$inferSelect;
export type NewMixedTeamResult = typeof mixedTeamResults.$inferInsert;

export type TickerCustomUpcoming = typeof tickerCustomUpcoming.$inferSelect;
export type NewTickerCustomUpcoming = typeof tickerCustomUpcoming.$inferInsert;

// Convenience union types for level/eventType
export type CompetitionLevel = typeof competitionLevelEnum.enumValues[number];
export type EventType = typeof eventTypeEnum.enumValues[number];
export type AgeCategory = typeof ageCategoryEnum.enumValues[number];
export type DisciplineCode = typeof disciplineCodeEnum.enumValues[number];

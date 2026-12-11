import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { disciplines, relaySnapshots, resultCorrections, results, shooters, type AgeCategory, type ResultFix } from "@shootermarkt/db/schema";
import { isUnrankedRemark } from "@shootermarkt/db/pdf-import-types";
import { rankLive } from "@/lib/live-rank";
import { REPROCESS, START_UNIT } from "@/lib/relay";
import type { RelayShots } from "@/lib/relay-shots";

// Ručne ispravke rezultata (admin). Tabela result_corrections: izvor (strelac + grupa) → šta važi.

type NewResult = typeof results.$inferInsert;
type ResultRow = typeof results.$inferSelect;
export type Correction = typeof resultCorrections.$inferSelect & { disciplineCode: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Group = { competitionId: number; competitionEventId: number | null; disciplineId: number; category: AgeCategory };

export const FIX_FIELDS = ["qualTotal", "qualInners", "qualRemark", "finalTotal", "finalRank", "finalRemark"] as const satisfies ReadonlyArray<keyof ResultFix>;
const RANK_FIELDS = new Set<string>(["qualTotal", "qualInners", "qualRemark"]);
const only = (values: ResultFix, stage: "qual" | "final") => Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith(stage)));
const groupKey = (g: { competitionEventId?: number | null; disciplineId: number; category?: string }) => `${g.disciplineId}|${g.competitionEventId ?? ""}|${g.category}`;

export async function loadCorrections(competitionId: number): Promise<Correction[]> {
  const rows = await db.select({ c: resultCorrections, code: disciplines.code }).from(resultCorrections)
    .innerJoin(disciplines, eq(disciplines.id, resultCorrections.disciplineId))
    .where(eq(resultCorrections.competitionId, competitionId));
  return rows.map(({ c, code }) => ({ ...c, disciplineCode: code }));
}

/**
 * Primenjuje ispravke na ono što je stiglo sa izvora, pre upisa. Menja `shots` i `bibs` na mestu.
 * `rerank`: grupe čiji plasman sa izvora više ne važi (posle upisa: rerankGroup); u redovima im je qualRank null
 * da upsert ne pregazi preračunat plasman.
 */
export function applyCorrections(rows: NewResult[], shots: RelayShots[], bibs: Map<string, number> | undefined, corrections: Correction[]): { rows: NewResult[]; rerank: Group[] } {
  if (corrections.length === 0) return { rows, rerank: [] };
  const find = (r: { shooterId: number; disciplineId: number; category?: string; competitionEventId?: number | null }, anyEvent = false) =>
    corrections.find((c) => c.shooterId === r.shooterId && c.disciplineId === r.disciplineId && c.category === r.category
      && (anyEvent || c.competitionEventId === (r.competitionEventId ?? null)));

  const rerank = new Map<string, Group>();
  for (const c of corrections) {
    const moved = c.deleted || c.toShooterId !== c.shooterId || c.toCategory !== c.category;
    if (!moved && !Object.keys(c.values).some((k) => RANK_FIELDS.has(k))) continue;
    for (const category of [c.category, c.toCategory]) {
      const g = { competitionId: c.competitionId, competitionEventId: c.competitionEventId, disciplineId: c.disciplineId, category };
      rerank.set(groupKey(g), g);
    }
  }

  const out: NewResult[] = [];
  for (const row of rows) {
    const c = find(row);
    if (c?.deleted) continue;
    const next: NewResult = c ? {
      ...row, shooterId: c.toShooterId, category: c.toCategory,
      ...(row.qualTotal !== undefined ? only(c.values, "qual") : {}),
      ...(row.finalTotal !== undefined ? only(c.values, "final") : {}),
    } : row;
    out.push(next.qualTotal !== undefined && rerank.has(groupKey(next)) ? { ...next, qualRank: null } : next);
  }

  const keptShots = shots.flatMap((s) => {
    const c = find(s, true);
    return c?.deleted ? [] : c ? [{ ...s, shooterId: c.toShooterId, category: c.toCategory }] : [s];
  });
  shots.splice(0, shots.length, ...keptShots);

  for (const [bib, shooterId] of bibs ?? []) {
    const c = corrections.find((x) => !x.deleted && x.shooterId === shooterId && x.disciplineCode === bib.split("|")[0]);
    // 0 = ručno zaključan skor: hici uživo ga ne smeju prikazati drugačije.
    if (c) bibs!.set(bib, c.values.qualTotal !== undefined ? 0 : c.toShooterId);
  }
  return { rows: out, rerank: [...rerank.values()] };
}

/** Plasman grupe iz skorova. Dok neko puca: predviđeni (kao relay); inače zbir → unutrašnje → stari plasman → serije. */
export function rankRows<T extends Pick<ResultRow, "id" | "qualTotal" | "qualInners" | "qualRank" | "qualRemark" | "qualDetail">>(rows: T[]): Map<number, number | null> {
  const ranks = new Map<number, number | null>(rows.map((r) => [r.id, null]));
  const list = rows.filter((r) => !isUnrankedRemark(r.qualRemark) && !(r.qualRemark && r.qualRank === null)).map((r) => {
    const detail = r.qualDetail as { series?: number[]; live?: { shots: number; of: number } } | null;
    return {
      id: r.id, old: r.qualRank, live: !!detail?.live, rank: null, sortOrder: 0, irm: null, inners: r.qualInners,
      total: r.qualTotal === null ? null : Number(r.qualTotal),
      series: (detail?.series ?? []).filter((s) => typeof s === "number"),
      shotNum: detail?.live?.shots ?? null, planned: detail?.live?.of ?? null,
    };
  });
  const ranked = rankLive(list);
  if (!list.some((r) => r.live)) {
    ranked.sort((a, b) => (a.rank === null ? 1 : 0) - (b.rank === null ? 1 : 0)
      || (b.total ?? 0) - (a.total ?? 0) || (b.inners ?? 0) - (a.inners ?? 0)
      || (a.old !== null && b.old !== null ? a.old - b.old : 0) || (a.rank ?? 0) - (b.rank ?? 0));
  }
  ranked.forEach((r, i) => ranks.set(r.id, r.rank === null ? null : i + 1));
  return ranks;
}

const inGroup = (g: Group) => and(
  eq(results.competitionId, g.competitionId), eq(results.disciplineId, g.disciplineId), eq(results.category, g.category),
  g.competitionEventId === null ? isNull(results.competitionEventId) : eq(results.competitionEventId, g.competitionEventId),
);

export async function rerankGroup(g: Group, dbc: typeof db | Tx = db): Promise<void> {
  const rows = await dbc.select({ id: results.id, qualTotal: results.qualTotal, qualInners: results.qualInners, qualRank: results.qualRank, qualRemark: results.qualRemark, qualDetail: results.qualDetail })
    .from(results).where(inGroup(g));
  const ranks = rankRows(rows);
  const changed = rows.filter((r) => ranks.get(r.id) !== r.qualRank).map((r) => ({ id: r.id, rank: ranks.get(r.id) }));
  if (changed.length === 0) return;
  await dbc.execute(sql`update results set qual_rank = v.rank from jsonb_to_recordset((${JSON.stringify(changed)}::text)::jsonb) as v(id int, rank int) where results.id = v.id`);
}

export class CorrectionError extends Error {
  constructor(public status: number, message: string, public canSwap = false) { super(message); }
}

const sameKey = (r: Group & { shooterId: number }) => and(inGroup(r), eq(results.shooterId, r.shooterId));

const correctionAt = (c: { competitionId: number; competitionEventId: number | null; disciplineId: number }) => and(
  eq(resultCorrections.competitionId, c.competitionId), eq(resultCorrections.disciplineId, c.disciplineId),
  c.competitionEventId === null ? isNull(resultCorrections.competitionEventId) : eq(resultCorrections.competitionEventId, c.competitionEventId),
);

async function getRow(tx: Tx, competitionId: number, resultId: number): Promise<ResultRow> {
  const [row] = await tx.select().from(results).where(and(eq(results.id, resultId), eq(results.competitionId, competitionId))).for("update");
  if (!row) throw new CorrectionError(404, "Rezultat više ne postoji. Osveži stranicu.");
  return row;
}

type SavedCorrection = typeof resultCorrections.$inferSelect;
async function correctionOf(tx: Tx, row: ResultRow): Promise<SavedCorrection | undefined> {
  const [c] = await tx.select().from(resultCorrections).where(and(correctionAt(row),
    eq(resultCorrections.toShooterId, row.shooterId), eq(resultCorrections.toCategory, row.category), eq(resultCorrections.deleted, false)));
  return c;
}

/** Pamti ispravku reda; ako je red već ispravljan (`prev`), dopunjava tu istu: izvor ostaje prvobitni. */
async function remember(tx: Tx, row: ResultRow, prev: SavedCorrection | undefined, to: { shooterId: number; category: AgeCategory; values?: ResultFix; deleted?: boolean }): Promise<void> {
  const before = Object.fromEntries(Object.keys(to.values ?? {}).map((k) => [k, row[k as keyof ResultFix]])) as ResultFix;
  const set = { toShooterId: to.shooterId, toCategory: to.category, values: to.values ?? {}, before, deleted: to.deleted ?? false };
  if (prev) {
    await tx.update(resultCorrections).set({ ...set, values: { ...prev.values, ...set.values }, before: { ...set.before, ...prev.before } }).where(eq(resultCorrections.id, prev.id));
    return;
  }
  const { competitionId, competitionEventId, disciplineId, shooterId, category } = row;
  await tx.insert(resultCorrections).values({ competitionId, competitionEventId, disciplineId, shooterId, category, ...set }).onConflictDoUpdate({
    target: [resultCorrections.competitionId, resultCorrections.competitionEventId, resultCorrections.disciplineId, resultCorrections.shooterId, resultCorrections.category], set,
  });
}

/** Zamena strelaca dva reda iste grupe. Unique ključ ne dozvoljava direktnu zamenu, pa jedan privremeno ide u praznu kategoriju. */
async function swapShooters(tx: Tx, a: ResultRow, b: ResultRow): Promise<void> {
  const taken = new Set((await tx.select({ category: results.category }).from(results).where(and(
    eq(results.competitionId, a.competitionId), eq(results.disciplineId, a.disciplineId), eq(results.shooterId, b.shooterId),
  ))).map((r) => r.category));
  const spare = results.category.enumValues.find((c) => !taken.has(c));
  if (!spare) throw new CorrectionError(409, "Zamena nije moguća.");
  await tx.update(results).set({ category: spare, shooterId: b.shooterId }).where(eq(results.id, a.id));
  await tx.update(results).set({ shooterId: a.shooterId, clubId: null, countryId: null }).where(eq(results.id, b.id));
  await tx.update(results).set({ category: a.category, clubId: null, countryId: null }).where(eq(results.id, a.id));
}

/** Posle ispravke: ko i koje grupe treba preračunati. */
export type Touched = { shooters: number[]; groups: Group[] };
const groupOf = (r: Group): Group => ({ competitionId: r.competitionId, competitionEventId: r.competitionEventId, disciplineId: r.disciplineId, category: r.category });

async function finish(tx: Tx, t: Touched): Promise<Touched> {
  for (const g of new Map(t.groups.map((g) => [groupKey(g), g])).values()) await rerankGroup(g, tx);
  return { ...t, shooters: [...new Set(t.shooters)] };
}

export async function correctResult(competitionId: number, resultId: number, change: { shooterId?: number; category?: AgeCategory; values?: ResultFix; swap?: boolean }): Promise<Touched> {
  return db.transaction(async (tx) => {
    const row = await getRow(tx, competitionId, resultId);
    const shooterId = change.shooterId ?? row.shooterId, category = change.category ?? row.category;
    const values = Object.fromEntries(Object.entries(change.values ?? {}).filter(([k, v]) => row[k as keyof ResultFix] !== v)) as ResultFix;
    const moved = shooterId !== row.shooterId || category !== row.category;
    if (!moved && Object.keys(values).length === 0) return { shooters: [], groups: [] };

    if (shooterId !== row.shooterId) {
      const [s] = await tx.select({ id: shooters.id }).from(shooters).where(eq(shooters.id, shooterId));
      if (!s) throw new CorrectionError(404, "Taj strelac ne postoji.");
    }
    const [taken] = moved ? await tx.select().from(results).where(sameKey({ ...row, shooterId, category })).for("update") : [];
    if (taken) {
      const canSwap = category === row.category;
      if (!canSwap) throw new CorrectionError(409, "Taj strelac već ima rezultat u izabranoj grupi. Prvo obriši onaj koji je višak.");
      if (!change.swap) throw new CorrectionError(409, "Taj strelac već ima rezultat u ovoj grupi.", true);
      const prev = [await correctionOf(tx, taken), await correctionOf(tx, row)]; // oba pre upisa: zamena im menja cilj
      await remember(tx, taken, prev[0], { shooterId: row.shooterId, category });
      await remember(tx, row, prev[1], { shooterId, category, values });
      await swapShooters(tx, row, taken);
    } else {
      await remember(tx, row, await correctionOf(tx, row), { shooterId, category, values });
      if (moved) await tx.update(results).set({ shooterId, category, ...(shooterId !== row.shooterId ? { clubId: null, countryId: null } : {}) }).where(eq(results.id, row.id));
    }
    if (Object.keys(values).length > 0) await tx.update(results).set(values).where(eq(results.id, row.id));
    const ranking = moved || Object.keys(values).some((k) => RANK_FIELDS.has(k));
    return finish(tx, { shooters: [row.shooterId, shooterId], groups: ranking ? [groupOf(row), { ...groupOf(row), category }] : [] });
  });
}

export async function deleteResult(competitionId: number, resultId: number): Promise<Touched> {
  return db.transaction(async (tx) => {
    const row = await getRow(tx, competitionId, resultId);
    await remember(tx, row, await correctionOf(tx, row), { shooterId: row.shooterId, category: row.category, deleted: true });
    await tx.delete(results).where(eq(results.id, row.id));
    return finish(tx, { shooters: [row.shooterId], groups: [groupOf(row)] });
  });
}

/** Briše ispravku i vraća prethodne vrednosti; Relay pri sledećem javljanju ponovo upiše svoje. */
export async function unlockCorrection(competitionId: number, id: number): Promise<Touched> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(resultCorrections).where(and(eq(resultCorrections.id, id), eq(resultCorrections.competitionId, competitionId))).for("update");
    if (!c) throw new CorrectionError(404, "Ispravka više ne postoji. Osveži stranicu.");
    const touched: Touched = { shooters: [c.shooterId, c.toShooterId], groups: [groupOf(c), { ...groupOf(c), category: c.toCategory }] };
    const [row] = c.deleted ? [] : await tx.select().from(results).where(sameKey({ ...groupOf(c), shooterId: c.toShooterId, category: c.toCategory })).for("update");
    if (row) {
      const moved = c.shooterId !== c.toShooterId || c.category !== c.toCategory;
      const [taken] = moved ? await tx.select().from(results).where(sameKey({ ...groupOf(c), shooterId: c.shooterId })).for("update") : [];
      if (taken) {
        // Zamena dva strelca: vraćaju se oba reda odjednom.
        const [pair] = await tx.select().from(resultCorrections).where(and(correctionAt(c), eq(resultCorrections.deleted, false),
          eq(resultCorrections.shooterId, c.toShooterId), eq(resultCorrections.category, c.toCategory),
          eq(resultCorrections.toShooterId, c.shooterId), eq(resultCorrections.toCategory, c.category)));
        if (!pair) throw new CorrectionError(409, "Na staro mesto je u međuvremenu upisan drugi rezultat. Prvo njega obriši.");
        await swapShooters(tx, row, taken);
        if (Object.keys(pair.before).length > 0) await tx.update(results).set(pair.before).where(eq(results.id, taken.id));
        await tx.delete(resultCorrections).where(eq(resultCorrections.id, pair.id));
        touched.groups.push(groupOf(taken));
      }
      const back = { ...(taken ? {} : { shooterId: c.shooterId, category: c.category }), ...c.before };
      if (Object.keys(back).length > 0) await tx.update(results).set(back).where(eq(results.id, row.id));
    }
    await tx.delete(resultCorrections).where(eq(resultCorrections.id, c.id));
    // Sledeće javljanje Relay-a obrađuje sve ponovo, i bez novih hitaca.
    await tx.update(relaySnapshots).set({ version: REPROCESS }).where(and(eq(relaySnapshots.competitionId, competitionId), ne(relaySnapshots.unitCode, START_UNIT)));
    return finish(tx, touched);
  });
}

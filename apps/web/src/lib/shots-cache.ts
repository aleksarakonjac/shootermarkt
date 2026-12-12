import { dangerouslyDeleteByTag } from "@vercel/functions";

/**
 * Keš pogodaka na Vercel CDN-u. Završena faza se više ne menja, pa se odgovor drži godinu dana (maksimum).
 * Upis pogodaka (shots-sync) briše samo tagove upisanih rezultata — ostali strelci takmičenja ostaju keširani.
 * Tag takmičenja je za ručno brisanje (`vercel cache dangerously-delete --tag shots-comp-<id>`).
 */
export const shotsTag = (competitionId: number) => `shots-comp-${competitionId}`;
export const shotsResultTag = (resultId: number) => `shots-result-${resultId}`;
/** Miks: oba člana tima dele tag. */
export const shotsTeamTag = (teamId: number) => `shots-team-${teamId}`;

export function shotsCacheHeaders(o: { competitionId: number; live: boolean; empty: boolean } & ({ resultId: number } | { teamId: number })): Record<string, string> {
  // Faza u toku: kratko, da gledaoci istog strelca dele jedan odgovor. Bez ičega: cron/backfill mogu uskoro dopuniti.
  if (o.live) return { "Cache-Control": "public, s-maxage=10" };
  if (o.empty) return { "Cache-Control": "public, s-maxage=30" }; // i strelac koji tek počinje (relay uživo)
  return {
    // Pregledač kratko (nema purge-a), CDN godinu dana uz brisanje po tagu.
    "Cache-Control": "public, max-age=300",
    "Vercel-CDN-Cache-Control": "public, max-age=31536000, immutable",
    "Vercel-Cache-Tag": `${shotsTag(o.competitionId)},${"teamId" in o ? shotsTeamTag(o.teamId) : shotsResultTag(o.resultId)}`,
  };
}

/** Briše keširane pogotke datih rezultata, jednim pozivom. Van Vercel funkcije (CLI skripta) nema purge-a — vraća false. */
export const purgeShotsCache = (resultIds: number[]) => purge(resultIds.map(shotsResultTag));
export const purgeTeamShotsCache = (teamIds: number[]) => purge(teamIds.map(shotsTeamTag));

async function purge(all: string[]): Promise<boolean> {
  const tags = [...new Set(all)];
  if (tags.length === 0) return true;
  // ponytail: VERCEL=1 i u `vercel env pull` lokalnim okruženjima; tamo purge tiho ne radi ništa (CDN ni ne kešira lokalno).
  await dangerouslyDeleteByTag(tags);
  return process.env.VERCEL === "1";
}

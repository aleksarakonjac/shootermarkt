import { dangerouslyDeleteByTag } from "@vercel/functions";

/**
 * Keš pogodaka na Vercel CDN-u. Završena faza se više ne menja, pa se odgovor drži godinu dana (maksimum)
 * pod tagom takmičenja; svaki upis pogodaka tog takmičenja (shots-sync) briše tag, pa izmena odmah stiže.
 */
export const shotsTag = (competitionId: number) => `shots-comp-${competitionId}`;

export function shotsCacheHeaders(o: { competitionId: number; resultId: number; live: boolean; empty: boolean }): Record<string, string> {
  // Faza u toku: kratko, da gledaoci istog strelca dele jedan odgovor. Bez ičega: cron/backfill mogu uskoro dopuniti.
  if (o.live) return { "Cache-Control": "public, s-maxage=10" };
  if (o.empty) return { "Cache-Control": "public, s-maxage=300" };
  return {
    // Pregledač kratko (nema purge-a), CDN godinu dana uz brisanje po tagu.
    "Cache-Control": "public, max-age=300",
    "Vercel-CDN-Cache-Control": "public, max-age=31536000, immutable",
    "Vercel-Cache-Tag": `${shotsTag(o.competitionId)},shots-result-${o.resultId}`,
  };
}

/** Briše keširane pogotke takmičenja. Van Vercel funkcije (CLI skripta) nema purge-a — vraća false. */
export async function purgeShotsCache(competitionId: number): Promise<boolean> {
  // ponytail: VERCEL=1 i u `vercel env pull` lokalnim okruženjima; tamo purge tiho ne radi ništa (CDN ni ne kešira lokalno).
  await dangerouslyDeleteByTag(shotsTag(competitionId));
  return process.env.VERCEL === "1";
}

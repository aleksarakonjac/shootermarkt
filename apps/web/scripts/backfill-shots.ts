/**
 * Povlači SIUS pojedinačne pogotke za takmičenja koja već imaju rezultate i sius_id.
 *
 *   pnpm --filter @shootermarkt/web db:backfill-shots -- --competition 123 --dry-run
 *   pnpm --filter @shootermarkt/web db:backfill-shots            # sva SIUS takmičenja, od najnovijeg
 *
 * Opcije: --competition <id>, --force (ponovo i gde već ima pogodaka / prazan red), --dry-run, --limit <n> po takmičenju.
 * .env.local je produkciona baza — skripta pita za potvrdu pre upisa.
 */
import { createInterface } from "node:readline/promises";
import { desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions } from "@shootermarkt/db/schema";
import { syncCompetitionShots } from "@/lib/shots-sync";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const competitionId = arg("competition") ? Number(arg("competition")) : undefined;
  const limit = arg("limit") ? Number(arg("limit")) : undefined;
  const force = flag("force");
  const dryRun = flag("dry-run");

  const host = (() => { try { return new URL(process.env.DATABASE_URL ?? "").host; } catch { return "?"; } })();
  console.log(`Baza: ${host}${dryRun ? " (dry run)" : ""}`);
  if (!dryRun) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question("Upisati pogotke u ovu bazu? [y/N] ");
    rl.close();
    if (answer.trim().toLowerCase() !== "y") return console.log("Prekinuto.");
  }

  const comps = await db
    .select({ id: competitions.id, name: competitions.name, date: competitions.date })
    .from(competitions)
    .where(competitionId ? eq(competitions.id, competitionId) : isNotNull(competitions.siusId))
    .orderBy(desc(competitions.date));

  const total = { planned: 0, refsUpdated: 0, fetched: 0, empty: 0, skipped: 0, errors: 0 };
  for (const [i, c] of comps.entries()) {
    try {
      const r = await syncCompetitionShots(c.id, { force, dryRun, limit });
      for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k];
      console.log(`[${i + 1}/${comps.length}] #${c.id} ${c.date} ${c.name}: planned ${r.planned}, fetched ${r.fetched}, empty ${r.empty}, skipped ${r.skipped}, errors ${r.errors}`);
      // Skripta nije Vercel funkcija: keširani odgovori se ne brišu sami; ručno, celo takmičenje jednim tagom.
      if (r.fetched + r.empty > 0 && !r.purged) console.log(`    CDN keš: vercel cache dangerously-delete --tag shots-comp-${c.id}`);
    } catch (e) {
      total.errors++;
      console.error(`[${i + 1}/${comps.length}] #${c.id} ${c.name}: ${e instanceof Error ? e.message : e}`);
    }
    if (!competitionId && i < comps.length - 1) await new Promise((r) => setTimeout(r, 2000));
  }
  console.log("Ukupno:", total);
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});

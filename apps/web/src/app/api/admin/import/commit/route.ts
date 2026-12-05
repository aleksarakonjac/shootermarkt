import { NextRequest, NextResponse, after } from "next/server";
import { syncCompetitionShots } from "@/lib/shots-sync";
import { CommitValidationError, commitImportReview } from "@/lib/import-commit";
import type { CommitPayload } from "@shootermarkt/db/pdf-import-types";
import { requireAdmin } from "@/lib/admin-auth";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

async function handlePOST(req: NextRequest) {
  const denied = await requireAdmin();
  if (denied) return denied;

  try {
    const payload = (await req.json()) as CommitPayload;
    const result = await commitImportReview(payload);
    // SIUS pogoci posle odgovora; greška ne sme da obori import. Ostatak preko limita dopunjava cron/backfill.
    if (payload.source === "sius_import" && result.competitionId) {
      after(() => syncCompetitionShots(result.competitionId, { limit: 40, onlyFinished: true, budgetMs: 20_000 }).then((r) => console.log("[shots] import sync", r)).catch((e) => console.error("[shots] import sync failed", e)));
    }
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof CommitValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Result import commit failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Commit failed" }, { status: 500 });
  }
}

export const POST = revalidatesPublicSite(handlePOST);

import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions } from "@shootermarkt/db/schema";
import { requireAdmin } from "@/lib/admin-auth";
import { revalidatesPublicSite } from "@/lib/revalidate-public";
import { parseCompetitionHonors } from "@/lib/competition-honors";
import { VALID_SCOPES } from "@/lib/scope";

async function handlePUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const body = await req.json().catch(() => null);
  const honors = parseCompetitionHonors(body?.honors);
  if (!honors) return NextResponse.json({ error: "Neispravna lista priznanja" }, { status: 400 });
  const until = body?.homepageUntil || null;
  if (until !== null && (typeof until !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(until))) {
    return NextResponse.json({ error: "Datum mora biti YYYY-MM-DD ili prazno" }, { status: 400 });
  }

  const scopes = Array.isArray(body?.homepageScopes) ? VALID_SCOPES.filter((scope) => body.homepageScopes.includes(scope)) : [...VALID_SCOPES];
  const title = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 120) : "") || null;

  const [updated] = await db
    .update(competitions)
    .set({ honors, honorsHomepageUntil: until, honorsTitle: title(body?.title), honorsTitleEn: title(body?.titleEn), honorsHomepageScopes: scopes, honorsLogoFramed: body?.logoFramed !== false })
    .where(eq(competitions.id, Number(id)))
    .returning({ honors: competitions.honors, homepageUntil: competitions.honorsHomepageUntil, title: competitions.honorsTitle, titleEn: competitions.honorsTitleEn, homepageScopes: competitions.honorsHomepageScopes, logoFramed: competitions.honorsLogoFramed });
  if (!updated) return NextResponse.json({ error: "Nije pronađeno" }, { status: 404 });
  return NextResponse.json(updated);
}

export const PUT = revalidatesPublicSite(handlePUT);

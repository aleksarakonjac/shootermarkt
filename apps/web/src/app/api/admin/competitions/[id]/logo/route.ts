import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { db } from "@shootermarkt/db";
import { competitions } from "@shootermarkt/db/schema";
import { requireAdmin } from "@/lib/admin-auth";
import { revalidatesPublicSite } from "@/lib/revalidate-public";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const BUCKET = "competition-logos";

async function handlePOST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return NextResponse.json({ error: "Neispravan ID takmičenja" }, { status: 400 });
  const competitionId = Number(id);
  const [competition] = await db
    .select({ id: competitions.id })
    .from(competitions)
    .where(eq(competitions.id, competitionId))
    .limit(1);
  if (!competition) return NextResponse.json({ error: "Takmičenje nije pronađeno" }, { status: 404 });

  const formData = await req.formData();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "Izaberi logo za otpremanje" }, { status: 400 });
  }
  if (!ACCEPTED_TYPES.has(file.type)) {
    return NextResponse.json({ error: "Logo mora biti PNG, JPEG ili WebP slika" }, { status: 415 });
  }
  if (file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: "Logo ne može biti veći od 5 MB" }, { status: 413 });
  }

  const input = Buffer.from(await file.arrayBuffer());
  let logo: Buffer;
  try {
    logo = await sharp(input, { limitInputPixels: 20_000_000 })
      .rotate()
      .resize(1000, 1000, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 88 })
      .toBuffer();
  } catch {
    return NextResponse.json({ error: "Fajl nije ispravna slika. Izaberi PNG, JPEG ili WebP." }, { status: 400 });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return NextResponse.json({ error: "Skladište slika nije podešeno" }, { status: 503 });
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const path = `${competitionId}.webp`;
  const { error: uploadError } = await supabase.storage
    .from(BUCKET)
    .upload(path, logo, {
      contentType: "image/webp",
      upsert: true,
      cacheControl: "3600",
    });
  if (uploadError) {
    return NextResponse.json({ error: `Otpremanje logotipa nije uspelo: ${uploadError.message}` }, { status: 502 });
  }

  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  const logoUrl = `${data.publicUrl}?v=${Date.now()}`;
  const [updated] = await db
    .update(competitions)
    .set({ logoUrl })
    .where(eq(competitions.id, competitionId))
    .returning({ id: competitions.id });
  if (!updated) return NextResponse.json({ error: "Takmičenje nije pronađeno" }, { status: 404 });

  return NextResponse.json({ logoUrl });
}

export const POST = revalidatesPublicSite(handlePOST);

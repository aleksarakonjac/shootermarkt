// @vitest-environment node

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
  requireAdmin: vi.fn(),
  createClient: vi.fn(),
  storageFrom: vi.fn(),
  upload: vi.fn(),
  getPublicUrl: vi.fn(),
  updateSet: vi.fn(),
}));

vi.mock("@shootermarkt/db", () => ({
  db: {
    select: mocks.select,
    update: mocks.update,
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/admin-auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/revalidate-public", () => ({ revalidatesPublicSite: (handler: unknown) => handler }));

import { POST } from "./route";

async function postLogo(file: File) {
  const formData = new FormData();
  formData.set("file", file);
  return POST(
    new NextRequest("http://localhost/api/admin/competitions/69/logo", { method: "POST", body: formData }),
    { params: Promise.resolve({ id: "69" }) },
  );
}

describe("competition logo upload route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://unit-test.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unit-test-service-role");
    mocks.requireAdmin.mockResolvedValue(null);

    const selectLimit = vi.fn().mockResolvedValue([{ id: 69 }]);
    const selectWhere = vi.fn().mockReturnValue({ limit: selectLimit });
    mocks.select.mockReturnValue({ from: vi.fn().mockReturnValue({ where: selectWhere }) });

    const updateReturning = vi.fn().mockResolvedValue([{ id: 69 }]);
    const updateWhere = vi.fn().mockReturnValue({ returning: updateReturning });
    mocks.updateSet.mockReturnValue({ where: updateWhere });
    mocks.update.mockReturnValue({ set: mocks.updateSet });

    mocks.upload.mockResolvedValue({ error: null });
    mocks.getPublicUrl.mockReturnValue({
      data: { publicUrl: "https://unit-test.supabase.co/storage/v1/object/public/competition-logos/69.webp" },
    });
    mocks.storageFrom.mockReturnValue({ upload: mocks.upload, getPublicUrl: mocks.getPublicUrl });
    mocks.createClient.mockReturnValue({ storage: { from: mocks.storageFrom } });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uploads an optimized logo and persists its public URL", async () => {
    const png = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 210, g: 30, b: 30, alpha: 1 } },
    }).png().toBuffer();

    const response = await postLogo(new File([png], "logo.png", { type: "image/png" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.logoUrl).toMatch(/^https:\/\/unit-test\.supabase\.co\/storage\/v1\/object\/public\/competition-logos\/69\.webp\?v=/);
    expect(mocks.storageFrom).toHaveBeenCalledWith("competition-logos");
    expect(mocks.upload).toHaveBeenCalledWith("69.webp", expect.any(Buffer), {
      contentType: "image/webp",
      upsert: true,
      cacheControl: "3600",
    });
    expect(mocks.updateSet).toHaveBeenCalledWith({ logoUrl: body.logoUrl });
  });

  it("returns the storage error and does not update the competition when upload fails", async () => {
    const png = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 210, g: 30, b: 30, alpha: 1 } },
    }).png().toBuffer();
    mocks.upload.mockResolvedValue({ error: { message: "bucket unavailable" } });

    const response = await postLogo(new File([png], "logo.png", { type: "image/png" }));
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(body.error).toContain("bucket unavailable");
    expect(mocks.update).not.toHaveBeenCalled();
  });
});

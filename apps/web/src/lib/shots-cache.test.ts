import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteByTag = vi.fn(async () => {});
vi.mock("@vercel/functions", () => ({ dangerouslyDeleteByTag: (...a: unknown[]) => deleteByTag(...(a as [])) }));

import { purgeShotsCache, shotsCacheHeaders, shotsTag } from "./shots-cache";

describe("shots cache", () => {
  beforeEach(() => deleteByTag.mockClear());

  it("caches a finished stage on the CDN for a year, tagged by competition and result", () => {
    const h = shotsCacheHeaders({ competitionId: 14, resultId: 7, live: false, empty: false });
    expect(h["Vercel-CDN-Cache-Control"]).toBe("public, max-age=31536000, immutable");
    expect(h["Vercel-Cache-Tag"]).toBe(`${shotsTag(14)},shots-result-7`);
  });

  it("keeps live and empty responses short and untagged", () => {
    expect(shotsCacheHeaders({ competitionId: 14, resultId: 7, live: true, empty: false })).toEqual({ "Cache-Control": "public, s-maxage=10" });
    expect(shotsCacheHeaders({ competitionId: 14, resultId: 7, live: false, empty: true })).toEqual({ "Cache-Control": "public, s-maxage=300" });
  });

  it("purges every cached result of a competition after its shots change", async () => {
    await purgeShotsCache(14);
    expect(deleteByTag).toHaveBeenCalledWith(shotsTag(14));
  });
});

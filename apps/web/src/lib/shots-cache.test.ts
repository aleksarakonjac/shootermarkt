import { beforeEach, describe, expect, it, vi } from "vitest";

const deleteByTag = vi.fn(async () => {});
vi.mock("@vercel/functions", () => ({ dangerouslyDeleteByTag: (...a: unknown[]) => deleteByTag(...(a as [])) }));

import { purgeShotsCache, shotsCacheHeaders, shotsResultTag, shotsTag } from "./shots-cache";

describe("shots cache", () => {
  beforeEach(() => deleteByTag.mockClear());

  it("caches a finished stage on the CDN for a year, tagged by competition and result", () => {
    const h = shotsCacheHeaders({ competitionId: 14, resultId: 7, live: false, empty: false });
    expect(h["Vercel-CDN-Cache-Control"]).toBe("public, max-age=31536000, immutable");
    expect(h["Vercel-Cache-Tag"]).toBe(`${shotsTag(14)},${shotsResultTag(7)}`);
  });

  it("keeps live and empty responses short and untagged", () => {
    expect(shotsCacheHeaders({ competitionId: 14, resultId: 7, live: true, empty: false })).toEqual({ "Cache-Control": "public, s-maxage=10" });
    expect(shotsCacheHeaders({ competitionId: 14, resultId: 7, live: false, empty: true })).toEqual({ "Cache-Control": "public, s-maxage=300" });
  });

  it("purges only the results whose shots were written, in one call", async () => {
    await purgeShotsCache([7, 9, 7]);
    expect(deleteByTag).toHaveBeenCalledTimes(1);
    expect(deleteByTag).toHaveBeenCalledWith(["shots-result-7", "shots-result-9"]);
  });

  it("does nothing when no result was written", async () => {
    await purgeShotsCache([]);
    expect(deleteByTag).not.toHaveBeenCalled();
  });
});

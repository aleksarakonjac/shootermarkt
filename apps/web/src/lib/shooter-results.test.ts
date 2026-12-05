import { describe, expect, it } from "vitest";
import { toIndividualHistoryRow } from "./shooter-results";

describe("toIndividualHistoryRow", () => {
  it("offers shots only for results imported from SIUS", () => {
    expect(toIndividualHistoryRow({ id: 1, disciplineCode: "ARM", source: "sius_import" }).hasShots).toBe(true);
    expect(toIndividualHistoryRow({ id: 2, disciplineCode: "ARM", source: "pdf_import" }).hasShots).toBe(false);
    expect(toIndividualHistoryRow({ id: 3, disciplineCode: "ARM", source: "manual" }).hasShots).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { needsLiveFetch } from "./result-shots";

const ref = { eventId: "e", subEventId: "q", runningId: "r", shooterGroup: "Regulars", state: "InCompetition" };
const row = (over = {}) => ({ complete: false, refs: [ref], liveKey: "312.4|104.1|", shotsKey: "302.0|104.1|", ...over });

describe("needsLiveFetch", () => {
  it("asks SIUS when the ranking shows shots we have not fetched", () => {
    expect(needsLiveFetch(row())).toBe(true);
  });

  it("reuses stored shots while the shooter has not fired again", () => {
    expect(needsLiveFetch(row({ shotsKey: "312.4|104.1|" }))).toBe(false);
  });

  it("never refetches a finished stage", () => {
    expect(needsLiveFetch(row({ complete: true }))).toBe(false);
  });

  it("cannot fetch without refs or before live-fetch saw the shooter", () => {
    expect(needsLiveFetch(row({ refs: [] }))).toBe(false);
    expect(needsLiveFetch(row({ liveKey: null }))).toBe(false);
  });
});

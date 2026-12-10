import { describe, expect, it } from "vitest";
import { parseStartList } from "./relay-start-list";

describe("parseStartList", () => {
  it("reads bib + group past title rows; the group column is the one with real groups", () => {
    const r = parseStartList([
      [["Naslov"], [], ["E", "Start Number ", "Name", "First Name", "Nation", "Year", "Category", "C1"],
        ["", "1001", "TESTOVIC", "Ana", "srb", "2011", "Women", "U16"], ["", "1001", "TESTOVIC", "Ana", "SRB", "2011", "Women", "U16"], ["", "1002", "B", "C", "SRB", "2006", "Men", "u21"], ["", "1003", "C", "D", "SRB", "2001", "Men", ""], ["", "", "", "", "", "", "", "U18"]],
      [["FP", "Start No", "Name"], ["1", "1009", "X"]], // bez kolone grupe: preskače se
    ]);
    expect(r.entries).toEqual([
      { bib: "1001", group: "U16", birthYear: 2011, lastName: "TESTOVIC", firstName: "Ana", nation: "SRB" },
      { bib: "1002", group: "U21", birthYear: 2006, lastName: "B", firstName: "C", nation: "SRB" },
    ]);
    expect(r.noGroup).toEqual(["1003"]);
  });

  it("Serbian headers; a bib with two different groups is left out, never guessed", () => {
    const head = ["Startni broj", "Kategorija"];
    const r = parseStartList([[head, ["7", "Juniori"], ["8", "Seniori"]], [head, ["7", "Seniori"]]]);
    expect(r.entries.map((e) => [e.bib, e.group])).toEqual([["8", "SENIORI"]]);
    expect(r.conflicts).toEqual(["7"]);
  });
});

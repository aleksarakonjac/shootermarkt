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
      { bib: "1001", group: "U16", birthYear: 2011, lastName: "TESTOVIC", firstName: "Ana", nation: "SRB", discipline: null },
      { bib: "1002", group: "U21", birthYear: 2006, lastName: "B", firstName: "C", nation: "SRB", discipline: null },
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

describe("domestic entry list (GP Beograd 2026 layout)", () => {
  it("a bib junior on one day and senior on the other keeps its discipline, never a guessed group", () => {
    const head = ["Start Number", "Name", "First Name", "Relay", "Comment"];
    const r = parseStartList([[head, ["9001", "T", "A", "JW", "AR60"]], [head, ["9001", "T", "A", "W", "AR60"]]]);
    expect(r.entries).toEqual([]);
    expect(r.conflicts).toEqual(["9001"]);
    expect(r.disciplineOnly.map((e) => [e.bib, e.discipline])).toEqual([["9001", "ARW"]]);
  });

  it("category and discipline from cell values, in whatever column", () => {
    const r = parseStartList([
      [["Target Number", "Start Number", "Name", "First Name", "Nation", "Team", "Relay", "Comment", "Groups"],
        ["1", "9001", "TESTOVIC", "Ana", "Klub A", "SRB", "JW", "AR60", "1.2"],
        ["2", "9002", "PROBIC", "Marko", "Klub B", "SRB", "M", "AP60", "1"],
        ["3", "9003", "OGLEDIC", "Jovan", "Klub C", "SRB", "AR60", "JM", "1.2"], // zamenjene kolone
        ["", "", "", "", "0", "SRB", "", "", ""]],
      [["FP", "Start No", "Lastname", "Name", "Team", "Nation", "Category", "Discipline"], ["", "9002", "PROBIC", "Marko", "Klub B", "SRB", "M", "AP60"], ["", "9004", "SVETIC", "Lena", "Klub D", "SRB", "W", "AP60"]],
      [["Target Number", "Start Number", "Name"], ["1", "9009", "X"]], // bez kategorije: preskače se
    ]);
    expect(r.entries.map((e) => [e.bib, e.group, e.discipline, e.lastName])).toEqual([
      ["9001", "JUNIORI", "ARW", "TESTOVIC"], ["9002", "SENIORI", "APM", "PROBIC"], ["9003", "JUNIORI", "ARM", "OGLEDIC"], ["9004", "SENIORI", "APW", "SVETIC"],
    ]);
    expect(r.entries[3].firstName).toBe("Lena");
    expect(r.noGroup).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { parseStartList, parseStl } from "./relay-start-list";
import { startStatus, withEvent } from "./relay-start-list-save";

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

describe("parseStl (SiusRank Exports/10m/<EV>/3_QUAL/<EV>.Q.stl.csv)", () => {
  const text = ';9001;"TESTOVIC";"Ana";"TESTOVIC Ana";"SRB";1;0;"Klub A";"6";6;"1";"23:51";6;1;"0.0";4;\r\n;9002;"PROBIC";"Marko";"PROBIC Marko";"SRB";1;0;"Klub B";"7";7;"1";"23:51";7;1;"0.0";4;\r\n\r\n';

  it("event from the file name gives discipline and category", () => {
    const r = parseStl("ARJW.Q.stl.csv", text)!;
    expect(r.event).toBe("ARJW");
    expect(r.entries.map((e) => [e.bib, e.group, e.discipline, e.lastName, e.firstName, e.nation])).toEqual([
      ["9001", "JUNIORI", "ARW", "TESTOVIC", "Ana", "SRB"], ["9002", "JUNIORI", "ARW", "PROBIC", "Marko", "SRB"],
    ]);
    expect(parseStl("APM.Q.stl.csv", text)!.entries[0]).toMatchObject({ group: "SENIORI", discipline: "APM" });
  });

  it("other files are not start lists of an event", () => {
    expect(parseStl("Startne liste.csv", text)).toBeNull();
    expect(parseStl("Q10000FSA1112262351.1.ARM.0.001.csv", text)).toBeNull();
  });
});

describe("withEvent (one SiusRank event list at a time)", () => {
  const stl = (ev: string, bibs: string[]) => parseStl(`${ev}.Q.stl.csv`, bibs.map((b) => `;${b};"T${b}";"A";"T A";"SRB";1;`).join("\n"))!.entries;

  it("a junior in ARJM and ARM stays JUNIORI/ARM; a shooter in two disciplines gets no discipline", () => {
    let rows = withEvent([], "ARJM", stl("ARJM", ["1"]));
    rows = withEvent(rows, "ARM", stl("ARM", ["1", "2"]));
    rows = withEvent(rows, "APM", stl("APM", ["2"]));
    expect(rows.map((r) => [r.bib, r.group, r.discipline, r.events])).toEqual([
      ["1", "JUNIORI", "ARM", ["ARJM", "ARM"]], ["2", "SENIORI", undefined, ["ARM", "APM"]],
    ]);
  });

  it("re-uploading an event replaces only that event; a manual group stays", () => {
    let rows = withEvent([{ ...stl("ARW", ["9"])[0], rank: null, sortOrder: 0, organisation: null, gender: null, firingPoint: null, total: null, inners: null, series: [], seriesNum: null, shotNum: null, qualMark: null, irm: null, eliminated: false, group: "U18", manual: true, discipline: "ARW" }], "ARM", stl("ARM", ["1", "2"]));
    rows = withEvent(rows, "ARW", stl("ARW", ["9", "3"]));
    rows = withEvent(rows, "ARM", stl("ARM", ["2"]));
    expect(rows.map((r) => [r.bib, r.group, r.discipline])).toEqual([["9", "U18", "ARW"], ["2", "SENIORI", "ARM"], ["3", "SENIORI", "ARW"]]);
  });
});

describe("startStatus", () => {
  it("counts per event, two disciplines and missing profiles", () => {
    const stl = (ev: string, bibs: string[]) => parseStl(`${ev}.Q.stl.csv`, bibs.map((b) => `;${b};"T${b}";"A";"T A";"SRB";1;`).join("\n"))!.entries;
    let rows = withEvent([], "ARJM", stl("ARJM", ["1"]));
    rows = withEvent(rows, "ARM", stl("ARM", ["1", "2"]));
    rows = withEvent(rows, "APM", stl("APM", ["2"]));
    rows[0] = { ...rows[0], noProfile: true };
    const s = startStatus(rows);
    expect(s.events.map((e) => [e.event, e.count, e.noProfile])).toEqual([["APM", 1, 0], ["ARM", 2, 1], ["ARJM", 1, 1]]);
    expect(s.twoDisciplines).toEqual(["2 T2 A"]);
    expect(s.noProfile).toEqual(["1 T1 A"]);
    expect(s.other).toBe(0);
  });
});

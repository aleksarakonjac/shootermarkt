import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { detectStage, extractMvpEvents, fetchElimResultsFromHtml, fetchFinalResultsFromHtml, fetchMixedTeamQualFromHtml, fetchQualResultsFromHtml, mapTitleToDisciplineCode, searchAthletes } from "./adapter";

afterEach(() => vi.unstubAllGlobals());

describe("searchAthletes", () => {
  it("limits capped-name pagination to eight concurrent ISSF requests", async () => {
    let active = 0;
    let peak = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active -= 1;
      const capped = url.endsWith("search=SRB");
      return new Response(JSON.stringify(capped ? Array.from({ length: 300 }, (_, i) => ({ issfId: String(i) })) : []));
    }));

    await searchAthletes("SRB");

    expect(peak).toBe(8);
  });
});

describe("fetchElimResultsFromHtml", () => {
  it("keeps inner tens from an elimination total", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`
      <tr><td>1</td><td>12</td><td><a href="/athletes/athlete-1">DOE Jane</a></td><td>SRB</td><td>98</td><td>97</td><td>96</td><td>95</td><td>94</td><td>93</td><td>573-21x</td><td>Q</td></tr>
    `)));

    await expect(fetchElimResultsFromHtml(1, "R3PW")).resolves.toMatchObject([
      { total: 573, inners: 21 },
    ]);
  });
});

describe("fetchQualResultsFromHtml", () => {
  it("reads rows with separate RPO and Q columns and spaced inner tens", async () => {
    const row = (rank: number, series: string[], total: string, rpo: string, q: string) =>
      `<tr><td align="right">${rank}</td><td align="right">12</td><td><a href="/athletes/SH${rank}">DOE&nbsp;Jane</a></td><td>GLP</td>${series.map((s) => `<td align="center">${s}</td>`).join("")}<td align="right">${total}</td><td>${rpo}</td><td>${q}</td><td class="resulttarget-cell"><a href="/x"><img src="/i.png" /></a></td></tr>`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      row(1, ["98", "97", "95", "98", "98", "96"], "582 - 16x", "", "Q")
      + row(2, ["103.6", "105.7", "105.6", "103.3", "102.6", "104.6"], "625.4", "RPO", ""),
    )));

    await expect(fetchQualResultsFromHtml(1, "key")).resolves.toEqual([
      expect.objectContaining({ issfId: "SH1", total: 582, inners: 16, series: [98, 97, 95, 98, 98, 96], qualified: true, remark: null }),
      expect.objectContaining({ issfId: "SH2", total: 625.4, inners: null, series: [103.6, 105.7, 105.6, 103.3, 102.6, 104.6], qualified: false, remark: "RPO" }),
    ]);
  });
});

describe("multi-word surnames", () => {
  it.each([
    ["LOPEZ&nbsp;PAVON&nbsp;Mayssa", "LOPEZ PAVON", "Mayssa"],
    ["DE LA FUENTE&nbsp;Morena", "DE LA FUENTE", "Morena"],
    ["MARIE-LOUISE&nbsp;Nadiege Nicole", "MARIE-LOUISE", "Nadiege Nicole"],
  ])("splits %s", async (name, lastName, firstName) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      `<tr><td>1</td><td>12</td><td><a href="/athletes/SH1">${name}</a></td><td>PER</td><td>98</td><td>573-21x</td><td>Q</td></tr>`,
    )));

    await expect(fetchQualResultsFromHtml(1, "key")).resolves.toMatchObject([{ lastName, firstName }]);
  });
});

describe("fetchElimResultsFromHtml, 3 positions", () => {
  const athlete = (position: string, lead: string[], s1: string, s2: string, sum: string, total: string) =>
    `<tr>${[...lead, position, s1, s2, sum, total, "", ""].map((c) => `<td>${c}</td>`).join("")}</tr>`;
  const page = (s1: string, s2: string, sum: string, total: string) =>
    athlete("Kneeling", ["1", "1011", '<a href="/athletes/SH1">DOE&nbsp;Jane</a>', "ARG"], s1, s2, sum, "")
    + athlete("Prone", ["", "", "", ""], s1, s2, sum, "")
    + athlete("Standing", ["", "", "", ""], s1, s2, sum, total);

  it("reads the three-rows-per-athlete format", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page("97", "96", "193", "579 - 25x"))));

    await expect(fetchElimResultsFromHtml(1, "key")).resolves.toMatchObject([
      { rank: 1, issfId: "SH1", nationCode: "ARG", total: 579, inners: 25, series: [97, 96, 97, 96, 97, 96] },
    ]);
  });

  it("ignores athletes who have no score yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page("", "", "", ""))));

    await expect(fetchElimResultsFromHtml(1, "key")).resolves.toEqual([]);
  });
});

describe("fetchMixedTeamQualFromHtml", () => {
  it("keeps each APMT shooter's inner tens", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`
      <tr><td>1</td><td>12</td><td>SRB</td><td>570-18x</td><td>Q</td></tr>
      <tr><td></td><td>12</td><td><a href="/athletes/SHSRBM123">DOE John</a></td><td></td><td>96</td><td>95</td><td>96</td><td>287-10x</td></tr>
      <tr><td></td><td>12</td><td><a href="/athletes/SHSRBW456">DOE Jane</a></td><td></td><td>94</td><td>95</td><td>94</td><td>283-8x</td></tr>
    `)));

    await expect(fetchMixedTeamQualFromHtml(1, "APMT")).resolves.toMatchObject([
      { mInners: 10, mTotal: 287, fInners: 8, fTotal: 283 },
    ]);
  });
});

describe("mapTitleToDisciplineCode", () => {
  it.each([
    ["10m Air Rifle Men", "ARM"],
    ["Final 25m Rapid Fire Pistol Men", "RFPM"],
    ["25m Rapid Fire Pistol Men", "RFPM"],
    ["25m Standard Pistol Men", "STPM"],
    ["Final 25m Standard Pistol Women", "STPW"],
    ["50m Free Pistol Men", "FPM"],
    ["50m Pistol Men", "FPM"],
    ["50m Pistol Women", "FPW"],
    ["50m Free Pistol Women", "FPW"],
    ["50m Rifle Prone Women", "RPRW"],
    ["300m Rifle Three Positions Men", "R3P300M"],
    ["300m Rifle 3 Positions Women", "R3P300W"],
    ["300m Rifle Prone Men", "RPR300M"],
    ["300m Standard Rifle", "STR300"],
  ])("maps %s to %s", (title, code) => expect(mapTitleToDisciplineCode(title)).toBe(code));

  it("does not map a standard pistol event to the sport pistol", () => {
    expect(mapTitleToDisciplineCode("25m Standard Pistol Women")).not.toBe("SPW");
  });

  it("ignores events we do not track", () => {
    expect(mapTitleToDisciplineCode("Trap Men")).toBeNull();
    expect(mapTitleToDisciplineCode("25m Centre Fire Pistol Men Precision Stage")).toBeNull();
  });
});

describe("detectStage", () => {
  it.each([
    ["Pre-event Training 10m Air Rifle Men", "ARM", "training"],
    ["Unofficial Training 50m Pistol Men", "FPM", "training"],
    ["Medal Ceremony ARM", null, "ceremony"],
    ["Final 10m Air Rifle Men", "ARM", "final"],
    ["50m Rifle 3 Positions Men Elimination Relay 1", "R3PM", "elimination"],
    ["25m Pistol Women Rapid Fire Stage Relay 1 to 3", "SPW", "qual_rapid"],
    ["10m Air Rifle Men Relay 1", "ARM", "qual"],
  ] as const)("%s → %s", (title, code, stage) => expect(detectStage(title, code)).toBe(stage));
});

describe("fetchFinalResultsFromHtml — RFPM (hit/miss, prazan Start No)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("čita sve finaliste, kumulative i pogotke po seriji", async () => {
    const html = readFileSync(new URL("./fixtures/rfpm-final.html", import.meta.url), "utf8");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(html)));
    const rows = await fetchFinalResultsFromHtml(3284, "key", true);

    expect(rows).toHaveLength(8);
    const [first] = rows;
    expect(first).toMatchObject({ rank: 1, lastName: "SU", nationCode: "CHN", total: 35 });
    expect(first.stageCumulatives).toEqual([5, 9, 13, 17, 22, 27, 32, 35]);
    // 8 serija po 5 hitaca (1 = pogodak); zbir pogodaka serije = razlika kumulativa
    expect(first.shotsByStage).toHaveLength(8);
    first.shotsByStage.forEach((shots, i) => {
      expect(shots).toHaveLength(5);
      expect(shots.reduce((a, b) => a + b, 0)).toBe(first.stageCumulatives[i] - (first.stageCumulatives[i - 1] ?? 0));
    });
    // eliminisani finalisti imaju kraći niz
    expect(rows[rows.length - 1].stageCumulatives.length).toBeLessThan(8);
  });
});

describe("extractMvpEvents — RFPM", () => {
  it("includes the rapid fire pistol event with its final", () => {
    const phase = (title: string) => ({ title, resultKey: title });
    const groups = [{ competitionResultEvents: [{ eventCode: "RFPM", isJunior: false, competitionResultPhases: [phase("Qualification"), phase("Final")] }] }];
    expect(extractMvpEvents(groups as unknown as Parameters<typeof extractMvpEvents>[0]))
      .toMatchObject([{ disciplineCode: "RFPM", finalPhase: { title: "Final" } }]);
  });
});

describe("fetchQualResultsFromHtml — RFPM (dva reda po strelcu: Stage 1 i Stage 2)", () => {
  const html = readFileSync(new URL("./fixtures/rfpm-qual.html", import.meta.url), "utf8");
  const parse = async (page: string) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page)));
    return fetchQualResultsFromHtml(3289, "key", true);
  };

  it("joins both stages into six series and skips unranked rows", async () => {
    const rows = await parse(html);
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r.series).toHaveLength(6);
      expect(r.series.reduce((a, b) => a + b, 0)).toBe(r.total);
    }
    expect(rows[0]).toMatchObject({ rank: 1, qualified: true, remark: null });
    expect(rows[0].inners).toBeGreaterThan(0);
  });

  it("keeps only the status mark, so a penalty note never overflows qual_remark", async () => {
    const sidhu = (await parse(html)).find((r) => r.firstName === "Udhayveer");
    expect(sidhu).toMatchObject({ rank: 31, total: 567, inners: 14, qualified: false, remark: "RPO", series: [97, 96, 89, 96, 96, 93] });
  });

  it("sums the series while stage 2 is not shot yet", async () => {
    // Sintetički red: ista tabela pre druge faze (prazne ćelije u Stage 2).
    const cell = (v: string) => `<td>${v}</td>`;
    const row = (cells: string[]) => `<tr>${cells.join("")}</tr>`;
    const page = row([cell("1"), cell("7"), cell('<a href="/athletes/X">DOE John</a>'), cell("SRB"), cell("Stage 1"), ...["99", "98", "97", "294", "", "", ""].map(cell)])
      + row(["", "", "", "", "Stage 2", "", "", "", "", "", "", ""].map(cell));
    expect(await parse(page)).toMatchObject([{ rank: 1, total: 294, inners: null, series: [99, 98, 97] }]);
  });
});

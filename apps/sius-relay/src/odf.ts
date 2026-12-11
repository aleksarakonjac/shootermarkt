// ODF (Olympic Data Feed) parsing for SiusRank output, server-side (the relay agent forwards raw XML).
// Format verified against real SiusRank exports (Walther Youth Cup 2026): DT_RT_CUMULATIVE_RESULT with an
// ExtendedHeader (EventCode, ActivePhase, CurrentShooterGroup) and one CumulativeResult per shooter.
// Not the IOC DT_RESULT layout: DocumentCode is a constant placeholder ("SHW???999") and Version stays 1.

export type XmlNode = { name: string; attrs: Record<string, string>; children: XmlNode[] };

const TAG =
  /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>/g;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === '#') return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1)));
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[k];
  });

// ponytail: element/attribute-only XML reader (ODF carries everything in attributes, text nodes are dropped).
// Swap for fast-xml-parser if SIUS ever sends text content we need.
export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  for (const m of xml.matchAll(TAG)) {
    if (!m[2]) continue; // declaration, comment, CDATA, doctype
    if (m[1]) {
      while (stack.length > 1 && stack.pop()!.name !== m[2]);
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? '').matchAll(ATTR)) attrs[a[1]] = decode(a[2] ?? a[3]);
    const node: XmlNode = { name: m[2], attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!m[4]) stack.push(node);
  }
  return root;
}

/**
 * Cut complete <OdfBody>…</OdfBody> documents out of a TCP text stream.
 * Framing-agnostic: anything between documents (newlines, NULs, length prefixes, XML declarations) is skipped.
 * `rest` is the unfinished tail to prepend to the next chunk.
 */
export function splitOdf(buf: string): { messages: string[]; rest: string } {
  const messages: string[] = [];
  let i = 0;
  for (;;) {
    const s = buf.indexOf('<OdfBody', i);
    if (s < 0) {
      // keep a possible "<OdfB…" cut at the chunk boundary
      const lt = buf.lastIndexOf('<');
      const tail = lt >= i && buf.length - lt < '<OdfBody'.length ? buf.slice(lt) : '';
      return { messages, rest: '<OdfBody'.startsWith(tail) ? tail : '' };
    }
    const tagEnd = buf.indexOf('>', s);
    if (tagEnd < 0) return { messages, rest: buf.slice(s) };
    let e: number;
    if (buf[tagEnd - 1] === '/') e = tagEnd + 1; // self-closing, e.g. keep-alive
    else {
      const c = buf.indexOf('</OdfBody>', tagEnd);
      if (c < 0) return { messages, rest: buf.slice(s) };
      e = c + '</OdfBody>'.length;
    }
    messages.push(buf.slice(s, e));
    i = e;
  }
}

/** One shot; same fields as `Shot` in packages/db (series index is added on the server). x/y in mm from the centre, +y up. */
export type LiveShot = { n: number; s: number; w: number; i: boolean; x: number | null; y: number | null; t: string | null };

export type LiveRow = {
  rank: number | null;
  sortOrder: number;
  bib: string | null;
  firstName: string | null;
  lastName: string;
  organisation: string | null; // NOC (Competitor Organisation)
  birthYear: number | null; // SiusRank puts the birth year in CumulativeResult Remark; BirthDay is a 0001-01-01 placeholder
  gender: 'M' | 'F' | null; // empty in SiusRank exports
  firingPoint: string | null;
  total: number | null;
  inners: number | null; // SH_INNER_TENS
  series: number[]; // qual: SH_SECTOR, final: SH_FINAL_SERIE
  seriesNum: number | null;
  shotNum: number | null; // fired shots (SH_SHOT elements)
  qualMark: string | null; // "Q" = qualified for the final
  irm: string | null; // DNS / DNF / DSQ
  eliminated: boolean; // final: SH_ELIMINATED=Y or IRM="RuledOut"
  planned?: number | null; // shots in the whole stage (SH_SHOTCOUNT), e.g. 60
  shots?: LiveShot[]; // only in transit: written to result_shots, never stored in relay_snapshots
  group?: string | null; // MQTT rows only: shooter group resolved on the server ('?' = could not resolve)
  sd?: boolean; // row from SiusData's raw shots (MQTT unit only): SiusRank's own row wins at the same shot count
  rankShots?: number; // sd rows: shots SiusRank had already given; only later ones are sent as shots
  members?: LiveRow[]; // mixed team rows only (the row itself is the team: bib = SiusRank team code, e.g. "AIN 2"; lastName = club/pair name, '' for a national team)
};

export type LiveUnit = {
  competitionCode: string;
  unitCode: string; // EventCode|phase|shooter group, e.g. "ARW|qual|U18"
  version: number; // seconds since 2024-01-01 of the document's Date+Time (SiusRank keeps Version="1")
  status: string; // LIVE | UNOFFICIAL | OFFICIAL
  discipline: string | null; // ARM | ARW | APM | APW | ARMT | APMT
  phase: 'qual' | 'final' | null;
  eventName: string | null; // EventUnitName, e.g. "10m AIR RIFLE WOMEN"
  group: string | null; // CurrentShooterGroup: U16 / U18 / U21 / Regulars (operator-defined)
  generatedAt: string | null;
  rows: LiveRow[];
};

const kids = (n: XmlNode | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? [];
const kid = (n: XmlNode | undefined, name: string) => n?.children.find((c) => c.name === name);
const num = (v: string | undefined) => {
  if (v == null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function disciplineOf(eventName?: string, gender?: string): string | null {
  // Domestic operators also type Serbian names ("Vazdušna puška") and bare codes ("APM").
  const s = (eventName ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[\s_.-]+/g, ' ');
  const code = /\bA([RP])(MT|M|W)\b/.exec(s);
  if (code) return `A${code[1]}${code[2]}`;
  // Any name will do, as long as it is not a smallbore or another distance, which the site does not carry live.
  const air = !/\b(25|50|100|300) ?M\b|RAPID|SPORT|STANDARD|FREE|CENT(ER|RE)|\bMK\b|PRONE|LEZECI|POSITION|TROSTAV|RUNNING|\b3 ?P\b/.test(s);
  const kind = air && /RIFLE|PUSK/.test(s) ? 'AR' : air && /PISTOL|PISTOLJ/.test(s) ? 'AP' : null;
  if (/MIXED|\bMIKS\b/.test(s)) return kind && `${kind}MT`;
  if (/TEAM|EKIP/.test(s)) return null;
  // Event name first ("…Women" / "…Men"): a wrong Gender attribute must not move women into a men's event.
  const named = /\bWOMEN\b|\bZENE\b|SENIORKE|JUNIORKE/.test(s) ? 'W' : /\bMEN\b|MUSKARCI/.test(s) ? 'M' : null;
  const g = (gender ?? '').toUpperCase();
  const sex = named ?? (g === 'M' ? 'M' : g === 'W' || g === 'F' ? 'W' : null);
  return kind && sex ? kind + sex : null;
}

const phaseOf = (active?: string): LiveUnit['phase'] =>
  /^QUAL/i.test(active ?? '') ? 'qual' : /^FINAL/i.test(active ?? '') ? 'final' : null;

const IRM = new Set(['DNS', 'DNF', 'DSQ']);

/** Newest entry per shot number, in order. Finals list every shot twice (SH_SHOT and SH_FINAL_SHOT). */
function byNumber(shots: (LiveShot | null)[]): LiveShot[] {
  const m = new Map<number, LiveShot>();
  for (const s of shots) if (s && s.n >= 1 && s.n <= 200) m.set(s.n, s);
  return [...m.values()].sort((a, b) => a.n - b.n);
}

function shot(n: number | null, value: unknown, x: number | null, y: number | null, t: unknown, inner = false): LiveShot | null {
  const s = parseFloat(String(value ?? '').trim()); // MQTT pads (" 9.8"), inner tens may carry a mark ("10x")
  if (n == null || !Number.isInteger(n) || !Number.isFinite(s) || s < 0 || s > 10.9) return null;
  const mm = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);
  const xy = x != null && y != null;
  return { n, s, w: Math.floor(s), i: inner || /[x*]/i.test(String(value)), x: xy ? mm(x) : null, y: xy ? mm(y) : null, t: t ? String(t).slice(0, 40) : null };
}

function odfShot(x: XmlNode): LiveShot | null {
  const ext = (code: string) => kids(kid(x, 'Extensions'), 'Extension').find((e) => e.attrs.Code === code)?.attrs.Value;
  const coord = (code: string) => { const v = num(ext(code)); return v == null ? null : v / 100; }; // 1/100 mm
  return shot(num(x.attrs.Pos), x.attrs.Value, coord('SH_SHOT_X'), coord('SH_SHOT_Y'), ext('SH_TIMESTAMP'));
}

function parseRow(r: XmlNode, phase: LiveUnit['phase'], athlete = kid(kid(kid(r, 'Competitor'), 'Composition'), 'Athlete')): LiveRow {
  const competitor = kid(r, 'Competitor');
  const data = kid(athlete, 'ExtendedDataItems')?.attrs;
  const ers = kid(athlete, 'ExtendedResults')?.children ?? [];
  const er = (code: string) => ers.find((x) => x.attrs.Code === code);
  const byPos = (xs: XmlNode[]) =>
    xs.sort((a, b) => Number(a.attrs.Pos) - Number(b.attrs.Pos)).map((x) => num(x.attrs.Value)).filter((v): v is number => v != null);
  const position = er('SH_POSITION');
  const finalSeries = byPos(ers.filter((x) => x.attrs.Code === 'SH_FINAL_SERIE'));
  const series = phase === 'final' && finalSeries.length ? finalSeries : byPos(kids(kid(position, 'Extensions'), 'Extension').filter((x) => x.attrs.Code === 'SH_SECTOR'));
  // SH_SHOTCOUNT is the planned number of shots (60 even after the first series); count the fired ones.
  const shots = byNumber(['SH_FINAL_SHOT', 'SH_SHOT'].flatMap((code) => ers.filter((x) => x.attrs.Code === code).map(odfShot)));
  const fired = shots.length;
  const remark = num(r.attrs.Remark);
  const born = num(data?.BirthDayValue?.slice(0, 4));
  const irm = r.attrs.IRM ?? '';
  const g = (data?.Gender ?? '').toUpperCase();

  return {
    rank: num(r.attrs.Rank),
    sortOrder: num(r.attrs.SortOrder) ?? 0,
    bib: competitor?.attrs.Bib || athlete?.attrs.Bib || null,
    firstName: athlete?.attrs.GivenName || null,
    lastName: athlete?.attrs.FamilyName || competitor?.attrs.NameDisplay || '',
    organisation: competitor?.attrs.Organisation || data?.Organisation || null,
    birthYear: remark && remark > 1900 && remark < 2100 ? remark : born && born > 1900 ? born : null,
    gender: g === 'M' ? 'M' : g === 'W' || g === 'F' ? 'F' : null,
    firingPoint: er('SH_FP')?.attrs.Value ?? null,
    total: num(r.attrs.Result),
    inners: num(er('SH_INNER_TENS')?.attrs.Value),
    series,
    seriesNum: null,
    shotNum: fired || num(er('SH_SHOT_NUM')?.attrs.Value),
    planned: num(kids(kid(position, 'Extensions'), 'Extension').find((x) => x.attrs.Code === 'SH_SHOTCOUNT')?.attrs.Value),
    shots,
    qualMark: r.attrs.QualificationMark || null,
    irm: IRM.has(irm) ? irm : null,
    eliminated: irm === 'RuledOut' || er('SH_ELIMINATED')?.attrs.Value === 'Y',
  };
}

/** Mixed team: "574-10x" (pistol qualification: total-inner tens), otherwise a plain number. */
const teamTotal = (v: string | undefined) => num(v?.split('-')[0]);

function parseTeam(r: XmlNode, phase: LiveUnit['phase']): LiveRow {
  const competitor = kid(r, 'Competitor');
  const ers = kid(competitor, 'ExtendedResults')?.children ?? [];
  const er = (code: string) => ers.find((x) => x.attrs.Code === code);
  const members = kids(kid(competitor, 'Composition'), 'Athlete')
    // SiusRank swaps the members between the qualification and the final list; the site stores them by position.
    .sort((a, b) => Number(a.attrs.Bib) - Number(b.attrs.Bib))
    .map((athlete): LiveRow => {
      const row = parseRow(r, phase, athlete);
      const own = kid(athlete, 'ExtendedResults')?.children.find((x) => x.attrs.Code === 'SH_POSITION');
      const data = kid(athlete, 'ExtendedDataItems')?.attrs;
      return {
        ...row,
        // the CumulativeResult attributes describe the team
        rank: null, sortOrder: 0, qualMark: null, irm: null, birthYear: null, eliminated: false,
        bib: athlete.attrs.Bib || null,
        organisation: data?.Organisation || competitor?.attrs.Organisation || null,
        total: num(own?.attrs.Value),
      };
    });
  const irm = r.attrs.IRM ?? '';
  return {
    rank: num(r.attrs.Rank), sortOrder: num(r.attrs.SortOrder) ?? 0,
    bib: competitor?.attrs.Code || null, firstName: null, lastName: teamName(competitor), organisation: competitor?.attrs.Organisation || null,
    birthYear: null, gender: null, firingPoint: null,
    total: teamTotal(r.attrs.Result), inners: num(er('SH_INNER_TENS')?.attrs.Value),
    series: members.length ? sumSeries(members) : [], seriesNum: null,
    shotNum: members.reduce((a, m) => a + (m.shotNum ?? 0), 0),
    planned: members.reduce((a, m) => a + (m.planned ?? 0), 0) || null,
    qualMark: r.attrs.QualificationMark || null, irm: IRM.has(irm) ? irm : null,
    eliminated: irm === 'RuledOut' || (r.attrs.ResultType === 'IRM_POINTS' && !IRM.has(irm)),
    members,
  };
}

/** Team series = the members' series added up. */
export function sumSeries(members: Pick<LiveRow, 'series'>[]): number[] {
  const n = Math.max(...members.map((m) => m.series.length));
  return Array.from({ length: n }, (_, i) => Math.round(members.reduce((a, m) => a + (m.series[i] ?? 0), 0) * 10) / 10);
}

/** Club or pair name; '' for a national team ("Moldova 1", "AIN 2"), which the site names itself. */
function teamName(competitor: XmlNode | undefined): string {
  const code = text(competitor?.attrs.Code);
  const noc = competitor?.attrs.Organisation ?? '';
  if (!/^[A-Z]{3}$/.test(noc)) return code; // domestic: Organisation may be the club itself
  const base = code.replace(/\s+\d+$/, '').toUpperCase();
  const country = kid(kid(kid(competitor, 'Composition'), 'Athlete'), 'ExtendedDataItems')?.attrs.OrganisationLong ?? '';
  return base === noc || (base && country.toUpperCase().endsWith(base)) ? '' : code; // "Republic of Moldova"
}

/** Header of any ODF message (for logging non-result messages). */
export function odfHeader(xml: string): Record<string, string> | null {
  return kid(parseXml(xml), 'OdfBody')?.attrs ?? null;
}

const EPOCH_2024 = Date.UTC(2024, 0, 1);
// ponytail: second resolution keeps version in int4 until ~2092; two versions of one unit in the same second
// look unchanged to ingest until the next shot changes it again.
function versionOf(date?: string, time?: string, fallback?: string): number {
  const d = date?.match(/^(\d{4})(\d{2})(\d{2})$/);
  const t = time?.match(/^(\d{2})(\d{2})(\d{2})/);
  if (!d || !t) return num(fallback) ?? 0;
  return Math.floor((Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2], +t[3]) - EPOCH_2024) / 1000);
}

/**
 * Parse one SiusRank ranking (DT_RT_CUMULATIVE_RESULT): IndividualResults, or TeamResults of a mixed team event.
 * Returns null for start lists, other team rankings and single-relay views (a subset of the overall
 * ranking of the same event/phase/group, which SiusRank publishes alongside).
 */
export function parseResult(xml: string): LiveUnit | null {
  const body = kid(parseXml(xml), 'OdfBody');
  if (!body || body.attrs.DocumentType !== 'DT_RT_CUMULATIVE_RESULT') return null;
  const comp = kid(body, 'Competition');
  const eh = kid(comp, 'ExtendedHeader')?.attrs ?? {};
  const discipline = disciplineOf(eh.EventUnitName, eh.Gender);
  // A mixed team event also has an individual list of its members; the team list already carries them.
  const mixed = /MT$/.test(discipline ?? '');
  if (eh.ProductType !== (mixed ? 'TeamResults' : 'IndividualResults')) return null;
  // Per-relay views carry RelayIndex in the header (SH_RELAY may be missing); the overall ranking has neither.
  const relay = kids(kid(comp, 'UnitInfos'), 'UnitInfo').find((x) => x.attrs.Code === 'SH_RELAY')?.attrs.Value ?? '0';
  if (relay !== '0' || eh.RelayIndex != null) return null;
  // Empty lists are kept: an empty "Regulars" while shooters shoot means every shooter sits in an age group.
  const results = kids(comp, 'CumulativeResult');
  const h = body.attrs;
  const phase = phaseOf(eh.ActivePhase);
  const status =
    h.ResultStatus === 'INTERIM' ? (eh.ProgressStatusPhase === 'Finished' ? 'UNOFFICIAL' : 'LIVE') : (h.ResultStatus || 'LIVE');
  return {
    competitionCode: '',
    unitCode: `${eh.EventCode ?? ''}|${phase ?? eh.ActivePhase ?? ''}|${eh.CurrentShooterGroup ?? ''}`,
    version: versionOf(h.Date, h.Time, h.Version),
    status,
    discipline,
    phase,
    eventName: eh.EventUnitName ?? null,
    group: eh.CurrentShooterGroup || null,
    generatedAt: h.Date && h.Time ? `${h.Date}T${h.Time}` : null,
    rows: results
      .map((r) => (mixed ? parseTeam(r, phase) : parseRow(r, phase)))
      .filter((r) => !r.members || r.members.length > 0) // DNS placeholders for clubs whose shooters went into joint teams
      .sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

// ── MQTT ─────────────────────────────────────────────────────────────────────
// SiusRank internal MQTT broker, topic siusrank/exerciseviewdata/lane_NNN (JSON, verified on SiusRank 15.0.1 in
// a live replay of WYC 2026 ARW, 2026-12-09). Published on every shot for every lane, whatever the operator has
// open in the UI — the only SiusRank feed that covers age groups nobody opened. Already processed by SiusRank:
// totals, series, inner tens and Rank (= rank within the shooter's group). It does NOT carry the group itself
// (User.UserGroup is empty), so the server resolves the group (ODF lists, birth year) — see apps/web/src/lib/relay.ts.

export type LaneRow = {
  key: string; // "ARW|qual" — discipline|phase
  exerciseId: string; // SiusRank phase id
  eventName: string;
  row: LiveRow;
};

const laneNum = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

/** One exerciseviewdata message → one shooter's live row (also of a mixed team member), or null if unusable (no bib, team event, final). */
export function parseLane(json: string): LaneRow | null {
  try {
    return laneRow(JSON.parse(json));
  } catch {
    return null; // not JSON or an unexpected shape: skip this lane, never fail the request (ODF is in it too)
  }
}

/** Lanes whose event or phase name the site does not know: "event / phase". They are dropped, so it must be visible. */
export function unknownLanes(lanes: string[]): string[] {
  const out = new Set<string>();
  for (const json of lanes) {
    if (parseLane(json)) continue;
    try {
      const d = JSON.parse(json);
      if (!/FINAL|ELIM/i.test(text(d?.PracticeName))) out.add(`„${text(d?.ShootName)}“ / „${text(d?.PracticeName)}“`);
    } catch { /* not JSON */ }
  }
  return [...out].slice(0, 5);
}

/** The broker is open to the range LAN, so text is capped before it gets stored. */
const text = (v: unknown) => String(v ?? '').trim().slice(0, 100);

function laneRow(d: any): LaneRow | null {
  const bib = String(d?.User?.MemberId ?? '').trim();
  if (bib.length > 32) return null;
  // A small domestic match shoots everyone together, under a name without men/women: one list, kept as the men's event.
  const discipline = disciplineOf(d?.ShootName, 'M');
  // ponytail: qualification only. Finals are always on the big screen, so ODF has them; add finals here once
  // a real final has been recorded over MQTT (elimination order, shoot-offs).
  const phase = /FINAL|ELIM/i.test(text(d?.PracticeName)) ? null : 'qual'; // domestic matches name the phase freely
  if (!bib || !discipline || !phase) return null;

  const shots = [...(d.ShotsInGroup ?? []), d.SelectedShot].filter(Boolean); // Demo=true on every simulator shot, so it is not a filter
  const fired = d.IsSighting ? 0 : Math.max(0, ...shots.map((s) => laneNum(s.ShotNumber) ?? 0));
  // SiusRank sends the current series only; the agent (0.3+) adds the earlier ones it has seen as RelayShots.
  const mm = (v: unknown) => { const n = laneNum(v); return n == null ? null : n * 1000; };
  const all = byNumber([...(d.RelayShots ?? []), ...shots].filter(Boolean).map((s: any) =>
    shot(laneNum(s.ShotNumber), s.Scores?.[0], mm(s.XCoordinateInM), mm(s.YCoordinateInM), s.TimeStamp, s.InnerTen === true))).filter((s) => s.n <= fired);
  const total = laneNum(/^\s*\d+(\.\d+)?/.exec(String(d.ShootTotal?.[0] ?? ''))?.[0]); // pistol: "275-  5x"
  const u = d.User;
  const irm = laneStatus(d);
  return {
    key: `${discipline}|${phase}`,
    exerciseId: String(d.ExerciseId ?? ''),
    eventName: text(d.ShootName),
    row: {
      rank: fired ? laneNum(d.Rank) : null,
      sortOrder: 0,
      bib,
      firstName: text(u.FirstName) || null,
      lastName: text(u.Name || u.DisplayName),
      organisation: text(u.DisplayNation || u.NationIOC) || null,
      birthYear: null,
      gender: null,
      firingPoint: text(d.LaneNumber) || null,
      total: fired ? total : null, // sighters / not started: no score, never 0
      inners: fired ? laneNum(d.NrOfInnerTens) : null,
      series: fired ? (d.GroupTotals ?? []).slice(0, 20).map((g: unknown[]) => laneNum(g?.[0])).filter((v: number | null): v is number => v != null) : [],
      seriesNum: null,
      shotNum: fired,
      shots: all,
      qualMark: null,
      irm,
      eliminated: false,
    },
  };
}

/** DNS / DNF / DSQ the operator set in SiusRank. Where SiusRank puts it in this message is not verified yet, so every text field is searched. */
const laneStatus = (d: any): string | null =>
  /\b(DNS|DNF|DSQ)\b/.exec([d.DisplayTotalString, d.ShootTotal?.[0], d.Comment, d.Rank, d.ExerciseProgress].map(text).join(' ').toUpperCase())?.[1] ?? null;

/** Text fields that are neither a score nor empty, as "bib: …" — to learn how SiusRank marks a status here. */
export function laneRemarks(lanes: string[]): string[] {
  const out = new Set<string>();
  for (const json of lanes) {
    try {
      const d = JSON.parse(json);
      const f = [d.DisplayTotalString, d.Comment, d.Rank, d.ExerciseProgress].map(text).filter((v) => v && !/^[\d.\s x-]+$/i.test(v));
      if (f.length) out.add(`${text(d?.User?.MemberId)}: ${f.join(' / ')} (state ${text(d.ExerciseState)})`);
    } catch { /* not JSON */ }
  }
  return [...out].slice(0, 8);
}

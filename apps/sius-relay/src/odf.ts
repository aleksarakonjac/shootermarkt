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
  shotNum: number | null; // SH_SHOTCOUNT
  qualMark: string | null; // "Q" = qualified for the final
  irm: string | null; // DNS / DNF / DSQ
  eliminated: boolean; // final: SH_ELIMINATED=Y or IRM="RuledOut"
};

export type LiveUnit = {
  competitionCode: string;
  unitCode: string; // EventCode|phase|shooter group, e.g. "ARW|qual|U18"
  version: number; // seconds since 2024-01-01 of the document's Date+Time (SiusRank keeps Version="1")
  status: string; // LIVE | UNOFFICIAL | OFFICIAL
  discipline: string | null; // ARM | ARW | APM | APW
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
  const s = (eventName ?? '').toUpperCase().replace(/\s+/g, ' ');
  if (/MIXED|TEAM/.test(s)) return null;
  const kind = /AIR RIFLE/.test(s) ? 'AR' : /AIR PISTOL/.test(s) ? 'AP' : null;
  // Event name first ("…Women" / "…Men"): a wrong Gender attribute must not move women into a men's event.
  const named = /\bWOMEN\b/.test(s) ? 'W' : /\bMEN\b/.test(s) ? 'M' : null;
  const g = (gender ?? '').toUpperCase();
  const sex = named ?? (g === 'M' ? 'M' : g === 'W' || g === 'F' ? 'W' : null);
  return kind && sex ? kind + sex : null;
}

const phaseOf = (active?: string): LiveUnit['phase'] =>
  /^QUAL/i.test(active ?? '') ? 'qual' : /^FINAL/i.test(active ?? '') ? 'final' : null;

const IRM = new Set(['DNS', 'DNF', 'DSQ']);

function parseRow(r: XmlNode, phase: LiveUnit['phase']): LiveRow {
  const competitor = kid(r, 'Competitor');
  const athlete = kid(kid(competitor, 'Composition'), 'Athlete');
  const data = kid(athlete, 'ExtendedDataItems')?.attrs;
  const ers = kid(athlete, 'ExtendedResults')?.children ?? [];
  const er = (code: string) => ers.find((x) => x.attrs.Code === code);
  const byPos = (xs: XmlNode[]) =>
    xs.sort((a, b) => Number(a.attrs.Pos) - Number(b.attrs.Pos)).map((x) => num(x.attrs.Value)).filter((v): v is number => v != null);
  const position = er('SH_POSITION');
  const finalSeries = byPos(ers.filter((x) => x.attrs.Code === 'SH_FINAL_SERIE'));
  const series = phase === 'final' && finalSeries.length ? finalSeries : byPos(kids(kid(position, 'Extensions'), 'Extension').filter((x) => x.attrs.Code === 'SH_SECTOR'));
  const shotCount = kids(kid(position, 'Extensions'), 'Extension').find((x) => x.attrs.Code === 'SH_SHOTCOUNT')?.attrs.Value;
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
    shotNum: num(shotCount ?? er('SH_SHOT_NUM')?.attrs.Value),
    qualMark: r.attrs.QualificationMark || null,
    irm: IRM.has(irm) ? irm : null,
    eliminated: irm === 'RuledOut' || er('SH_ELIMINATED')?.attrs.Value === 'Y',
  };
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
 * Parse one SiusRank individual ranking (DT_RT_CUMULATIVE_RESULT, ProductType IndividualResults).
 * Returns null for start lists, team rankings, empty rankings and single-relay views (a subset of the overall
 * ranking of the same event/phase/group, which SiusRank publishes alongside).
 */
export function parseResult(xml: string): LiveUnit | null {
  const body = kid(parseXml(xml), 'OdfBody');
  if (!body || body.attrs.DocumentType !== 'DT_RT_CUMULATIVE_RESULT') return null;
  const comp = kid(body, 'Competition');
  const eh = kid(comp, 'ExtendedHeader')?.attrs ?? {};
  if (eh.ProductType !== 'IndividualResults') return null;
  // Per-relay views carry RelayIndex in the header (SH_RELAY may be missing); the overall ranking has neither.
  const relay = kids(kid(comp, 'UnitInfos'), 'UnitInfo').find((x) => x.attrs.Code === 'SH_RELAY')?.attrs.Value ?? '0';
  if (relay !== '0' || eh.RelayIndex != null) return null;
  const results = kids(comp, 'CumulativeResult');
  if (results.length === 0) return null; // e.g. "Regulars" when every shooter sits in an age group
  const h = body.attrs;
  const phase = phaseOf(eh.ActivePhase);
  const status =
    h.ResultStatus === 'INTERIM' ? (eh.ProgressStatusPhase === 'Finished' ? 'UNOFFICIAL' : 'LIVE') : (h.ResultStatus || 'LIVE');
  return {
    competitionCode: '',
    unitCode: `${eh.EventCode ?? ''}|${phase ?? eh.ActivePhase ?? ''}|${eh.CurrentShooterGroup ?? ''}`,
    version: versionOf(h.Date, h.Time, h.Version),
    status,
    discipline: disciplineOf(eh.EventUnitName, eh.Gender),
    phase,
    eventName: eh.EventUnitName ?? null,
    group: eh.CurrentShooterGroup || null,
    generatedAt: h.Date && h.Time ? `${h.Date}T${h.Time}` : null,
    rows: results
      .map((r) => parseRow(r, phase))
      .sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

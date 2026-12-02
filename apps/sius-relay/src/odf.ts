// ODF (Olympic Data Feed) parsing for the SiusRank ODF server (TCP 4100).
// Spec: IOC "ODF Shooting Data Dictionary" SOG-2024-SHO-3.3, message DT_RESULT.
// Zero dependencies on purpose: this runs on the SIUS operator's laptop.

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
  organisation: string | null; // NOC at international matches; at domestic ones possibly a club
  birthYear: number | null; // Athlete Description BirthDate
  gender: 'M' | 'F' | null;
  firingPoint: string | null;
  total: number | null;
  inners: number | null; // XS_NUM, AP only
  series: number[];
  seriesNum: number | null; // series currently being shot (LIVE only)
  shotNum: number | null; // shots fired so far (LIVE only)
  qualMark: string | null; // "Q" = qualified for the final
  irm: string | null; // DNS / DNF / DSQ
  eliminated: boolean;
};

export type LiveUnit = {
  competitionCode: string;
  unitCode: string; // RSC DocumentCode
  version: number;
  status: string; // START_LIST | LIVE | INTERMEDIATE | UNCONFIRMED | UNOFFICIAL | OFFICIAL | PROVISIONAL
  discipline: string | null; // ARM | ARW | APM | APW
  phase: 'qual' | 'final' | null;
  eventName: string | null;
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

// ponytail: RSC layout guessed from the spec (SHO + gender letter at index 3); confirm against a real SiusRank dump.
export function disciplineOf(eventName?: string, gender?: string, rsc?: string): string | null {
  const s = `${eventName ?? ''} ${rsc ?? ''}`.toUpperCase().replace(/\s+/g, ' ');
  const kind = /AIR RIFLE|10MAR|AR10/.test(s) ? 'AR' : /AIR PISTOL|10MAP|AP10/.test(s) ? 'AP' : null;
  // Event name first ("…Women" / "…Men"): a wrong Gender attribute must not move women into a men's event.
  const named = /\bWOMEN\b/.test(s) ? 'W' : /\bMEN\b/.test(s) ? 'M' : null;
  const g = (gender ?? rsc?.[3] ?? '').toUpperCase();
  const sex = named ?? (g === 'M' ? 'M' : g === 'W' || g === 'F' ? 'W' : null);
  return kind && sex ? kind + sex : null;
}

function phaseOf(subEvent?: string, rsc?: string): LiveUnit['phase'] {
  const s = `${subEvent ?? ''} ${rsc ?? ''}`.toUpperCase();
  if (/QUAL/.test(s)) return 'qual';
  if (/FNL|FINAL/.test(s)) return 'final';
  return null;
}

function parseRow(r: XmlNode): LiveRow {
  const ers = kid(r, 'ExtendedResults')?.children ?? [];
  const er = (code: string) => ers.find((x) => x.attrs.Code === code);
  const series = ers
    .filter((x) => x.attrs.Code === 'STAGE')
    .flatMap((st) => st.children.filter((x) => x.attrs.Code === 'SERIES'))
    .sort((a, b) => Number(a.attrs.Pos) - Number(b.attrs.Pos))
    .map((x) => num(x.attrs.Value))
    .filter((v): v is number => v != null);

  const competitor = kid(r, 'Competitor');
  const athlete = kid(kid(competitor, 'Composition'), 'Athlete');
  const desc = kid(athlete, 'Description');
  const eue = (code: string) => kids(athlete, 'EventUnitEntry').find((x) => x.attrs.Code === code)?.attrs.Value;

  return {
    rank: num(r.attrs.Rank),
    sortOrder: num(r.attrs.SortOrder) ?? 0,
    bib: athlete?.attrs.Bib ?? eue('BIB') ?? null,
    firstName: desc?.attrs.GivenName ?? null,
    lastName: desc?.attrs.FamilyName ?? competitor?.attrs.Code ?? '',
    organisation: desc?.attrs.Organisation ?? competitor?.attrs.Organisation ?? null,
    birthYear: num(desc?.attrs.BirthDate?.slice(0, 4)),
    gender: desc?.attrs.Gender === 'M' || desc?.attrs.Gender === 'F' ? desc.attrs.Gender : null,
    firingPoint: eue('START_POS') ?? null,
    total: num(r.attrs.Result),
    inners: num(er('XS_NUM')?.attrs.Value),
    series,
    seriesNum: num(er('SERIE_NUM')?.attrs.Value),
    shotNum: num(er('SHOT_NUM')?.attrs.Value),
    qualMark: r.attrs.QualificationMark ?? null,
    irm: r.attrs.IRM ?? null,
    eliminated: er('ELIMINATED')?.attrs.Value === 'Y',
  };
}

/** Header of any ODF message (for logging non-result messages). */
export function odfHeader(xml: string): Record<string, string> | null {
  return kid(parseXml(xml), 'OdfBody')?.attrs ?? null;
}

/** Parse one DT_RESULT message; returns null for any other message type. */
export function parseResult(xml: string): LiveUnit | null {
  const body = kid(parseXml(xml), 'OdfBody');
  if (!body || body.attrs.DocumentType !== 'DT_RESULT') return null;
  const h = body.attrs;
  const comp = kid(body, 'Competition');
  const sport = kid(kid(comp, 'ExtendedInfos'), 'SportDescription')?.attrs;
  return {
    competitionCode: h.CompetitionCode ?? '',
    unitCode: h.DocumentCode ?? '',
    version: num(h.Version) ?? 0,
    status: h.ResultStatus ?? 'LIVE',
    discipline: disciplineOf(sport?.EventName, sport?.Gender, h.DocumentCode),
    phase: phaseOf(sport?.SubEventName, h.DocumentCode),
    eventName: sport?.EventName ?? null,
    generatedAt: h.Date && h.Time ? `${h.Date}T${h.Time}` : null,
    rows: kids(comp, 'Result')
      .map(parseRow)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

// Fake SiusRank ODF server: plays a 10m Air Rifle Men + 10m Air Pistol Men qualification
// and pushes a full DT_RESULT snapshot per unit on every tick, like SiusRank does on port 4100.
//
//   node src/mock.ts [--port 4100] [--interval 2] [--shooters 10]
//
// ponytail: TCP framing is a guess (one XML document + CRLF per message); fix once we have a real dump.
import net from 'node:net';
import { parseArgs } from 'node:util';

type Shooter = { bib: string; given: string; family: string; org: string; fp: string; shots: number[]; xs: number };
type Unit = { code: string; event: string; rifle: boolean; shooters: Shooter[]; version: number; status: string };

const SERIES = 6;
const SHOTS_PER_SERIES = 10;
const TOTAL_SHOTS = SERIES * SHOTS_PER_SERIES;

// Invented names — not real athletes.
const NAMES = [
  ['Marko', 'Testović'], ['Nikola', 'Probić'], ['Stefan', 'Mockić'], ['Luka', 'Lažnić'], ['Petar', 'Demić'],
  ['Jovan', 'Primerović'], ['Đorđe', 'Šablonić'], ['Ivan', 'Uzorković'], ['Miloš', 'Fiktivić'], ['Uroš', 'Simić-Sim'],
  ['Vuk', 'Ogledić'], ['Filip', 'Kopijević'],
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fmt = (tenths: number, rifle: boolean) => (rifle ? (tenths / 10).toFixed(1) : String(tenths));

// Shots are stored in tenths for rifle (decimal scoring) and whole rings for pistol.
function fire(rifle: boolean): { score: number; inner: boolean } {
  if (rifle) return { score: 100 + Math.round((Math.random() - 0.35) * 14), inner: false }; // ~9.5..10.9
  const r = Math.random();
  const score = r < 0.45 ? 10 : r < 0.85 ? 9 : r < 0.97 ? 8 : 7;
  return { score, inner: score === 10 && Math.random() < 0.45 };
}

const total = (s: Shooter) => s.shots.reduce((a, b) => a + b, 0);
const seriesOf = (s: Shooter) =>
  Array.from({ length: Math.ceil(s.shots.length / SHOTS_PER_SERIES) }, (_, i) =>
    s.shots.slice(i * SHOTS_PER_SERIES, (i + 1) * SHOTS_PER_SERIES).reduce((a, b) => a + b, 0),
  );

function ranked(u: Unit) {
  return [...u.shooters].sort((a, b) => total(b) - total(a) || b.xs - a.xs || a.bib.localeCompare(b.bib));
}

export function buildResultXml(u: Unit, now = new Date()): string {
  const started = u.status !== 'START_LIST';
  const finished = /UNOFFICIAL|OFFICIAL/.test(u.status);
  const rows = (started ? ranked(u) : u.shooters).map((s, i) => {
    const series = seriesOf(s);
    const er = started
      ? [
          `<ExtendedResult Type="ER" Code="STAGE" Pos="1" Value="${fmt(total(s), u.rifle)}">` +
            series.map((v, k) => `<Extension Code="SERIES" Pos="${k + 1}" Value="${fmt(v, u.rifle)}"/>`).join('') +
            `</ExtendedResult>`,
          u.rifle ? '' : `<ExtendedResult Type="ER" Code="XS_NUM" Value="${s.xs}"/>`,
          finished ? '' : `<ExtendedResult Type="ER" Code="SERIE_NUM" Value="${Math.min(series.length || 1, SERIES)}"/>`,
          finished ? '' : `<ExtendedResult Type="ER" Code="SHOT_NUM" Value="${s.shots.length}"/>`,
        ].join('')
      : '';
    const attrs = started
      ? `Rank="${i + 1}" Result="${fmt(total(s), u.rifle)}" ResultType="POINTS"` +
        (finished && i < 8 ? ' QualificationMark="Q"' : '')
      : '';
    return (
      `<Result ${attrs} SortOrder="${i + 1}" StartSortOrder="${u.shooters.indexOf(s) + 1}">` +
      (er ? `<ExtendedResults>${er}</ExtendedResults>` : '') +
      `<Competitor Code="${s.bib}" Type="A" Organisation="${s.org}"><Composition>` +
      `<Athlete Code="${s.bib}" Order="1" Bib="${s.bib}">` +
      `<Description GivenName="${esc(s.given)}" FamilyName="${esc(s.family)}" Gender="${/Women/.test(u.event) ? 'F' : 'M'}" BirthDate="${2000 + (Number(s.bib) % 10)}-05-01" Organisation="${s.org}"/>` +
      `<EventUnitEntry Type="EUE" Code="START_POS" Value="${s.fp}"/>` +
      `</Athlete></Composition></Competitor></Result>`
    );
  });
  const date = now.toISOString().slice(0, 10);
  const time = now.toISOString().slice(11, 23);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<OdfBody CompetitionCode="MOCK2026" DocumentCode="${u.code}" DocumentType="DT_RESULT" Version="${u.version}" ` +
    `ResultStatus="${u.status}" FeedFlag="T" Date="${date}" Time="${time}" LogicalDate="${date}" Source="SIUSMOCK">` +
    `<Competition Gen="SOG-2024" Sport="SOG-2024-SHO-3.3"><ExtendedInfos>` +
    `<SportDescription DisciplineName="Shooting" EventName="${u.event}" Gender="${/Women/.test(u.event) ? 'W' : 'M'}" SubEventName="Qualification"/>` +
    `<ExtendedInfo Type="UI" Code="TOTAL_SHOTS" Value="${TOTAL_SHOTS}"/>` +
    `</ExtendedInfos>${rows.join('')}</Competition></OdfBody>`
  );
}

export function newUnit(code: string, event: string, rifle: boolean, n: number, bibStart: number): Unit {
  const shooters = Array.from({ length: n }, (_, i) => {
    const [given, family] = NAMES[i % NAMES.length];
    return { bib: String(bibStart + i), given, family, org: 'SRB', fp: String(i + 1), shots: [], xs: 0 };
  });
  return { code, event, rifle, shooters, version: 1, status: 'START_LIST' };
}

/** One tick: every shooter fires one shot; advances status at the end. */
export function step(u: Unit) {
  u.version++;
  if (u.status === 'START_LIST') u.status = 'LIVE';
  else if (u.status === 'LIVE') {
    for (const s of u.shooters) {
      if (s.shots.length >= TOTAL_SHOTS) continue;
      const { score, inner } = fire(u.rifle);
      s.shots.push(score);
      if (inner) s.xs++;
    }
    if (u.shooters.every((s) => s.shots.length >= TOTAL_SHOTS)) u.status = 'UNOFFICIAL';
  } else if (u.status === 'UNOFFICIAL') u.status = 'OFFICIAL';
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '4100' },
      interval: { type: 'string', default: '2' },
      shooters: { type: 'string', default: '10' },
    },
  });
  const n = Number(values.shooters);
  let units: Unit[] = [];
  const reset = () => {
    units = [
      newUnit('SHOM10MAR-------------QUAL000100--', '10m Air Rifle Men', true, n, 101),
      newUnit('SHOM10MAP-------------QUAL000100--', '10m Air Pistol Men', false, n, 201),
    ];
  };
  reset();

  const clients = new Set<net.Socket>();
  const send = (xml: string) => {
    for (const c of clients) c.write(xml + '\r\n');
  };
  const server = net.createServer((sock) => {
    clients.add(sock);
    console.log(`client connected ${sock.remoteAddress}:${sock.remotePort} (${clients.size})`);
    for (const u of units) sock.write(buildResultXml(u) + '\r\n'); // current state on connect
    sock.on('close', () => clients.delete(sock));
    sock.on('error', () => clients.delete(sock));
  });
  server.listen(Number(values.port), '127.0.0.1', () =>
    console.log(`mock SiusRank ODF on 127.0.0.1:${values.port}, tick ${values.interval}s`),
  );

  setInterval(() => {
    if (units.every((u) => u.status === 'OFFICIAL')) reset();
    for (const u of units) {
      step(u);
      send(buildResultXml(u));
    }
    const u = units[0];
    console.log(`${u.status} shots ${u.shooters[0].shots.length}/${TOTAL_SHOTS}`);
  }, Number(values.interval) * 1000);
}

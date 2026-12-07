// Fake SiusRank ODF server: plays 10m Air Rifle Men, Air Pistol Men and Air Rifle Women U21 qualifications
// and pushes a full ranking per unit on every tick (dialect of real SiusRank exports).
//
//   node src/mock.ts [--port 4100] [--interval 2] [--shooters 10]
//
// ponytail: TCP framing is a guess (one XML document + CRLF per message); fix once we have a real dump.
import net from 'node:net';
import { parseArgs } from 'node:util';

type Shooter = { bib: string; given: string; family: string; org: string; fp: string; shots: number[]; xs: number };
type Unit = { code: string; event: string; group: string; rifle: boolean; shooters: Shooter[]; version: number; status: string };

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

// Same dialect as real SiusRank exports (see src/fixtures): DT_RT_CUMULATIVE_RESULT, constant DocumentCode,
// Version="1", the unit identified by ExtendedHeader (EventCode, ActivePhase, CurrentShooterGroup).
export function buildResultXml(u: Unit, now = new Date()): string {
  const started = u.status !== 'START_LIST';
  const finished = /UNOFFICIAL|OFFICIAL/.test(u.status);
  const rows = (started ? ranked(u) : u.shooters).map((s, i) => {
    const series = seriesOf(s);
    const er = started
      ? `<ExtendedResult Type="CER_SH" Code="SH_INNER_TENS" Value="${s.xs}" />` +
        `<ExtendedResult Type="CER_SH" Code="SH_GRANDTOTAL" Value="${fmt(total(s), u.rifle)}" />` +
        `<ExtendedResult Type="CER_SH" Pos="1" Code="SH_POSITION" Value="${fmt(total(s), u.rifle)}"><Extensions>` +
        `<Extension Type="CER_SH" Code="SH_SHOTCOUNT" Value="${s.shots.length}" />` +
        series.map((v, k) => `<Extension Type="CER_SH" Pos="${k + 1}" Code="SH_SECTOR" Value="${fmt(v, u.rifle)}" NumberOfPoints="0" />`).join('') +
        `</Extensions></ExtendedResult>`
      : '';
    const mark = finished ? ` QualificationMark="${i < 8 ? 'Q' : ''}"` : '';
    return (
      `<CumulativeResult Rank="${started ? i + 1 : ''}" ResultType="POINTS" Result="${started ? fmt(total(s), u.rifle) : ''}" SortOrder="${i + 1}"${mark} Remark="${2000 + (Number(s.bib) % 10)}">` +
      `<Competitor Code="" Bib="${s.bib}" Type="A" Organisation="${s.org}" NameDisplay="${esc(s.family.toUpperCase())} ${esc(s.given)}"><Composition>` +
      `<Athlete Bib="${s.bib}" Code="" Order="1" Prefix="" FamilyName="${esc(s.family.toUpperCase())}" GivenName="${esc(s.given)}">` +
      `<ExtendedDataItems CompetitionBibNumber="${s.bib}" BirthDay="1/1/0001" BirthDayValue="0001-01-01 00:00:00" Organisation="${s.org}" Gender="" />` +
      `<ExtendedResults><ExtendedResult Type="CER_SH" Code="SH_FP" Value="${s.fp}" />${er}</ExtendedResults>` +
      `</Athlete></Composition></Competitor></CumulativeResult>`
    );
  });
  const iso = now.toISOString();
  const status = u.status === 'OFFICIAL' ? 'OFFICIAL' : 'INTERIM';
  const progress = !started ? 'ReadyToStart' : finished ? 'Finished' : 'InCompetition';
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<OdfBody DocumentCode="SHW???999" DocumentType="DT_RT_CUMULATIVE_RESULT" FeedFlag="P" Date="${iso.slice(0, 10).replace(/-/g, '')}" ` +
    `Time="${iso.slice(11, 23).replace(/[:.]/g, '')}" Version="1" ResultStatus="${status}" Serial="1"><Competition Code="">` +
    `<ExtendedHeader EventCode="${u.code}" ShortName="${u.code}" EventUnitName="${u.event}" ActivePhase="Qualification" ` +
    `CurrentShooterGroup="${u.group}" Gender="${/WOMEN/.test(u.event) ? 'W' : 'M'}" ProductType="IndividualResults" ProgressStatusPhase="${progress}" />` +
    `<UnitInfos><UnitInfo Type="UI_SH" Code="SH_RELAY" Value="0" /></UnitInfos>` +
    `${rows.join('')}</Competition></OdfBody>`
  );
}

export function newUnit(code: string, event: string, rifle: boolean, n: number, bibStart: number, group = 'Regulars'): Unit {
  const shooters = Array.from({ length: n }, (_, i) => {
    const [given, family] = NAMES[i % NAMES.length];
    return { bib: String(bibStart + i), given, family, org: 'SRB', fp: String(i + 1), shots: [], xs: 0 };
  });
  return { code, event, group, rifle, shooters, version: 1, status: 'START_LIST' };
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
      newUnit('ARM', '10m AIR RIFLE MEN', true, n, 101),
      newUnit('APM', '10m AIR PISTOL MEN', false, n, 201),
      newUnit('ARW', '10m AIR RIFLE WOMEN', true, n, 301, 'U21'),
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

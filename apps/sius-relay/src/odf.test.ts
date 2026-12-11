import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildResultXml, newUnit, step } from './mock.ts';
import { disciplineOf, parseResult, splitOdf } from './odf.ts';

// Trimmed real SiusRank exports (Walther Youth Cup 2026); athletes replaced with invented ones.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('real SiusRank qualification ranking (OFFICIAL, age group, DNS)', () => {
  const u = parseResult(fixture('siusrank-arw-u21-qual-official.odf.xml'))!;
  assert.equal(u.unitCode, 'ARW|qual|U21');
  assert.equal(u.discipline, 'ARW');
  assert.equal(u.phase, 'qual');
  assert.equal(u.group, 'U21');
  assert.equal(u.status, 'OFFICIAL');
  assert.equal(u.eventName, '10m AIR RIFLE WOMEN');
  assert.ok(u.version > 0);
  const [a, b, dns] = u.rows;
  assert.deepEqual(
    { rank: a.rank, bib: a.bib, last: a.lastName, first: a.firstName, org: a.organisation, born: a.birthYear, total: a.total, inners: a.inners, shots: a.shotNum },
    { rank: 1, bib: '1901', last: 'TESTOVIC', first: 'Ana', org: 'SRB', born: 2007, total: 631.6, inners: 55, shots: 2 }, // fixture keeps 2 of 60 shots; SH_SHOTCOUNT (planned) stays 60
  );
  assert.equal(a.series.length, 6);
  assert.equal(Math.round(a.series.reduce((x, y) => x + y, 0) * 10) / 10, a.total);
  assert.equal(b.rank, 2);
  assert.deepEqual({ rank: dns.rank, total: dns.total, irm: dns.irm, born: dns.birthYear }, { rank: null, total: null, irm: 'DNS', born: 2007 });
});

test('real SiusRank interim ranking is LIVE', () => {
  const u = parseResult(fixture('siusrank-arm-u16-qual-interim.odf.xml'))!;
  assert.equal(u.unitCode, 'ARM|qual|U16');
  assert.equal(u.status, 'LIVE'); // INTERIM, still RelayBreak
  assert.equal(u.rows.length, 2);
});

test('real SiusRank final: final series, RuledOut = eliminated (not an IRM)', () => {
  // the individual list of a mixed final, read here as an individual event (the only individual final sample there is)
  const xml = fixture('siusrank-apmt-final-official.odf.xml');
  assert.equal(parseResult(xml), null); // as a mixed event: the team list is the one that counts
  const u = parseResult(xml.replace('10m AIR PISTOL MIXED TEAM', '10m AIR PISTOL WOMEN'))!;
  assert.equal(u.phase, 'final');
  const [win, out] = u.rows;
  assert.deepEqual(win.series, [48.5, 49.3, 51.8, 29.5, 29.5, 30.6]);
  assert.equal(win.total, 239.2);
  assert.equal(win.eliminated, false);
  assert.deepEqual({ rank: out.rank, eliminated: out.eliminated, irm: out.irm }, { rank: 5, eliminated: true, irm: null });
});

test('real SiusRank mixed team lists: teams with both members, qualification and final', () => {
  const q = parseResult(fixture('siusrank-apmt-team-qual-official.odf.xml'))!;
  assert.deepEqual([q.unitCode, q.discipline, q.rows.length], ['APMT|qual|Regulars', 'APMT', 4]); // DNS placeholder without members dropped
  const [ain, trb, , club] = q.rows;
  assert.equal(ain.bib, "AIN 1");
  assert.deepEqual([ain.rank, ain.total, ain.inners, ain.shotNum, ain.planned, ain.qualMark, ain.lastName], [1, 574, 10, 60, 60, 'Q', '']);
  assert.deepEqual(ain.series, [193, 192, 189]);
  assert.deepEqual(ain.members!.map((m) => [m.total, m.inners, m.series, m.shotNum]), [[290, 6, [97, 98, 95], 30], [284, 4, [96, 94, 94], 30]]);
  assert.deepEqual([trb.lastName, trb.members!.map((m) => m.organisation), club.lastName], ['TRB - Special Focus', ['ROU', 'BIH'], 'Pancevo 1813 1']);

  const f = parseResult(fixture('siusrank-apmt-team-final-official.odf.xml'))!;
  assert.deepEqual([f.unitCode, f.rows.map((r) => [r.rank, r.total, r.eliminated, r.irm])], ['APMT|final|Regulars', [[1, 476.3, false, null], [3, 395.4, true, null], [4, 335.4, true, null]]]);
  const [a, b] = f.rows[0].members!;
  assert.equal(a.total, 239.2);
  assert.deepEqual(a.series, [48.5, 49.3, 51.8, 29.5, 29.5, 30.6]);
  assert.equal(Math.round((a.total! + b.total!) * 10) / 10, 476.3);
});

test('skips start lists, team rankings and single-relay views; keeps empty rankings', () => {
  const doc = (type: string, header: string, info = '<UnitInfo Code="SH_RELAY" Value="0" />', rows = '<CumulativeResult Rank="1" SortOrder="1" />') =>
    `<OdfBody DocumentType="${type}" Date="20261128" Time="100000000"><Competition><ExtendedHeader EventCode="ARW" ActivePhase="Qualification" ` +
    `EventUnitName="10m AIR RIFLE WOMEN" ${header} /><UnitInfos>${info}</UnitInfos>${rows}</Competition></OdfBody>`;
  assert.ok(parseResult(doc('DT_RT_CUMULATIVE_RESULT', 'ProductType="IndividualResults"')));
  assert.equal(parseResult(doc('DT_START_LIST', 'ProductType="StartList"')), null);
  assert.equal(parseResult(doc('DT_RT_CUMULATIVE_RESULT', 'ProductType="TeamResults"')), null);
  assert.equal(parseResult(doc('DT_RT_CUMULATIVE_RESULT', 'ProductType="IndividualResults"', '<UnitInfo Code="SH_RELAY" Value="2" />')), null);
  assert.equal(parseResult(doc('DT_RT_CUMULATIVE_RESULT', 'ProductType="IndividualResults" RelayIndex="0"', '')), null);
  assert.deepEqual(parseResult(doc('DT_RT_CUMULATIVE_RESULT', 'ProductType="IndividualResults"', undefined, ''))?.rows, []); // empty list is a signal
  assert.equal(parseResult('<OdfBody DocumentType="DT_KA"/>'), null);
});

test('version follows the document time (SiusRank keeps Version="1")', () => {
  const at = (time: string, date = '20261128') =>
    parseResult(`<OdfBody DocumentType="DT_RT_CUMULATIVE_RESULT" Version="1" Date="${date}" Time="${time}"><Competition>` +
      `<ExtendedHeader ProductType="IndividualResults" /><CumulativeResult SortOrder="1" /></Competition></OdfBody>`)!.version;
  assert.ok(at('101501000') > at('101500999'));
  assert.ok(at('000000000', '20261129') > at('235959999'));
  assert.ok(at('235959999', '20901231') < 2 ** 31); // fits relay_snapshots.version (int4) until 2092
});

test('splits a chunked stream with junk between documents', () => {
  const doc = (v: number) => `<OdfBody DocumentType="DT_X" Version="${v}"><Competition/></OdfBody>`;
  const stream = `\x00\x00\x01\x2a${doc(1)}\r\n<?xml version="1.0"?>${doc(2)}<OdfBody DocumentType="DT_KA"/>${doc(3)}`;
  const got: string[] = [];
  let pending = '';
  for (let i = 0; i < stream.length; i += 7) {
    const { messages, rest } = splitOdf(pending + stream.slice(i, i + 7));
    got.push(...messages);
    pending = rest;
  }
  assert.deepEqual(got.map((m) => /Version="(\d)"/.exec(m)?.[1] ?? 'ka'), ['1', '2', 'ka', '3']);
});

test('discipline mapping', () => {
  assert.equal(disciplineOf('10m AIR RIFLE WOMEN', 'W'), 'ARW');
  assert.equal(disciplineOf('10m Air Pistol Men', 'M'), 'APM');
  assert.equal(disciplineOf('25m Pistol Women', 'W'), null);
  assert.equal(disciplineOf('10m AIR PISTOL MIXED TEAM', 'X'), 'APMT');
  assert.equal(disciplineOf('10m AIR RIFLE TEAM', 'M'), null);
  assert.equal(disciplineOf('10m Air Rifle Women', 'M'), 'ARW'); // event name beats a wrong Gender attribute
});

test('mock round-trips through the parser', () => {
  const u = newUnit('ARM', '10m AIR RIFLE MEN', true, 10, 101);
  assert.equal(parseResult(buildResultXml(u))!.status, 'LIVE');
  for (let i = 0; i < 70; i++) step(u);
  const p = parseResult(buildResultXml(u))!;
  assert.equal(p.status, 'OFFICIAL');
  assert.equal(p.discipline, 'ARM');
  assert.equal(p.unitCode, 'ARM|qual|Regulars');
  assert.equal(p.rows.length, 10);
  for (const r of p.rows) {
    assert.equal(r.series.length, 6);
    const sum = Math.round(r.series.reduce((a, b) => a + b, 0) * 10) / 10;
    assert.equal(sum, r.total);
  }
  assert.ok(p.rows.every((r, i) => i === 0 || p.rows[i - 1].total! >= r.total!));
  assert.equal(p.rows.filter((r) => r.qualMark === 'Q').length, 8);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildResultXml, newUnit, step } from './mock.ts';
import { disciplineOf, parseResult, splitOdf } from './odf.ts';

// Hand-written from the spec samples (SOG-2024-SHO-3.3, 2.3.3), independent of the mock.
const SPEC_AP = `<?xml version="1.0" encoding="UTF-8"?>
<OdfBody CompetitionCode="OG2024" DocumentCode="SHOM10MAP-------------QUAL000100--" DocumentType="DT_RESULT"
  Version="7" ResultStatus="LIVE" FeedFlag="P" Date="2024-07-28" Time="10:15:02.120">
 <Competition>
  <ExtendedInfos>
   <UnitDateTime StartDate="2024-07-28T09:30:00+02:00"/>
   <SportDescription DisciplineName="Shooting" EventName="10m Air Pistol Men" Gender="M" SubEventName="Qualification"/>
  </ExtendedInfos>
  <Result SortOrder="2" Rank="2" Result="575" ResultType="POINTS" StartSortOrder="4">
   <ExtendedResults>
    <ExtendedResult Type="ER" Code="STAGE" Pos="1" Value="575">
     <Extension Code="SERIES" Pos="2" Value="96"/>
     <Extension Code="SERIES" Pos="1" Value="97"/>
    </ExtendedResult>
    <ExtendedResult Type="ER" Code="XS_NUM" Value="12"/>
   </ExtendedResults>
   <Competitor Code="2" Type="A" Organisation="SRB"/>
  </Result>
  <Result SortOrder="1" Rank="1" Result="577" ResultType="POINTS" QualificationMark="Q" StartSortOrder="12">
   <ExtendedResults>
    <ExtendedResult Type="ER" Code="STAGE" Pos="1" Value="577">
     <Extension Code="SERIES" Pos="1" Value="98"/>
    </ExtendedResult>
    <ExtendedResult Type="ER" Code="XS_NUM" Value="18"/>
    <ExtendedResult Type="ER" Code="SHOT_NUM" Value="60"/>
   </ExtendedResults>
   <Competitor Code="1" Type="A" Organisation="SRB">
    <Composition><Athlete Code="1" Order="1" Bib="1042">
     <Description GivenName="Đorđe" FamilyName="O&apos;Brien &amp; Co" Gender="M" BirthDate="2004-03-09" Organisation="SRB"/>
     <EventUnitEntry Type="EUE" Code="START_POS" Value="17"/>
    </Athlete></Composition>
   </Competitor>
  </Result>
 </Competition>
</OdfBody>`;

test('parses spec-shaped DT_RESULT', () => {
  const u = parseResult(SPEC_AP)!;
  assert.equal(u.discipline, 'APM');
  assert.equal(u.phase, 'qual');
  assert.equal(u.status, 'LIVE');
  assert.equal(u.version, 7);
  assert.deepEqual(u.rows.map((r) => r.rank), [1, 2]); // sorted by SortOrder
  const [a, b] = u.rows;
  assert.equal(a.lastName, "O'Brien & Co");
  assert.equal(a.firstName, 'Đorđe');
  assert.equal(a.birthYear, 2004);
  assert.equal(a.gender, 'M');
  assert.equal(a.bib, '1042');
  assert.equal(a.firingPoint, '17');
  assert.equal(a.total, 577);
  assert.equal(a.inners, 18);
  assert.equal(a.shotNum, 60);
  assert.equal(a.qualMark, 'Q');
  assert.deepEqual(b.series, [97, 96]); // ordered by Pos
  assert.equal(b.lastName, '2'); // no Composition -> falls back to competitor code
});

test('ignores non-result messages', () => {
  assert.equal(parseResult('<OdfBody DocumentType="DT_KA"/>'), null);
});

test('splits a chunked stream with junk between documents', () => {
  const doc = (v: number) => `<OdfBody DocumentType="DT_RESULT" Version="${v}"><Competition/></OdfBody>`;
  const stream = `\x00\x00\x01\x2a${doc(1)}\r\n<?xml version="1.0"?>${doc(2)}<OdfBody DocumentType="DT_KA"/>${doc(3)}`;
  const got: string[] = [];
  let pending = '';
  for (let i = 0; i < stream.length; i += 7) {
    const { messages, rest } = splitOdf(pending + stream.slice(i, i + 7));
    got.push(...messages);
    pending = rest;
  }
  assert.equal(got.length, 4);
  assert.deepEqual(got.map((m) => parseResult(m)?.version ?? 'ka'), [1, 2, 'ka', 3]);
});

test('discipline mapping', () => {
  assert.equal(disciplineOf('10m Air Rifle Women', 'W'), 'ARW');
  assert.equal(disciplineOf(undefined, undefined, 'SHOM10MAR-------'), 'ARM');
  assert.equal(disciplineOf('25m Pistol Women', 'W'), null);
  assert.equal(disciplineOf('10m Air Rifle Mixed Team', 'X'), null);
  assert.equal(disciplineOf('10m Air Rifle Women', 'M'), 'ARW'); // event name beats a wrong Gender attribute
  assert.equal(disciplineOf('10m Air Pistol Men', 'W'), 'APM');
});

test('mock round-trips through the parser', () => {
  const u = newUnit('SHOM10MAR-------------QUAL000100--', '10m Air Rifle Men', true, 10, 101);
  assert.equal(parseResult(buildResultXml(u))!.status, 'START_LIST');
  for (let i = 0; i < 70; i++) step(u);
  const p = parseResult(buildResultXml(u))!;
  assert.equal(p.status, 'OFFICIAL');
  assert.equal(p.discipline, 'ARM');
  assert.equal(p.rows.length, 10);
  for (const r of p.rows) {
    assert.equal(r.series.length, 6);
    const sum = Math.round(r.series.reduce((a, b) => a + b, 0) * 10) / 10;
    assert.equal(sum, r.total);
  }
  assert.ok(p.rows.every((r, i) => i === 0 || p.rows[i - 1].total! >= r.total!));
  assert.equal(p.rows.filter((r) => r.qualMark === 'Q').length, 8);
});

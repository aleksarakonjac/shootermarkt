import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { laneRemarks, unknownLanes, parseLane } from './odf.ts';

// Real exerciseviewdata message (SiusRank 15.0.1, simulator replay of WYC 2026 ARW); athlete replaced with an invented one.
const lane = readFileSync(new URL('./fixtures/siusrank-arw-qual-lane.mqtt.json', import.meta.url), 'utf8');

test('real exerciseviewdata → live row (processed by SiusRank: total, series, inners, group rank)', () => {
  const l = parseLane(lane)!;
  assert.equal(l.key, 'ARW|qual');
  assert.equal(l.eventName, '10m AIR RIFLE WOMEN');
  const r = l.row;
  assert.deepEqual(
    { bib: r.bib, last: r.lastName, first: r.firstName, org: r.organisation, total: r.total, inners: r.inners, rank: r.rank, shots: r.shotNum, fp: r.firingPoint },
    { bib: '1901', last: 'TESTOVIC', first: 'Ana', org: 'SRB', total: 614, inners: 39, rank: 10, shots: 60, fp: '16' },
  );
  assert.deepEqual(r.series, [101.2, 102.9, 102.6, 102.9, 101.3, 103.1]);
});

test('sighters, empty bib, team events, finals and garbage are not results', () => {
  const d = JSON.parse(lane);
  const with_ = (patch: object) => JSON.stringify({ ...d, ...patch });
  const sighting = parseLane(with_({ IsSighting: true, ShootTotal: ['0.0'] }))!;
  assert.deepEqual({ total: sighting.row.total, shots: sighting.row.shotNum, rank: sighting.row.rank, series: sighting.row.series }, { total: null, shots: 0, rank: null, series: [] });
  assert.equal(parseLane(with_({ User: { ...d.User, MemberId: '' } })), null);
  assert.equal(parseLane(with_({ ShootName: '10m AIR RIFLE MIXED TEAM' }))?.key, 'ARMT|qual');
  assert.equal(parseLane(with_({ ShootName: '10m AIR RIFLE TEAM' })), null);
  assert.equal(parseLane(with_({ PracticeName: 'Final' })), null);
  assert.equal(parseLane('{"broken'), null);
  assert.equal(parseLane(with_({ ShotsInGroup: 5 })), null); // wrong shape must not throw
  assert.equal(parseLane(with_({ User: { ...d.User, MemberId: '9'.repeat(33) } })), null);
});

test('pistol total carries the inner tens ("275-  5x")', () => {
  const d = JSON.parse(lane);
  const r = parseLane(JSON.stringify({ ...d, ShootName: '10m AIR PISTOL WOMEN', ShootTotal: ['275-  5x'], GroupTotals: [['93'], ['96'], ['86']], NrOfInnerTens: 5 }))!.row;
  assert.deepEqual([r.total, r.inners, r.series], [275, 5, [93, 96, 86]]);
});

test('domestic event names: Serbian, bare code, no men/women; an unknown one is reported', () => {
  const lane = (ShootName: string, PracticeName = 'Qualification') => JSON.stringify({ ShootName, PracticeName, ExerciseId: 'x', User: { MemberId: '1', Name: 'A' } });
  for (const [name, key] of [['10m Air Pistol', 'APM|qual'], ['air pistol Opsta', 'APM|qual'], ['Pistolj opsta', 'APM|qual'], ['Vazdušni pištolj', 'APM|qual'], ['Vazdušna puška žene', 'ARW|qual'], ['APW', 'APW|qual'], ['10m Air Rifle Women', 'ARW|qual'], ['10m Air Rifle Men Junior', 'ARM|qual']])
    assert.equal(parseLane(lane(name))?.key, key);
  assert.equal(parseLane(lane('50m Rifle 3 Positions')), null);
  assert.deepEqual(unknownLanes([lane('Skeet'), lane('APM'), lane('APM', 'Final'), 'x']), ['„Skeet“ / „Qualification“']);
});

test('a status the operator set travels as irm, also without shots', () => {
  const d = JSON.parse(lane);
  const dns = parseLane(JSON.stringify({ ...d, DisplayTotalString: 'DNS', ShotsInGroup: [], SelectedShot: null }))!;
  assert.equal(dns.row.irm, 'DNS');
  assert.equal(parseLane(lane)!.row.irm, null);
  assert.deepEqual(laneRemarks([lane]), []);
  assert.match(laneRemarks([JSON.stringify({ ...d, Comment: 'DNF' })])[0], /DNF/);
});

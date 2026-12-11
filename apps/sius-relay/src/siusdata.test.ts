import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSdLane } from './siusdata.ts';

// Lane 1 as the SiusData simulator sent it (2026-12-11): one sighter, switch to match, three match shots.
const SIM = [
  '_NAME;0;1;0;101;Shooter 0',
  '_PRCH;0;1;0;60;0;23:51:55.06;0;0;1;0;0;0;0;0;0;0;0;0;0;0;0;0;0;0;2980745371',
  '_GRPH;0;1;0;60;1;23:51:55.06;8;0;0;0;0;0;61;2980745371',
  '_SHOT;0;1;0;60;2;23:51:55.06;3;1;32;10;100;0;1;0.00000000;0.00237500;900;0;0;655.35;1055078;65535;0;0',
  '_SUBT;0;1;0;60;3;23:52:05.03;7;0;0;0;2980752503',
  '_GRPH;0;1;0;60;4;23:52:06.23;8;0;1;1;0;0;61;2980752503',
  '_SHOT;0;1;0;60;5;23:52:06.23;3;1;0;9;99;0;1;-0.00262500;0.00000000;900;0;0;655.35;1059078;65535;0;0',
  '_SHOT;0;1;0;60;6;23:52:07.45;3;1;0;9;97;0;2;0.00312500;0.00000000;900;0;0;655.35;1063078;65535;0;0',
  '_SHOT;0;1;0;60;7;23:52:08.66;3;1;512;10;103;0;3;0.00000000;0.00162500;900;0;0;655.35;1067078;65535;0;0',
].join('\n');

test('match shots only, numbered, rifle from hit positions', () => {
  const l = parseSdLane(SIM)!;
  assert.equal(l.bib, '101');
  assert.equal(l.lane, '1');
  assert.deepEqual(l.shots.map((s) => [s.n, s.s, s.w, s.i]), [[1, 9.9, 9, false], [2, 9.7, 9, false], [3, 10.3, 10, true]]);
  assert.equal(l.shots[0].x, -2.62);
  assert.equal(l.target, 'rifle');
});

test('no start number, cross shots and a new shooter', () => {
  assert.equal(parseSdLane(SIM.replace('_NAME;0;1;0;101;', '_NAME;0;1;0;0;')), null);
  const cross = parseSdLane(SIM.replace(';23:52:07.45;3;', ';23:52:07.45;10;'))!;
  assert.equal(cross.shots.length, 2);
  const next = parseSdLane(`${SIM}\n_NAME;0;1;0;102;B\n_SHOT;0;1;0;60;9;t;3;1;0;8;85;0;1;0.0192;0;900`)!;
  assert.deepEqual([next.bib, next.shots.length, next.shots[0].s, next.target], ['102', 1, 8.5, 'pistol']);
});

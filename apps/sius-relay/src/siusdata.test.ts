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

test('real SIUS lane (2026-12-12): bib in the 4th field, sighters (flag 32) dropped, match shots after _GRPH ...;1', () => {
  const real = [
    '_NAME;37;38;51999;0;TEST A.',
    '_GRPH;37;38;51999;60;3;09:01:58.30;8;0;0;0;0;0;60;1',
    '_SHOT;37;38;51999;60;4;09:01:59.15;3;1;32;7;73;0;1;-0.00091843;0.02947878',
    '_SHOT;37;38;51999;60;8;09:04:02.95;3;1;544;10;105;0;5;0.00303002;-0.00234559',
    '_SUBT;37;38;51999;60;22;09:15:14.59;7;0;0;0;2',
    '_GRPH;37;38;51999;60;23;09:19:59.16;8;0;1;1;0;0;60;3',
    '_SHOT;37;38;51999;60;24;09:20:02.57;3;1;0;9;94;0;1;0.01214339;0.00199974',
    '_SHOT;37;38;51999;60;31;09:27:16.66;3;1;512;10;105;0;8;0.00281486;0.00193346',
    '_SUBT;37;38;51999;60;34;09:29:44.39;7;0;85;906;4',
    '_GRPH;37;38;51999;60;35;09:31:14.67;8;0;2;1;0;0;60;5',
    '_SHOT;37;38;51999;60;36;09:31:15.54;3;1;0;9;96;0;11;0.00827489;0.00704718',
  ].join('\n');
  const l = parseSdLane(real)!;
  assert.equal(l.bib, '51999');
  assert.deepEqual(l.shots.map((s) => [s.s, s.i]), [[9.4, false], [10.5, true], [9.6, false]]); // series 2 (_GRPH group 2) counts
});


test('real SIUS rifle lane (2026-12-12): decimal value in tenths in f[10], f[11] is 0', () => {
  const real = [
    '_NAME;39;40;51998;0;TEST R.',
    '_GRPH;39;40;51998;60;15;13:24:23.32;8;0;2;1;0;0;61;2048537330',
    '_SHOT;39;40;51998;60;55;13:59:07.02;3;31;512;105;0;0;44;-0.00051743;-0.00105952;900;0;0;655.35;2048745645;61;449;0',
    '_SHOT;39;40;51998;60;58;14:01:50.52;3;31;0;98;0;0;47;-0.00444350;0.00147843;900;0;0;655.35;2048761943;61;449;0',
  ].join('\n');
  const l = parseSdLane(real)!;
  assert.deepEqual(l.shots.map((s) => [s.s, s.w, s.i]), [[10.5, 10, true], [9.8, 9, false]]);
  assert.equal(l.target, 'rifle');
});

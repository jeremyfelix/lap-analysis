'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, BUGATTI } = require('./make-ibt.js');

const L = 1000;
/* a lap of 1000 m at 36 km/h, a sample every metre from 20 m before the line to 20 m past it; edit changes its samples */
function lap(over, edit) {
  const d = [], t = [], speed = [], mat = [];
  for (let m = -20; m <= L + 20; m++) { d.push(m); t.push(m / 10); speed.push(10); mat.push(1); }
  const out = Object.assign({ num: 1, n0: 20, n1: L + 20, flags: { pit: false, stop: false, reset: false, invalid: false }, incidents: [], cond: { wetness: 1 }, s: { d, t, speed, mat } }, over);
  if (edit) edit(out.s, (m) => m + 20);
  return out;
}
const flags = (on) => Object.assign({ pit: false, stop: false, reset: false, invalid: false }, on);
const clean = (l, a = 300, b = 500, before, after) => A.cleanThrough(l, a, b, L, before, after);

test('a lap without a fault is clean through any stretch', () => {
  assert.ok(clean(lap()));
  assert.ok(clean(lap(), 0, L));
});

test('an invalid lap never is', () => assert.ok(!clean(lap({ flags: flags({ invalid: true }) }))));

test('an incident spoils the stretch and 50 m either side of it', () => {
  const at = (d) => clean(lap({ incidents: [{ d }] }));
  assert.deepEqual([249, 250, 300, 400, 500, 550, 551].map(at), [true, false, false, false, false, false, true]);
});

test('the margin wraps at the start/finish line', () => {
  const at = (d, a, b) => clean(lap({ incidents: [{ d }] }), a, b);
  assert.ok(!at(980, 10, 200), 'just before the line, within 50 m of a stretch that starts after it');
  assert.ok(at(959, 10, 200));
  assert.ok(!at(20, 800, 990), 'and the other way');
  assert.ok(at(41, 800, 990));
});

test('a stretch that runs on past the line also counts the incidents of the lap before, or after', () => {
  const l = lap(), hit = (d) => lap({ incidents: [{ d }] });
  assert.ok(clean(l, -10, 100));
  assert.ok(!clean(l, -10, 100, hit(990)));
  assert.ok(clean(l, -10, 100, hit(900)) && clean(l, -10, 100, hit(5)), 'not what happened elsewhere on it');
  assert.ok(!clean(l, 900, 1010, null, hit(30)));
});

test('under 20 km/h in the stretch spoils it; elsewhere it doesn’t, whatever the lap’s flag says', () => {
  const l = lap({ flags: flags({ stop: true }) }, (s, i) => { s.speed[i(700)] = 5; });
  assert.ok(clean(l));
  assert.ok(!clean(l, 650, 750) && !clean(l, 700, 800));
});

test('a lap with a pit visit is judged by where its samples were on the pit road', () => {
  const visit = (s, i) => { for (let m = 0; m <= 100; m++) s.mat[i(m)] = -1; };
  const l = lap({ flags: flags({ pit: true }) }, visit);
  assert.ok(clean(l));
  assert.ok(!clean(l, 50, 200));
  const without = lap({ flags: flags({ pit: true }) });
  delete without.s.mat;
  assert.ok(!clean(without), 'no surface under the car: it can’t say');
  assert.ok(!clean(lap({ flags: flags({ pit: true }) })), 'nor where no sample shows the visit');
});

test('a lap with a reset is judged by where the samples show it', () => {
  const reset = flags({ reset: true });
  const forwards = lap({ flags: reset }, (s, i) => { for (let k = i(700); k < s.d.length; k++) s.d[k] += 60; });
  assert.ok(clean(forwards) && !clean(forwards, 650, 750), 'a jump in distance');
  const back = lap({ flags: reset }, (s, i) => { for (let k = i(700); k < i(760); k++) s.d[k] = 700; });
  assert.ok(clean(back) && !clean(back, 650, 750), 'ground driven again');
  const gap = lap({ flags: reset }, (s, i) => { for (let k = i(700); k < s.d.length; k++) s.t[k] += 5; });
  assert.ok(clean(gap) && !clean(gap, 650, 750), 'a gap in the recording');
  assert.ok(!clean(lap({ flags: reset })), 'nothing shows it');
});

test('laps stored by an older version are left out, without failing', () => {
  const old = lap({ flags: { pit: false, stop: false, reset: false } });
  assert.equal(clean(old), false);
  for (const gone of ['s', 'flags', 'incidents']) { const l = lap(); delete l[gone]; assert.equal(clean(l), false, gone); }
  const all = A.cleanLaps([{ lap: old, session: 1, ticked: true }, { lap: old, session: 1, ticked: false }], 300, 500, L, false);
  assert.deepEqual(all.map((x) => x.ticked), [true], 'but a ticked one is listed');
});

test('ticked laps are always listed, and wet and dry never mix', () => {
  const of = (num, over, ticked) => ({ lap: lap(Object.assign({ num }, over)), session: 1, ticked });
  const laps = [of(1, { flags: flags({ invalid: true }), incidents: [{ d: 400 }] }, true), of(2, {}, false), of(3, { cond: { wetness: 5 } }, false), of(4, { cond: { wetness: 5 } }, true), of(5, { incidents: [{ d: 400 }] }, false)];
  assert.deepEqual(A.cleanLaps(laps, 300, 500, L, false).map((x) => x.lap.num), [1, 2]);
  assert.deepEqual(A.cleanLaps(laps, 300, 500, L, true).map((x) => x.lap.num), [3, 4]);
  /* the laps either side are those of the same session, numbered next to it */
  const line = (session, num) => [{ lap: lap({ num: 1, incidents: [{ d: 990 }] }), session: 1, ticked: false }, { lap: lap({ num }), session, ticked: false }];
  assert.equal(A.cleanLaps(line(1, 2), -10, 100, L, false).length, 0);
  assert.equal(A.cleanLaps(line(1, 3), -10, 100, L, false).length, 1);
  assert.equal(A.cleanLaps(line(2, 2), -10, 100, L, false).length, 1);
});

test('recorded pit visits and stops are found in real samples', async () => {
  const s = await parse(new Blob([makeIbt(BUGATTI, { laps: 3, surface: {}, mutate: (row, { lap: n, s: at, L: len }) => {
    const m = at - n * len;
    if (n === 1 && m > 100 && m < 200) row.OnPitRoad = 1;
    if (n === 2 && m > 2000 && m < 2003) row.Speed = 3;
  } }).buffer]));
  const len = s.track.lengthM, [, pit, stop] = s.laps;
  assert.ok(pit.flags.pit && stop.flags.stop);
  assert.ok(A.cleanThrough(pit, 1000, 1500, len) && !A.cleanThrough(pit, 150, 600, len));
  assert.ok(A.cleanThrough(stop, 1000, 1500, len) && !A.cleanThrough(stop, 1900, 2100, len));
});

test('a guest’s figures are those the same lap has when ticked, and the result is left as it was', async () => {
  const s = await parse(new Blob([makeIbt(BUGATTI, { laps: 4, accel: true, pace: [0.98, 0.99, 0.97, 1], mutate: (row, { s: at, L: len }) => { if (at >= 3 * len + 1000) row.PlayerCarMyIncidentCount = 4; } }).buffer]));
  const len = s.track.lengthM, fs = s.fs, profile = A.trackProfile({ name: 'lemans bugatti', config: '' }, len);
  const laps = s.laps.map((l, i) => ({ id: String(i), lap: l, prep: A.prepare(l, len), time: l.official, flags: [], incidents: l.incidents }));
  const run = (which) => A.analyze({ laps: which, refId: '0', L: len, fs, profile: JSON.parse(JSON.stringify(profile)) });
  const full = run(laps);
  for (let g = 1; g < laps.length; g++) {
    const without = run(laps.filter((l, i) => i !== g)), before = JSON.stringify(without);
    assert.deepStrictEqual(A.guestMetrics(without, laps[g].prep, fs), full.perLap[String(g)]);
    assert.equal(JSON.stringify(without), before);
    assert.equal(without.perLap[String(g)], undefined);
  }
});

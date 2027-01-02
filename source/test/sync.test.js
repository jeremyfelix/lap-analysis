'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const S = require('../src/sync.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

const near = (a, b, within = 1e-6) => assert.ok(Math.abs(a - b) <= within, a + ' is not ' + b);
/* share: how much of the recording there is, as when it stops in the middle of a lap */
const read = (opts, share = 1) => {
  const made = makeIbt(TRACKS.oval, opts);
  return parse(new Blob([made.buffer.subarray(0, made.bufOff + made.bufLen * Math.floor(made.records * share))]));
};

/* ---------- what the parser stores ---------- */
test('each lap says when it began, on the recording\'s clock and by SessionTime', async () => {
  const s = await read({ laps: 3, from: -900, pace: [1, 0.98, 0.99], mutate: (row) => { row.SessionNum = 2; } }, 0.85);
  const [one, two] = s.laps;
  near(two.clock - one.clock, one.computed, 1e-9);
  near(two.sessionTime - one.sessionTime, one.computed, 1e-6);
  /* the made file's times start at 100 */
  assert.ok(one.clock > 100 && one.clock < 140);
  assert.equal(one.sessionNum, 2);
  assert.equal(s.partials.length, 2);
  for (const p of s.partials) assert.ok(Number.isFinite(p.clock) && Number.isFinite(p.sessionTime) && p.sessionNum === 2);
  /* the run after the last line crossing reads 0 where it crosses, which is where the last lap ended */
  const after = s.partials.find((p) => p.from === 0), last = s.laps[s.laps.length - 1];
  near(after.clock, last.clock + last.computed, 1e-9);
});

test('sessionTime is the sim\'s own, before the clock is steadied; no SessionNum gives null', async () => {
  /* SessionTime runs a sample late for a while round the second crossing, as it does now and then */
  const plain = await read({ laps: 3 });
  const slipped = await read({ laps: 3, mutate: (row) => { if (row.SessionTime > plain.laps[1].clock - 2 && row.SessionTime < plain.laps[1].clock + 2) row.SessionTime += 1 / 60; } });
  near(slipped.laps[1].clock, plain.laps[1].clock, 1e-6);
  near(slipped.laps[1].sessionTime, plain.laps[1].sessionTime + 1 / 60, 1e-6);
  assert.equal((await read({ laps: 2, omit: ['SessionNum'] })).laps[0].sessionNum, null);
});

test('subSession is read from the header, and is empty without one', async () => {
  const with_ = await read({ laps: 2, subSession: 77 });
  assert.equal(with_.subSession, '77');
  assert.equal((await read({ laps: 2 })).subSession, '');
});

/* ---------- the pure functions ---------- */
/* a lap at a steady speed, over from..to of a 1000 m lap */
const flat = (speed, from = 0, to = 1000) => {
  const D = [], t = [];
  for (let d = 0; d <= 1000; d++) { D.push(d); t.push(d < from || d > to ? NaN : d / speed); }
  return { D, grid: { t } };
};

test('the key keeps session numbers apart', () => {
  assert.notEqual(S.keyOf('a', 0), S.keyOf('a', 1));
  assert.equal(S.keyOf('a', null), 'a#null');
});

test('time at a place and place at a time, over what a lap covers', () => {
  const P = flat(50), Q = flat(50, 200, 600);
  near(S.timeAt(P, 12.5), 0.25);
  near(S.placeAt(P, 0.25), 12.5);
  assert.ok(Number.isNaN(S.timeAt(Q, 199)) && Number.isNaN(S.timeAt(Q, 601)) && Number.isNaN(S.timeAt(P, NaN)));
  near(S.timeAt(Q, 600), 12);
  assert.deepEqual(S.placeSpan(Q), [200, 600]);
  assert.deepEqual([S.placeAt(Q, -5), S.placeAt(Q, 4), S.placeAt(Q, 99), S.placeAt(Q, NaN)], [200, 200, 600, 200]);
  /* standing still for a while: never NaN, never backwards */
  const still = { D: [0, 1, 2, 3], grid: { t: [0, 1, 1, 2] } };
  let was = 0;
  for (let x = 0; x <= 2.2; x += 0.05) { const p = S.placeAt(still, x); assert.ok(p >= was); was = p; }
});

test('the source: one that shows the whole lap, else the most of it, the latest on a tie', () => {
  const src = (file, offset, duration, key = 'k') => ({ key, file, offset, duration });
  /* the lap runs from clock 100 for 20 s: a video at offset -90 shows it from 10 s to 30 s */
  const pick = (list) => { const s = S.chooseSource(list, 'k', 100, [0, 20]); return s && s.file; };
  assert.equal(pick([]), null);
  assert.equal(pick([src('other', -90, 60, 'x')]), null);
  assert.equal(pick([src('before', -130, 60), src('after', -40, 60)]), null);
  assert.equal(pick([src('whole', -90, 60), src('half', -90, 20)]), 'whole');
  assert.equal(pick([src('one', -90, 60), src('two', -80, 60)]), 'two');
  assert.equal(pick([src('half', -90, 20), src('less', -90, 15)]), 'half');
  assert.equal(pick([src('half', -90, 20), src('same', -110, 20)]), 'same');
  /* unknown length: it goes on as far as anyone can tell */
  assert.equal(pick([src('whole', -90, 60), src('unknown', -95, null)]), 'unknown');
  assert.equal(pick([src('unset', null, 60)]), null);
});

test('a stretch: by time until the slower lap ends it, level on track until A does', () => {
  const A1 = flat(50), B = flat(40);
  const time = S.stretchPlay(A1, B, 100, 300, 'time'), place = S.stretchPlay(A1, B, 100, 300, 'place');
  near(time.seconds, 5); near(place.seconds, 4);
  assert.equal(time.from, 100);
  /* the quicker lap first: by time it still lasts as long as the slower */
  near(S.stretchPlay(B, A1, 100, 300, 'time').seconds, 5);
  near(S.stretchPlay(B, A1, 100, 300, 'place').seconds, 5);
});

test('with an incomplete lap only what it covers, from the first place both do', () => {
  const full = flat(50), part = flat(40, 200, 600);
  const time = S.stretchPlay(full, part, 100, 900, 'time');
  assert.deepEqual([time.from, time.toA, time.toB], [200, 900, 600]);
  near(time.seconds, 14);
  const place = S.stretchPlay(full, part, 100, 900, 'place');
  assert.deepEqual([place.from, place.toA, place.toB], [200, 600, 600]);
  near(place.seconds, 8);
  assert.equal(S.stretchPlay(full, part, 700, 900, 'time'), null);
  assert.equal(S.stretchPlay(full, part, 0, 200, 'place'), null);
});

test('where both are: by time they start together and the times run on', () => {
  const A1 = flat(50), B = flat(40), play = S.stretchPlay(A1, B, 100, 300, 'time');
  const start = S.positions(A1, B, play, 0);
  assert.deepEqual([start.tA, start.tB, start.pA, start.pB], [2, 2.5, 100, 100]);
  const at = S.positions(A1, B, play, 2);
  assert.deepEqual([at.tA, at.tB, at.pA, at.pB], [4, 4.5, 200, 180]);
  const end = S.positions(A1, B, play, 5);
  /* A's picture goes on past the end of the stretch; its place is held there */
  assert.deepEqual([end.tA, end.pA, end.pB], [7, 300, 300]);
});

test('where both are: level on track B is shown at A\'s place, with the rate of its time', () => {
  const A1 = flat(50), B = flat(40), play = S.stretchPlay(A1, B, 100, 300, 'place');
  const at = S.positions(A1, B, play, 2);
  assert.deepEqual([at.tA, at.tB, at.pA, at.pB], [4, 5, 200, 200]);
  near(at.rateB, 1.25);
  /* within 0.25 and 4, and 1 where it can't be told */
  near(S.rateAt(flat(100), flat(10), 5), 4);
  near(S.rateAt(flat(10), flat(100), 5), 0.25);
  near(S.rateAt(A1, B, 0), 1.25);
  /* a click: the time into the stretch at which A is there */
  near(S.tauAt(A1, play, 200), 2);
  near(S.tauAt(A1, play, 0), 0);
  near(S.tauAt(A1, play, 999), 4);
});

test('the gap is measured where the lap behind is', () => {
  const A1 = flat(50), B = flat(40), play = S.stretchPlay(A1, B, 100, 300, 'time');
  const gap = (tau) => S.gapAt(A1, B, play, S.positions(A1, B, play, tau));
  assert.deepEqual(gap(0), { time: 0, metres: 0 });
  /* after 2 s B is at 180 m, which took it 2 s and A 1.6 s */
  near(gap(2).time, 0.4); near(gap(2).metres, 20);
  /* both done: the difference of their times for the stretch */
  near(gap(5).time, 1); near(gap(5).metres, 0);
  /* B in front */
  const back = S.gapAt(B, A1, play, S.positions(B, A1, play, 2));
  near(back.time, -0.4); near(back.metres, -20);
  const level = S.stretchPlay(A1, B, 100, 300, 'place');
  near(S.gapAt(A1, B, level, S.positions(A1, B, level, 2)).time, 0.5);
});

test('real laps: places and times agree with the analysis', async () => {
  const s = await read({ laps: 3, pace: [1, 0.97, 0.99] });
  const L = s.track.lengthM, [P, Q] = s.laps.map((l) => A.prepare(l, L));
  near(S.timeAt(P, L), s.laps[0].computed);
  near(S.timeAt(P, 500), P.time(500));
  for (const at of [0, 1, 333.5, 1200, L]) near(S.placeAt(P, S.timeAt(P, at)), at, 1e-6);
  const play = S.stretchPlay(P, Q, 400, 900, 'time');
  near(play.seconds, Q.time(900) - Q.time(400));
});

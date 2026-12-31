'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, DATA_VERSION } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

const read = (opts) => parse(new Blob([makeIbt(TRACKS.oval, Object.assign({ laps: 3 }, opts)).buffer]));
const lap = (official, wetness, more) => Object.assign({ official, flags: {}, incidents: [], cond: { wetness } }, more);
const names = (flags) => flags.map((f) => f.flags.join());

test('the parser stores wetness, rain and the tyre compound', async () => {
  const wet = await read({ wet: 5 });
  assert.equal(wet.dataVersion, 4);
  for (const l of [...wet.laps, ...wet.partials]) {
    assert.equal(l.cond.wetness, 5);
    assert.ok(Math.abs(l.cond.rain - 0.17) < 1e-6);
    assert.equal(l.cond.tyres, 'Wet');
  }
  const dry = await read({ wet: 1 });
  assert.deepEqual([dry.laps[0].cond.wetness, dry.laps[0].cond.rain, dry.laps[0].cond.tyres], [1, 0, 'Hard']);
  assert.ok(A.isWetSession(wet) && !A.isWetSession(dry));
});

test('unknown samples are left out; without the channels all three are null', async () => {
  const none = await read({});
  assert.deepEqual([none.laps[0].cond.wetness, none.laps[0].cond.rain, none.laps[0].cond.tyres], [null, null, null]);
  assert.ok(!A.isWetSession(none));
  const unknown = await read({ wet: 0 });
  assert.equal(unknown.laps[0].cond.wetness, null);
  /* every other sample unknown: the mean is of the rest */
  const half = await read({ wet: 4, mutate: (row, { i }) => { if (i % 2) row.TrackWetness = 0; } });
  assert.equal(half.laps[0].cond.wetness, 4);
});

test('wet from very lightly wet up; names by rounding', () => {
  assert.deepEqual([2.9, 3, 7, null, undefined].map((w) => A.isWetLap(lap(1, w))), [false, true, true, false, false]);
  assert.equal(A.wetnessName(1), 'dry');
  assert.equal(A.wetnessName(2.4), 'mostly dry');
  assert.equal(A.wetnessName(4.6), 'moderately wet');
  assert.equal(A.wetnessName(7), 'extremely wet');
});

test('a session goes by the majority of its laps, or of its incomplete ones; a tie is dry', () => {
  const session = (laps, partials) => ({ laps: laps.map((w) => lap(60, w)), partials: partials && partials.map((w) => lap(null, w)) });
  assert.ok(A.isWetSession(session([5, 5, 1])));
  assert.ok(!A.isWetSession(session([5, 1])));
  assert.ok(!A.isWetSession(session([1], [5, 5, 5])));
  assert.ok(A.isWetSession(session([], [5])));
  assert.ok(!A.isWetSession(session([], [5, 1])));
  assert.ok(!A.isWetSession(session([])));
});

test('a lap in the other condition is flagged so, and is neither best nor slow', () => {
  const laps = [lap(60, 1), lap(61, 1), lap(70, 5), lap(50, 5), lap(66, 1)];
  const dry = A.flagLaps(laps, false, false);
  assert.deepEqual(names(dry), ['', '', 'wet', 'wet', 'slow']);
  assert.deepEqual(dry.map((f) => f.defaultSelected), [true, true, false, false, false]);
  assert.deepEqual(names(A.flagLaps(laps, false, true)), ['dry', 'dry', 'slow', '', 'dry']);
  /* an incident lap in the other condition never starts ticked */
  const hit = [lap(60, 1), lap(60, 5, { incidents: [{ d: 1 }] })];
  assert.deepEqual(A.flagLaps(hit, true, false)[1], { flags: ['incident', 'wet'], defaultSelected: false });
  /* without the group's condition, as before */
  assert.deepEqual(names(A.flagLaps(laps, false)), ['slow', 'slow', 'slow', '', 'slow']);
});

test('in their own group wet laps far off the dry pace are not slow', async () => {
  const dry = await read({ wet: 1 }), wet = await read({ wet: 5, pace: [0.85] });
  const best = Math.min(...dry.laps.map((l) => l.official));
  assert.ok(wet.laps.every((l) => l.official > best * 1.07));
  assert.ok(A.flagLaps(wet.laps, false, true).every((f) => f.defaultSelected && !f.flags.length));
  assert.ok(A.flagLaps(dry.laps.concat(wet.laps), false).slice(dry.laps.length).every((f) => f.flags.includes('slow')));
});

test('a mixed session: the wet laps are flagged wet', async () => {
  const mixed = await read({ laps: 4, wet: (n) => (n === 1 ? 5 : 1) });
  assert.ok(!A.isWetSession(mixed));
  const flags = names(A.flagLaps(mixed.laps, false, false));
  assert.equal(flags.filter((f) => f === 'wet').length, 1);
});

test('missing only where never looked for: a file without the channel is not missing it', async () => {
  const none = await read({});
  assert.ok(!A.missingData(none).includes('wet or dry track'));
  const old = Object.assign({}, none, { dataVersion: 3, laps: none.laps.map((l) => Object.assign({}, l, { cond: { fuelStart: l.cond.fuelStart } })), partials: [] });
  assert.ok(A.isStale(old, DATA_VERSION) && A.missingData(old).includes('wet or dry track'));
});

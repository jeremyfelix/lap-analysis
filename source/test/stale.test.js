'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, DATA_VERSION } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

/* as versions before the number stored it */
const without = (s, ...what) => {
  const laps = (list) => list.map((l) => {
    const lap = what.includes('surface') ? Object.assign({}, l, { s: Object.assign({}, l.s, { mat: null, kerb: null }) }) : Object.assign({}, l);
    if (what.includes('clock')) { delete lap.clock; delete lap.sessionTime; delete lap.sessionNum; }
    return lap;
  });
  const out = Object.assign({}, s, { laps: laps(s.laps), partials: what.includes('partials') ? undefined : laps(s.partials) });
  delete out.dataVersion;
  if (what.includes('origin')) delete out.origin;
  return out;
};

test('a parsed session carries the data version; staleness goes by it alone', async () => {
  const bare = await parse(new Blob([makeIbt(TRACKS.oval, { laps: 2 }).buffer]));
  assert.equal(bare.dataVersion, DATA_VERSION);
  /* no surface in the file: without it, but not stale */
  assert.ok(!A.isStale(bare, DATA_VERSION) && A.missingData(bare).includes('track edges'));
  assert.ok(A.isStale(without(bare), DATA_VERSION));
  assert.ok(A.isStale(Object.assign({}, bare, { dataVersion: DATA_VERSION - 1 }), DATA_VERSION));
  assert.ok(!A.isStale(Object.assign({}, bare, { dataVersion: DATA_VERSION + 1 }), DATA_VERSION));
});

test('only what a session lacks is named', async () => {
  const full = await parse(new Blob([makeIbt(TRACKS.oval, { laps: 2, surface: {}, accel: true, slip: true }).buffer]));
  assert.ok(full.hasLatLon);
  assert.deepEqual(A.missingData(without(full)), []);
  assert.deepEqual(A.missingData(without(full, 'clock')), ['lap videos']);
  assert.deepEqual(A.missingData(without(full, 'clock', 'surface')), ['lap videos', 'track edges']);
  assert.deepEqual(A.missingData(without(full, 'surface')), ['track edges']);
  assert.deepEqual(A.missingData(without(full, 'surface', 'origin', 'partials')), ['track edges', 'line comparison across sessions', 'incomplete laps']);
  const old = without(full);
  old.laps = old.laps.map((l) => Object.assign({}, l, { s: Object.assign({}, l.s, { gLat: null }) }));
  old.partials = [];
  assert.deepEqual(A.missingData(old), ['G-forces', 'downshift checks']);
  old.laps = old.laps.map((l) => Object.assign({}, l, { s: Object.assign({}, l.s, { gear: null }) }));
  assert.deepEqual(A.missingData(old), ['G-forces']);
});

test('the current version replaces a stale copy of the same length, a shorter one does not', async () => {
  const made = makeIbt(TRACKS.oval, { laps: 3, surface: {} });
  const read = (share) => parse(new Blob([made.buffer.subarray(0, made.bufOff + made.bufLen * Math.floor(made.records * share))]));
  const full = await read(1), cut = await read(0.85);
  for (const old of [without(full), without(full, 'surface', 'origin', 'partials')]) {
    assert.ok(A.replaces(old, full));
    assert.ok(!A.replaces(old, cut));
  }
});

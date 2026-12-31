'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

test('the same recording replaces the stored one only if it holds at least as much', async () => {
  const made = makeIbt(TRACKS.oval, { laps: 3 });
  const read = (share) => parse(new Blob([made.buffer.subarray(0, made.bufOff + made.bufLen * Math.floor(made.records * share))]));
  const full = await read(1), two = await read(0.85), none = await read(0.2), shorter = await read(0.8);
  assert.deepEqual([full.laps.length, two.laps.length, shorter.laps.length, none.laps.length], [3, 2, 2, 0]);
  assert.ok([two, none, shorter].every((s) => s.id === full.id));
  for (const [stored, incoming, want] of [[full, two, false], [full, none, false], [two, full, true], [none, two, true], [two, shorter, false], [shorter, two, true], [full, full, true], [none, none, true]]) {
    assert.equal(A.replaces(stored, incoming), want, stored.laps.length + ' laps, then ' + incoming.laps.length);
  }
  /* sessions stored before incomplete laps were kept have none */
  const old = Object.assign({}, full, { partials: undefined });
  assert.ok(A.replaces(old, full));
  /* more complete laps win even with fewer samples */
  const fewer = { laps: [{ n0: 0, n1: 9 }, { n0: 0, n1: 9 }], partials: [] };
  assert.ok(A.replaces({ laps: [{ n0: 0, n1: 999 }] }, fewer) && !A.replaces(fewer, { laps: [{ n0: 0, n1: 999 }] }));
});

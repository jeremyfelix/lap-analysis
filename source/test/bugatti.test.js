'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, BUGATTI } = require('./make-ibt.js');

const L = 4119.3, BUGATTI_TRACK = { name: 'lemans bugatti', display: 'Circuit Bugatti', config: '' };
const NAMES = Array.from({ length: 14 }, (_, i) => 'T' + (i + 1)), DIRS = 'RLRLRLRRLRRLRR';

test('the turn table is in order and its segments cover the lap', () => {
  const { name, turns, segments } = A.trackProfile(BUGATTI_TRACK, L);
  assert.equal(name, 'Circuit Bugatti');
  assert.deepEqual(turns.map((t) => t.name), NAMES);
  assert.equal(turns.map((t) => t.dir).join(''), DIRS);
  turns.forEach((t, i) => {
    const next = turns[i + 1];
    assert.ok(t.win[0] < t.win[1] && (!next || t.win[1] <= next.win[0]), t.name + ' window');
    assert.ok(!t.bw || (t.bw[0] < t.bw[1] && t.bw[0] < t.win[0]), t.name + ' braking');
    assert.ok(t.exit > t.win[0] && t.exit <= (next ? next.win[1] : L), t.name + ' exit');
  });
  assert.deepEqual([segments[0].start, segments[segments.length - 1].end], [0, L]);
  segments.forEach((s, i) => assert.ok(s.start < s.end && (!i || s.start === segments[i - 1].end), s.label));
  /* each turn in the segment named for it, by the middle of its window: a window may start before its segment */
  turns.forEach((t, i) => {
    const s = segments.find((x) => x.start <= (t.win[0] + t.win[1]) / 2 && (t.win[0] + t.win[1]) / 2 < x.end);
    const [a, b = a] = s.label.slice(1).split('-').map(Number);
    assert.ok(i + 1 >= a && i + 1 <= b, t.name + ' in ' + s.label);
  });
});

test('a profile goes by the track and layout', () => {
  const sebring = { name: 'sebring international', display: 'Sebring International Raceway', config: 'International' };
  assert.equal(A.trackProfile(sebring, 6000).name, 'Sebring International');
  assert.deepEqual(A.trackProfile(sebring, 6000).turns, A.sebringProfile(6000).turns);
  assert.equal(A.trackProfile({ name: 'synthetic', display: 'Synthetic Ring', config: '' }, L), null);
  assert.equal(A.trackProfile(Object.assign({}, BUGATTI_TRACK, { config: 'Other' }), L), null);
  assert.equal(A.trackProfile(Object.assign({}, sebring, { config: 'Club' }), 3000), null);
});

test('on a lap shaped like the circuit all 14 turns are measured, both double apexes apart', async () => {
  const s = await parse(new Blob([makeIbt(BUGATTI, { laps: 2, track: { name: 'lemans bugatti', display: 'Circuit Bugatti', config: '' } }).buffer]));
  assert.equal(s.track.config, '');
  const laps = s.laps.map((l) => ({ id: l.key, prep: A.prepare(l, s.track.lengthM), time: l.official, flags: [], incidents: [] }));
  const r = A.analyze({ laps, L: s.track.lengthM, fs: s.fs, profile: A.trackProfile(s.track, s.track.lengthM) });
  assert.ok(!r.detected);
  assert.deepEqual(r.turns.map((t) => t.name), NAMES);
  assert.equal(r.turns.map((t) => t.dir).join(''), DIRS);
  /* a radius means the road bends that way inside the window */
  for (const t of r.turns) assert.ok(t.minRadius > 0 && t.minRadius < 250 && t.apex >= t.win[0] && t.apex < t.win[1], t.name + ' apex ' + t.apex);
  for (const name of ['T7', 'T8', 'T13', 'T14']) for (const l of laps) assert.ok(r.perLap[l.id].times[name] > 0, name);
});

test('the second of a double apex has a turn-in of its own, or none', () => {
  const turns = A.trackProfile(BUGATTI_TRACK, L).turns, n = Math.ceil(L) + 1;
  const flat = (v) => new Float64Array(n).fill(v), D = Float64Array.from({ length: n }, (_, i) => i);
  /* steering right from 2260 m, held through both or let go and taken up again between them */
  const turnIn = (again) => {
    const steer = Float64Array.from(D, (d) => (d >= 2260 && d < 2420 && !(again && d >= 2312 && d < 2335) ? -40 : 0)), speed = flat(36);
    const P = { L, D, grid: { steer, speed, yaw: Float64Array.from(steer, (s) => s / 100), gear: null }, raw: { d: D, t: Float64Array.from(D, (d) => d / 10), speed, thr: flat(100), brk: flat(0), steer },
      n0: 0, n1: n - 1, val: (k, d) => (P.grid[k] || P.raw[k])[Math.max(0, Math.min(n - 1, Math.floor(d)))], view: () => [0, n], brakeRuns: () => [] };
    const [t7, t8] = A.turnInfo(turns, P).slice(6, 8);
    return [t7, t8].map((t) => A.turnMetrics(P, t, 10).turn_in_m);
  };
  assert.deepEqual(turnIn(false), [2260, null]);
  assert.deepEqual(turnIn(true), [2260, 2335]);
});

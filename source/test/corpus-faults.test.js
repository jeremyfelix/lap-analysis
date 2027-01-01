'use strict';
/* Faults found by running the app over a few years of recordings, each rebuilt here on a synthetic file. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS, arc } = require('./make-ibt.js');

const read = (layout, opts) => parse(new Blob([makeIbt(layout, opts).buffer]), { name: 'x.ibt' });
const wrap = (s) => s.laps.map((lap) => ({ id: 'l' + lap.key, prep: A.prepare(lap, s.track.lengthM), time: lap.official, flags: [], incidents: [] }));
const run = (s, laps, refId, profile) => A.analyze({ laps, refId, L: s.track.lengthM, fs: s.fs, profile });

test('a slip of SessionTime against the tick count does not reach the lap or segment times', async () => {
  const clean = await read(TRACKS.oval, {});
  /* from the middle of lap 2 to the middle of lap 3 the clock is a sample behind, as in real files */
  const slipped = await read(TRACKS.oval, { mutate(row, { lap, s, L }) { if (s > 1.5 * L && s < 2.5 * L) row.SessionTime -= 1 / 60; } });
  for (const [i, l] of slipped.laps.entries()) {
    assert.ok(Math.abs(l.computed - l.official) < 2e-3, `lap ${l.num}: ${l.computed} against ${l.official}`);
    assert.ok(Math.abs(l.computed - clean.laps[i].computed) < 1e-6);
  }
  const a = run(clean, wrap(clean)), b = run(slipped, wrap(slipped));
  for (const id of Object.keys(a.perLap)) a.perLap[id].segments.forEach((s, i) => assert.ok(Math.abs(s.time - b.perLap[id].segments[i].time) < 1e-6));
  /* a real gap in the recording is kept */
  const gap = await read(TRACKS.oval, { mutate(row, { s, L }) { if (s > 1.5 * L) row.SessionTime += 10; } });
  assert.ok(Math.abs(gap.laps[1].computed - clean.laps[1].computed - 10) < 0.02);
});

test('a lap iRacing did not accept is flagged, never the best, and starts unticked', async () => {
  /* lap 2 is the quickest, and its time is published as -1 */
  const s = await read(TRACKS.oval, { laps: 4, pace: [0.95, 1, 0.96, 0.97], mutate(row, { s: at, L }) { if (at > 2 * L && at < 3 * L + 30) row.LapLastLapTime = -1; } });
  assert.deepEqual(s.laps.map((l) => l.flags.invalid), [false, true, false, false], JSON.stringify(s.laps.map((l) => [l.official, l.timeSource])));
  assert.ok(s.laps[1].computed < Math.min(...s.laps.filter((_, i) => i !== 1).map((l) => l.computed)));
  for (const withIncidents of [false, true]) {
    const f = A.flagLaps(s.laps, withIncidents);
    assert.deepEqual(f.map((x) => x.defaultSelected), [true, false, true, true]);
    assert.deepEqual(f[1].flags, ['invalid']);
  }
  /* 107% is of the best accepted lap */
  const laps = [[50, true], [60, false], [62, false]].map(([official, invalid]) => ({ official, flags: { invalid }, incidents: [], cond: {} }));
  assert.deepEqual(A.flagLaps(laps).map((x) => x.flags.join()), ['invalid', '', '']);
});

test('no time published is not the same as not accepted', async () => {
  const none = await read(TRACKS.oval, { omit: ['LapLastLapTime'] });
  assert.ok(none.laps.every((l) => l.flags.invalid === false && l.timeSource === 'crossing'));
  /* the recording ends before the sim would have published */
  const short = await read(TRACKS.oval, { mutate(row) { row.LapLastLapTime = -1; } });
  assert.equal(short.laps[short.laps.length - 1].flags.invalid, false);
  assert.ok(short.laps.slice(0, -1).every((l) => l.flags.invalid));
  /* a session stored before this was read says what it lacks */
  const old = Object.assign({}, none, { laps: none.laps.map((l) => Object.assign({}, l, { flags: { pit: false, stop: false, reset: false } })) });
  assert.ok(A.missingData(old).includes('laps iRacing did not accept') && !A.missingData(none).includes('laps iRacing did not accept'));
});

test('corners keep their numbers whichever lap is the reference', async () => {
  /* a kink before the hairpin that one lap in five straightens, and one lap with a wobble on the straight */
  const layout = [[400, 0], arc(12, 400), [200, 0], arc(180, 60), [500, 0], arc(-90, 60), [150, 0], arc(258, 80)];
  const s = await read(layout, { laps: 5, mutate(row, { lap, s: at, L }) {
    const d = at - lap * L;
    if (lap === 1 && d > 395 && d < 490) row.YawRate = 0;
    if (lap === 3 && d > 1000 && d < 1060) row.YawRate = row.Speed / 250;
  } });
  const laps = wrap(s), alone = laps.map((l) => A.detectCorners(l.prep, false).corners.length);
  assert.ok(new Set(alone).size > 1, 'the laps alone disagree: ' + alone);
  const at = laps.map((l) => run(s, laps.map((x) => Object.assign({ gps: false }, x)), l.id).turns.map((t) => [t.name, t.dir, t.apex]));
  for (const t of at) assert.deepEqual(t, at[0]);
  assert.equal(at[0].length, 4);
});

test('a bend taken with little steering still has a turn-in', async () => {
  const s = await read([[400, 0], arc(40, 300), [400, 0], arc(140, 60), [400, 0], arc(180, 60)], { mutate(row) { row.SteeringWheelAngle *= 0.9; } });
  const laps = wrap(s), r = run(s, laps), t = r.turns[0], peak = Math.max(...laps[0].prep.raw.steer.filter((_, i) => { const d = laps[0].prep.raw.d[i]; return d > t.win[0] && d < t.win[1]; }));
  assert.ok(peak < 8, 'peak ' + peak);
  assert.ok(Math.abs(t.turnInThreshold - peak / 2) < 0.1);
  for (const l of laps) assert.ok(Math.abs(r.perLap[l.id].turns[t.name].turn_in_m - 400) < 5, String(r.perLap[l.id].turns[t.name].turn_in_m));
  /* corners with more steering go by the same rule as before */
  const tight = r.turns[1], most = Math.max(...laps[0].prep.raw.steer);
  assert.ok(Math.abs(tight.turnInThreshold - Math.max(8, most / 4)) < 0.1);
});

test('Sebring T2: the window holds the whole bend, and its apex is inside it', () => {
  const t2 = A.sebringProfile(5793.8).turns.find((t) => t.name === 'T2');
  assert.deepEqual([t2.win, t2.method], [[690, 830], 'centroid']);
  /* a right-hander whose tightest point is at 800 m, past where the window used to end */
  const n = 5795, D = Float64Array.from({ length: n }, (_, i) => i), speed = new Float64Array(n).fill(180);
  const yaw = Float64Array.from(D, (d) => (d > 700 && d < 825 ? -50 * (0.0015 + 0.0015 * Math.max(0, 1 - Math.abs(d - 800) / 25)) : 0));
  const P = { D, L: n - 1, grid: { speed, yaw, steer: null }, val: () => 180 };
  const [t] = A.turnInfo([t2], P);
  assert.ok(t.apex > 740 && t.apex < 790, 'apex ' + t.apex);
});

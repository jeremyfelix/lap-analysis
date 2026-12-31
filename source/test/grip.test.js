'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, DATA_VERSION } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

const read = (o, t) => parse(new Blob([makeIbt(t || TRACKS.oval, o).buffer]));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || ''} ${a} against ${b}`);

test('g-forces come from the car’s readings, in g, left and speeding up positive', async () => {
  const session = await read({ laps: 2, accel: true }), lap = session.laps[0], s = lap.s;
  /* the oval turns left at radius 180 / pi: speed times yaw rate is the lateral acceleration */
  for (let i = lap.n0; i <= lap.n1; i += 37) {
    near(s.gLat[i], s.speed[i] * s.yaw[i] / 9.80665, 1e-4, 'lateral');
    assert.ok(s.gLat[i] >= 0);
  }
  assert.ok(Math.max(...s.gLat) > 0.5 && Math.min(...s.gLon) < -1 && Math.max(...s.gLon) > 0.5);
  const g = A.gForces(lap);
  near(Math.max(...g.lat), Math.max(...s.gLat), 0.02);
  assert.equal(DATA_VERSION, 3);
});

test('without the readings there is nothing: no stand-in', async () => {
  const session = await read({ laps: 2 }), lap = session.laps[0], P = A.prepare(lap, session.track.lengthM);
  assert.equal(lap.s.gLat, null);
  assert.equal(A.gForces(lap), null);
  assert.equal(A.gripLap(P, null), null);
  assert.equal(A.gripLimits(session.laps.map((l) => ({ lap: l, gps: true })), session.fs), null);
  assert.ok(A.missingData(session).includes('G-forces') && !A.isStale(session, DATA_VERSION));
  /* one of the two readings alone is no use */
  assert.equal((await read({ laps: 1, accel: true, omit: ['LongAccel'] })).laps[0].s.gLat, null);
});

test('smoothing shifts nothing in time', () => {
  const n = 61, t = Float64Array.from({ length: n }, (v, i) => i / 60), gLat = Float32Array.from({ length: n }, (v, i) => (i === 30 ? 1 : 0));
  const out = A.gForces({ s: { t, gLat, gLon: gLat } }).lat;
  const on = [...out.keys()].filter((i) => out[i] > 0);
  assert.equal(on[0] + on[on.length - 1], 60);
  near(out.reduce((a, b) => a + b, 0), 1, 1e-9);
});

test('the limit is what was shown, by speed, never falling as speed rises; laps without readings are left out', async () => {
  const session = await read({ laps: 3, accel: true }), plain = await read({ laps: 2, vmax: 80, aLat: 30 });
  const list = session.laps.map((lap) => ({ lap, gps: true }));
  const limits = A.gripLimits(list, session.fs);
  for (const curve of [limits.lat, limits.brake]) for (let i = 1; i < curve.length; i++) assert.ok(curve[i][1] >= curve[i - 1][1] && curve[i][0] > curve[i - 1][0]);
  near(Math.max(...limits.brake.map((p) => p[1])), 18 / 9.81, 0.4, 'braking');
  assert.deepEqual(A.gripLimits(list.concat(plain.laps.map((lap) => ({ lap, gps: true }))), session.fs), limits);
  near(A.limitAt([[50, 1], [100, 2]], 75), 1.5, 1e-9);
  assert.equal(A.limitAt([[50, 1], [100, 2]], 10), 1);
  assert.equal(A.limitAt([[50, 1], [100, 2]], 300), 2);
});

test('kerbs, running off, slides, incidents and low speed say nothing about grip', () => {
  const n = 600, fill = (C, v) => new C(n).fill(v);
  const s = { t: Float64Array.from({ length: n }, (v, i) => i / 60), d: Float64Array.from({ length: n }, (v, i) => i), speed: fill(Float32Array, 30), x: Float64Array.from({ length: n }, (v, i) => i / 2), y: fill(Float64Array, 0),
    yaw: fill(Float32Array, 0), mat: fill(Int8Array, 1), kerb: fill(Uint8Array, 0) };
  s.speed[10] = 10; s.mat[20] = 15; s.mat[30] = -1; s.mat[40] = 65; s.kerb[50] = 1;
  for (let i = 200; i < 206; i++) s.yaw[i] = 1;
  const ok = A.gripSamples({ s, n0: 0, n1: n - 1, incidents: [{ d: 450 }] }, true);
  for (const i of [10, 20, 30, 40, 50, 175, 200, 230, 405, 495]) assert.equal(ok[i], 0, 'left out: ' + i);
  for (const i of [5, 60, 150, 260, 390, 510]) assert.equal(ok[i], 1, 'kept: ' + i);
});

test('grip used combines cornering and braking; off the brakes only cornering counts', () => {
  const limits = { lat: [[100, 2]], brake: [[100, 1.5]] };
  near(A.gripUse(1.2, -1.2, 50, 100, limits).use, 100, 1e-9);
  near(A.gripUse(-1.2, -1.2, 50, 100, limits).use, 100, 1e-9);
  near(A.gripUse(1, 0.8, 0, 100, limits).use, 50, 1e-9);
  near(A.gripUse(1, -0.4, 2, 100, limits).use, 50, 1e-9);
  assert.deepEqual([A.gripUse(0.5, 0, 0, 100, limits).turning, A.gripUse(0.7, 0, 0, 100, limits).turning, A.gripUse(0, -1, 20, 100, limits).braking], [false, true, true]);
});

test('grip along a lap and through its corners; gaps where it says nothing and outside an incomplete lap', async () => {
  const session = await read({ laps: 3, accel: true }), L = session.track.lengthM;
  const laps = session.laps.map((lap, i) => ({ id: 'x' + i, lap, prep: A.prepare(lap, L), time: lap.official, flags: [], incidents: [] }));
  const r = A.analyze({ laps, L, fs: session.fs }), limits = A.gripLimits(session.laps.map((lap) => ({ lap, gps: true })), session.fs);
  const g = A.gripLap(laps[0].prep, limits);
  assert.ok([...g.shown].some(Number.isNaN) && [...g.shown].some((v) => v > 80));
  const sum = A.gripSummary(g, 0, g.lat.length - 1);
  assert.ok(sum.left > 0.5 && sum.right < 0.05 && sum.braking > 1 && sum.whileBraking > 40 && sum.whileTurning > 60);
  const t = r.turns[0], m = r.perLap.x0.turns[t.name], c = A.cornerGrip(laps[0].prep, t, m, limits);
  assert.ok(c.grip > 30 && c.grip <= 130 && c.peak_lat_g > 0.5);
  /* a lap that barely used the brakes and tyres against the quickest */
  const mine = { P: laps[0].prep, m, use: c.use, time: 10 }, weak = { P: laps[1].prep, m, use: c.use.map((v) => v * 0.5), time: 10.2 };
  const short = A.gripShortfall(t, mine, weak);
  assert.ok(short && short.best - short.lap >= 15 && ['straight', 'trail', 'mid'].includes(short.phase));
  assert.equal(A.gripShortfall(t, mine, Object.assign({}, weak, { time: 10.02 })), null);
  assert.equal(A.gripShortfall(t, mine, Object.assign({}, weak, { use: c.use })), null);
  const cut = await read({ laps: 2, accel: true, from: L / 2 });
  const q = A.gripLap(A.prepare(cut.partials[0], L), limits);
  assert.ok(Number.isNaN(q.lat[5]) && Number.isNaN(q.shown[5]) && q.lat.some((v) => !Number.isNaN(v)));
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

const load = async (opts, layout) => parse(new Blob([makeIbt(layout || TRACKS.chicane, opts).buffer]));
function analyse(s) {
  const L = s.track.lengthM;
  const laps = s.laps.map((lap, i) => ({ id: String(i), lap, prep: A.prepare(lap, L), time: lap.official, flags: [], incidents: [] }));
  return { L, fs: s.fs, laps, r: A.analyze({ laps, L, fs: s.fs }) };
}
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || ''} ${a} against ${b}`);

test('a section as long as a segment takes the segment’s time; one as long as a corner’s gate, the corner’s', async () => {
  const x = analyse(await load({ pace: [1, 0.98, 0.97] }));
  let gates = 0;
  for (const l of x.laps) {
    x.r.segments.forEach((s, i) => near(A.sectionMetrics(l.prep, s.start, s.end, x.fs).time, x.r.perLap[l.id].segments[i].time, 1e-9, 'segment'));
    for (const t of x.r.turns) if (t.gate && t.gate[0] >= 0 && t.gate[1] <= x.L) { gates++; near(A.sectionMetrics(l.prep, ...t.gate, x.fs).time, x.r.perLap[l.id].times[t.name], 1e-9, t.name); }
  }
  assert.ok(gates > 0);
});

test('the figures of a stretch with one braking agree with the corner’s', async () => {
  const x = analyse(await load({ pace: [1, 0.98, 0.97] }));
  const l = x.laps[0];
  let seen = 0;
  for (const t of x.r.turns) {
    const m = x.r.perLap[l.id].turns[t.name];
    if (m.brake_onset_m === null || m.full_throttle_m === null || t.wraps) continue;
    const a = m.brake_onset_m - 40, b = Math.min(x.L, m.full_throttle_m + 40), v = A.sectionMetrics(l.prep, a, b, x.fs);
    seen++;
    for (const k of ['brake_onset_m', 'brake_release_m', 'peak_brake_pct', 'throttle_pickup_m', 'full_throttle_m']) assert.equal(v[k], m[k], t.name + ' ' + k);
    near(v.entry_speed_kmh, l.prep.val('speed', a), 0.05);
    near(v.exit_speed_kmh, l.prep.val('speed', b), 0.05);
    assert.ok(v.min_speed_kmh <= m.min_speed_kmh + 0.05 && v.max_speed_kmh >= v.entry_speed_kmh && v.max_speed_kmh >= v.exit_speed_kmh);
    assert.ok(v.min_speed_m >= a && v.min_speed_m <= b);
    assert.ok(v.braking_s > 0 && v.braking_s < v.time && v.coasting_s >= 0 && v.braking_s + v.coasting_s <= v.time + 0.05);
    /* ending while the brakes are on: no release, and so nothing after it */
    const cut = A.sectionMetrics(l.prep, a, m.brake_onset_m + 10, x.fs);
    assert.equal(cut.brake_onset_m, m.brake_onset_m);
    assert.ok(cut.brake_release_m === null && cut.throttle_pickup_m === null && cut.full_throttle_m === null);
    /* starting with them on: that braking didn't start here */
    assert.equal(A.sectionMetrics(l.prep, m.brake_onset_m + 5, m.brake_onset_m + 35, x.fs).brake_onset_m, null);
  }
  assert.ok(seen > 0);
});

test('flat out there is no braking, and no pickup without a lift', async () => {
  const x = analyse(await load({}));
  const v = A.sectionMetrics(x.laps[0].prep, 100, 300, x.fs);
  assert.deepEqual([v.brake_onset_m, v.brake_release_m, v.peak_brake_pct, v.throttle_pickup_m, v.full_throttle_m, v.braking_s, v.coasting_s], [null, null, null, null, null, 0, 0]);
});

test('an incomplete lap has figures only for ground it covers all of', async () => {
  const s = await load({ laps: 2, tow: true, mutate: (row, { s: at, L }) => { if (at >= 1.5 * L) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 }); } });
  const lap = s.partials.find((p) => p.to < s.track.lengthM - 100);
  assert.ok(lap, 'a cut lap');
  const P = A.prepare(lap, s.track.lengthM);
  const a = Math.ceil(lap.from), b = Math.floor(lap.to);
  assert.ok(A.sectionMetrics(P, a, b, s.fs).time > 0 && A.sectionMetrics(P, a + 0.5, b - 0.5, s.fs).time > 0);
  assert.equal(A.sectionMetrics(P, a, b + 1, s.fs), null);
  if (a > 1) assert.equal(A.sectionMetrics(P, a - 1, b, s.fs), null);
});

test('grip over a section: the mean where it is shown, and the peak lateral g', async () => {
  const x = analyse(await load({ accel: true, laps: 3 }));
  const limits = A.gripLimits(x.laps.map((l) => ({ lap: l.lap, gps: true })), x.fs);
  assert.ok(limits);
  const P = x.laps[0].prep, g = A.gripLap(P, limits), a = 400, b = 700;
  let peak = 0, sum = 0, n = 0;
  for (let m = a; m <= b; m++) { peak = Math.max(peak, Math.abs(g.lat[m])); if (!Number.isNaN(g.shown[m])) { sum += g.shown[m]; n++; } }
  assert.deepEqual(A.sectionGrip(P, a, b, limits), { grip: sum / n, peak_lat_g: peak });
  assert.deepEqual(A.sectionGrip(P, a, b, limits, g), { grip: sum / n, peak_lat_g: peak });
  assert.equal(A.sectionGrip(P, a, b, null).grip, null);
  const without = analyse(await load({}));
  assert.deepEqual(A.sectionGrip(without.laps[0].prep, a, b, limits), { grip: null, peak_lat_g: null });
});

test('locks and slides of a section: the events that start in it, added up by kind', () => {
  const e = (kind, from, seconds, each, worst) => ({ kind, from, to: from + 10, seconds, each, worst });
  const events = [e('front lock', 100, 0.5, [0.5, 0, 0, 0], -0.2), e('front lock', 150, 0.3, [0, 0.4, 0, 0], -0.4), e('slide', 200, 1, [0, 0, 0, 0], 12), e('spin', 99, 1, [0, 0, 1, 0], 0.2)];
  assert.deepEqual(A.sectionSlips(events, 100, 200), { 'front lock': { seconds: 0.8, each: [0.5, 0.4, 0, 0], wheel: 'LF', worst: -0.4 } });
  assert.equal(A.sectionSlips(events, 300, 400), null);
  /* the same as a corner's when the stretch holds the same events */
  assert.deepEqual(A.sectionSlips(events, 0, 1000), A.slipCorners(events, [{ exit: 900 }], 1000)[0]);
});

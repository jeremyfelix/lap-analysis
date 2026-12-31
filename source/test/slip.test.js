'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, DATA_VERSION } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS, arc } = require('./make-ibt.js');

const read = (o, t) => parse(new Blob([makeIbt(t || TRACKS.oval, Object.assign({ laps: 2, slip: true }, o)).buffer]));
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || ''} ${a} against ${b}`);
const events = async (o, t) => (await read(o, t)).laps.flatMap((l) => A.slipEvents(l));
/* calls change(row) for the samples from each of `spans`' [first, count], counted from where the second lap passes `at` metres */
const from = (at, spans, change) => {
  let start = null;
  return (row, { lap, s, L, i }) => {
    if (start === null && lap === 1 && s - L >= at) start = i;
    if (start !== null && spans.some(([a, n]) => i >= start + a && i < start + a + n)) change(row);
  };
};
const lock = (wheel, share) => (row) => { row.Brake = 0.8; row.ThrottleRaw = 0; row[wheel + 'speed'] *= share; };

test('wheel speeds and velocity are stored in cm/s, clamped, and only when all are there', async () => {
  const s = (await read({ mutate: (row) => { row.RRspeed = 1000; } })).laps[0].s;
  assert.ok(s.wheels.length === 4 && [...s.wheels, s.vx, s.vy].every((v) => v instanceof Int16Array && v.length === s.d.length));
  near(s.vx[100], s.speed[100] * 100, 0.51);
  near(s.wheels[0][100], (s.speed[100] - 0.75 * s.yaw[100]) * 100, 1);
  assert.equal(s.wheels[3][100], 32767);
  const none = (await read({ omit: ['LFspeed'] })).laps[0].s;
  assert.ok(none.wheels === null && none.vx !== null);
  const half = (await read({ omit: ['VelocityY'] })).laps[0].s;
  assert.ok(half.vx === null && half.vy === null && half.wheels !== null);
});

test('a clean lap has no events; without the channels there is no answer, not an empty one', async () => {
  assert.deepEqual(await events({}), []);
  for (const o of [{ slip: false }, { omit: ['LFspeed'] }, { omit: ['VelocityX'] }]) assert.equal(A.slipEvents((await read(o)).laps[0]), null);
});

test('the inside wheel in a tight bend is not locking', async () => {
  const hairpins = [[300, 0], arc(180, 4.5), [300, 0], arc(180, 4.5)];
  let slowest = 0;
  const session = await read({ mutate: (row) => { if (!row.YawRate) return; row.Brake = 0.3; row.ThrottleRaw = 0; if (row.Speed > 30 / 3.6) slowest = Math.min(slowest, row.LFspeed / row.Speed - 1); } }, hairpins);
  /* against the car's own speed it would count */
  assert.ok(slowest < A.SLIP.lock, String(slowest));
  assert.deepEqual(session.laps.flatMap((l) => A.slipEvents(l)), []);
});

test('a lock: the wheel, how long, how bad and which corner', async () => {
  const session = await read({ mutate: from(300, [[0, 30]], lock('RF', 0.4)) }), L = session.track.lengthM;
  const [a, b] = session.laps.map((l) => A.slipEvents(l));
  assert.equal(a.length, 0);
  assert.equal(b.length, 1);
  const e = b[0];
  assert.equal(e.kind, 'front lock');
  assert.deepEqual(e.wheels, ['RF']);
  near(e.seconds, 0.5, 1e-6); near(e.worst, -0.6, 0.01); near(e.from, 300, 2); near(e.each[1], 0.5, 1e-6);
  assert.ok(e.to > e.from && e.at >= e.from && e.at <= e.to);
  const laps = session.laps.map((lap, i) => ({ id: 'x' + i, lap, prep: A.prepare(lap, L), time: lap.official, flags: [], incidents: [] }));
  const { turns } = A.analyze({ laps, L, fs: session.fs });
  const corners = A.slipCorners(b, turns, L), next = turns.findIndex((t) => t.exit >= e.from);
  assert.deepEqual(corners.map((c) => !!c), turns.map((t, i) => i === next));
  assert.equal(corners[next]['front lock'].wheel, 'RF');
  /* past the last exit it leads into the first corner again */
  assert.ok(A.slipCorners([Object.assign({}, e, { from: L - 1 })], turns, L)[A.cornerAfter(L - 1, turns, L)]);
  const rear = (await read({ mutate: from(300, [[0, 30]], lock('LR', 0.8)) })).laps.flatMap((l) => A.slipEvents(l));
  assert.deepEqual([rear.length, rear[0].kind, rear[0].wheels], [1, 'rear lock', ['LR']]);
});

test('under 0.1 s is left out; a gap of up to 0.1 s is joined', async () => {
  const of = async (...spans) => (await events({ mutate: from(300, spans, lock('LF', 0.5)) })).map((e) => Math.round(e.seconds * 60));
  assert.deepEqual(await of([0, 5]), []);
  assert.deepEqual(await of([0, 6]), [6]);
  assert.deepEqual(await of([0, 4], [10, 4]), [14]);
  assert.deepEqual(await of([0, 6], [13, 6]), [6, 6]);
});

test('wheelspin needs the throttle on and the brake off', async () => {
  const spin = (brake, thr) => events({ mutate: from(300, [[0, 30]], (row) => { row.Brake = brake; row.ThrottleRaw = thr; row.LRspeed *= 1.14; }) });
  const e = await spin(0, 1);
  assert.deepEqual([e.length, e[0].kind, e[0].wheels], [1, 'spin', ['LR']]);
  near(e[0].worst, 0.14, 0.01);
  assert.deepEqual(await spin(0, 0.1), []);
  assert.deepEqual(await spin(0.5, 1), []);
});

test('a slide is the body angle at the rear axle, from 40 km/h; wheels say nothing in a big one', async () => {
  const sideways = (deg, more) => events({ mutate: from(300, [[0, 30]], (row) => {
    if (more) more(row);
    row.VelocityY = row.VelocityX * Math.tan(deg * Math.PI / 180) + 1.2 * row.YawRate;
  }) });
  const e = await sideways(-11);
  assert.deepEqual([e.length, e[0].kind, e[0].wheels], [1, 'slide', []]);
  near(e[0].worst, 11, 0.1);
  assert.deepEqual(await sideways(7), []);
  assert.deepEqual(await sideways(11, (row) => { row.Speed = 35 / 3.6; }), []);
  assert.deepEqual((await sideways(30, lock('RF', 0.3))).map((v) => v.kind), ['slide']);
  assert.deepEqual((await sideways(12, lock('RF', 0.3))).map((v) => v.kind).sort(), ['front lock', 'slide']);
});

test('nothing counts off track or on the pit road', async () => {
  for (const where of [{ PlayerTrackSurface: 0 }, { OnPitRoad: 1 }, { PlayerTrackSurface: -1 }]) {
    assert.deepEqual(await events({ surface: {}, offset: 0, mutate: from(300, [[0, 30]], (row) => { lock('RF', 0.4)(row); Object.assign(row, where); }) }), [], JSON.stringify(where));
  }
  assert.equal((await events({ surface: {}, offset: 0, mutate: from(300, [[0, 30]], lock('RF', 0.4)) })).length, 1);
});

test('an incomplete lap has its events too', async () => {
  const session = await read({ laps: 1, from: 200, mutate: (row, { s }) => { if (s > 300 && s < 330) lock('RF', 0.4)(row); } });
  assert.equal(session.laps.length, 0);
  assert.equal(session.partials.flatMap((l) => A.slipEvents(l)).length, 1);
});

test('over several laps: how many had it, the wheel that did it longest, and when a corner is worth a sentence', () => {
  const turns = [{ dir: 'L', exit: 200 }, { dir: 'R', exit: 600 }];
  const e = (kind, m, each) => ({ kind, from: m, seconds: Math.max(...each), each, worst: -0.3 });
  const lap = (...list) => A.slipCorners(list, turns, 1000);
  const laps = [lap(e('front lock', 100, [0.2, 0, 0, 0]), e('front lock', 500, [0, 1, 0, 0])), lap(e('front lock', 500, [0.3, 0.8, 0, 0])), lap(e('front lock', 450, [0, 0.5, 0, 0])), lap()];
  const over = A.slipOverview(laps, turns), at2 = over[1]['front lock'];
  assert.deepEqual([over[0]['front lock'].laps, at2.laps, at2.wheel], [1, 3, 'RF']);
  near(at2.seconds, 2.3, 1e-9);
  const lead = A.slipLead(over, turns, 4);
  /* the right front is inside in a right-hander */
  assert.deepEqual([lead.turn, lead.laps, lead.wheel, lead.inside], [1, 3, 'RF', true]);
  assert.equal(A.slipLead(over, [turns[0], { dir: 'L' }], 4).inside, false);
  /* a third of the laps at least, and three */
  assert.equal(A.slipLead(over, turns, 10), null);
  assert.equal(A.slipLead(A.slipOverview(laps.slice(0, 2), turns), turns, 2), null);
});

test('a session from version 2 is stale and lacks locks and slides; a current file without the channels is not stale', async () => {
  const bare = await read({ slip: false });
  assert.equal(DATA_VERSION, 3);
  assert.equal(bare.dataVersion, DATA_VERSION);
  assert.ok(!A.isStale(bare, DATA_VERSION) && A.missingData(bare).includes('locks and slides'));
  const old = Object.assign({}, bare, { dataVersion: 2 });
  assert.ok(A.isStale(old, DATA_VERSION) && A.missingData(old).includes('locks and slides'));
  assert.ok(!A.missingData(await read({})).includes('locks and slides'));
});

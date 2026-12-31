'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS } = require('./make-ibt.js');

const load = async (layout, opts) => parse(new Blob([makeIbt(layout, opts).buffer]));
function analyse(s, extra) {
  const L = s.track.lengthM;
  const laps = s.laps.map((lap, i) => ({ id: String(i), lap, prep: A.prepare(lap, L), time: lap.official, flags: [], incidents: [] }));
  return { L, laps, r: A.analyze(Object.assign({ laps, L, fs: s.fs }, extra)) };
}
/* every gate starts at or after the one before it ends, round the lap */
function tiled(r, L) {
  const t = r.turns.slice().sort((a, b) => a.apexLap - b.apexLap);
  t.forEach((q, i) => {
    assert.ok(q.gate && q.gate[0] < q.gate[1] && q.gate[1] === q.exit, q.name + ' ' + q.gate);
    const p = t[(i + t.length - 1) % t.length];
    const gap = (((q.gate[0] - p.gate[1]) % L) + L) % L, between = (((q.gate[1] - p.gate[1]) % L) + L) % L;
    assert.ok(gap <= between, p.name + ' ' + p.gate + ' overlaps ' + q.name + ' ' + q.gate);
  });
}

test('corner gates: the same for every lap, from before the braking to the exit, never overlapping', async () => {
  for (const layout of [TRACKS.chicane, TRACKS.oval, TRACKS.short, TRACKS.acrossLine]) {
    const x = analyse(await load(layout, { pace: [1, 0.98, 0.97] }));
    tiled(x.r, x.L);
    const ref = x.laps.find((l) => l.id === x.r.refId);
    for (const t of x.r.turns) {
      const onset = x.r.perLap[ref.id].turns[t.name].brake_onset_m;
      if (onset !== null && !t.wraps) assert.ok(t.gate[0] <= Math.max(onset - 20, 0) + 1 || x.r.turns.some((p) => p !== t && Math.abs(p.exit - t.gate[0]) < 1), t.name);
      for (const l of x.laps) {
        const v = x.r.perLap[l.id].times[t.name];
        if (v === null) continue;
        assert.ok(Math.abs(v - (l.prep.val('t', t.gate[1]) - l.prep.val('t', t.gate[0]))) < 1e-9 && v > 0);
      }
    }
  }
});

test('a corner time across the start/finish line runs on through it', async () => {
  const x = analyse(await load(TRACKS.acrossLine, {}));
  const t = x.r.turns.find((q) => q.gate[0] < 0 || q.gate[1] > x.L);
  assert.ok(t, JSON.stringify(x.r.turns.map((q) => q.gate)));
  const v = x.laps.map((l) => x.r.perLap[l.id].times[t.name]).filter((q) => q !== null);
  assert.ok(v.length >= 2);
  /* the laps are identical, so is the time, and it is the distance at about the speed */
  assert.ok(Math.max(...v) - Math.min(...v) < 0.05, String(v));
  const P = x.laps[0].prep, speed = (P.val('speed', t.gate[0]) + P.val('speed', t.gate[1])) / 7.2;
  assert.ok(v[0] > (t.gate[1] - t.gate[0]) / 100 && v[0] < 3 * (t.gate[1] - t.gate[0]) / speed, String(v[0]));
});

test('entry speed is read where the bend begins, and corner times with it join the consistency figures', async () => {
  const x = analyse(await load(TRACKS.chicane, { pace: [1, 0.98, 0.97] }));
  for (const t of x.r.turns) for (const l of x.laps) {
    const m = x.r.perLap[l.id].turns[t.name];
    assert.ok(Math.abs(m.entry_speed_kmh - l.prep.val('speed', t.entry)) < 0.06);
  }
  const c = A.consistency(x.r, x.laps.map((l) => l.id), x.L).corners[0];
  assert.ok(c.corner_s.n === 3 && c.corner_s.sd > 0 && c.entry_speed_kmh.n === 3);
});

test('a built-in turn table gets gates too, without overlap', () => {
  /* the gate rule alone on windows that run into the previous corner’s exit */
  const L = 1000, ref = { L, fs: 60, raw: { d: [] }, view: () => [0, 0], brakeRuns: () => [] };
  const turns = [{ apexLap: 50, apex: 50, win: [-40, 90], bw: null, exit: 120 }, { apexLap: 160, apex: 160, win: [100, 200], bw: null, exit: 230 },
    { apexLap: 960, apex: 960, win: [900, 990], bw: null, exit: 1010 }];
  A.cornerGates(turns, ref);
  assert.deepEqual(turns.map((t) => t.gate), [[10, 120], [120, 230], [900, 1010]]);
});

test('an incomplete lap has a corner time only if it covers both gates', async () => {
  const L0 = TRACKS.chicane.reduce((a, [len]) => a + Math.round(len), 0);
  const tow = (row, o) => { if (o.s >= 2 * o.L + 0.5 * L0) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 }); };
  const s = await load(TRACKS.chicane, { laps: 3, mutate: tow }), whole = analyse(await load(TRACKS.chicane, { laps: 3 }));
  const p = s.partials[0], m = A.partialMetrics(whole.r, A.prepare(p, whole.L), s.fs);
  let some = 0, none = 0;
  for (const t of whole.r.turns) {
    if (t.gate[0] >= 0 && t.gate[1] <= p.to) { some++; assert.ok(Math.abs(m.times[t.name] - whole.r.perLap['2'].times[t.name]) < 1e-9); } else if (t.gate[1] > p.to) { none++; assert.equal(m.times[t.name], null); }
  }
  assert.ok(some && none);
});

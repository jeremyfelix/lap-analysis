'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS, arc } = require('./make-ibt.js');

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

/* ---------- which corner a braking zone belongs to ---------- */
/* a 50 degree bend, 100 m, then a slower one: brake, accelerate, brake again */
const FIRST = arc(50, 40), SECOND = arc(-70, 20), REST = [[350, 0], arc(180, 60), [500, 0], arc(200, 60)];
const PAIR = [[500, 0], FIRST, [100, 0], SECOND, ...REST];
const metres = (layout) => layout.reduce((a, [len]) => a + Math.round(len), 0);
/* lap k goes on the brakes SHIFT[k] m before the others (later if negative) */
const SHIFT = [0, 8, -6, 15];
const shifted = (onsets) => (row, o) => {
  for (const b of onsets) {
    /* the lap whose braking this is: it may begin the other side of the line */
    const n = Math.round((o.s - b) / o.L), before = n * o.L + b - o.s, k = SHIFT[b > o.L - 60 ? n + 1 : n] || 0;
    if (before > 0 && before <= k) Object.assign(row, { Brake: 0.6, Throttle: 0, ThrottleRaw: 0 });
    if (before <= 0 && before > k) row.Brake = 0;
  }
};
/* every lap has its own brake point and board for both corners of the pair, whichever lap is the reference */
async function checkPair(layout) {
  const plain = analyse(await load(layout, { laps: 1 }));
  const pair = (r) => ['L', 'R'].map((dir, i) => r.turns.find((t) => t.dir === dir && Math.abs(t.heading - [50, 70][i]) < 6));
  const onsets = pair(plain.r).map((t) => plain.r.perLap['0'].turns[t.name].brake_onset_m);
  assert.ok(onsets.every((v) => v !== null), 'both braked: ' + onsets);
  const s = await load(layout, { laps: 4, mutate: shifted(onsets) });
  assert.equal(s.laps.length, 4);
  for (let ref = 0; ref < 4; ref++) {
    const x = analyse(s, { refId: String(ref) });
    pair(x.r).forEach((t, i) => {
      for (let k = 0; k < 4; k++) {
        const m = x.r.perLap[String(k)].turns[t.name], want = (((onsets[i] - SHIFT[k]) % x.L) + x.L) % x.L, say = t.name + ' lap ' + k + ' ref ' + ref + ': ';
        assert.ok(m.brake_onset_m !== null && Math.abs(m.brake_onset_m - want) < 2.5, say + m.brake_onset_m + ' not ' + want);
        assert.ok(m.brake_release_m !== null && m.peak_brake_pct > 90 && m.brake_applications === 1, say + m.brake_release_m + ' ' + m.peak_brake_pct);
        assert.ok(Math.abs(A.brakeBoard(t, m, x.L) - ((((t.board.m - want) % x.L) + 1.5 * x.L) % x.L - x.L / 2)) < 2.5, say + 'board ' + A.brakeBoard(t, m, x.L));
      }
    });
    const bw = x.r.turns.filter((t) => t.bw);
    for (const p of bw) for (const q of bw) if (p !== q) assert.ok([-x.L, 0, x.L].every((by) => p.bw[0] >= q.bw[1] + by || p.bw[1] <= q.bw[0] + by), 'ref ' + ref + ' ' + p.name + ' ' + p.bw + ' ' + q.name + ' ' + q.bw);
    tiled(x.r, x.L);
  }
}

test('a slower corner soon after another: each has its own braking, on every lap', async () => {
  await checkPair(PAIR);
});

test('the same pair either side of the start/finish line', async () => {
  const L = metres(PAIR);
  /* the line 50 m and then 80 m into the straight between the two */
  for (const after of [50, 20]) {
    const layout = [[after, 0], SECOND, ...REST, [500, 0], FIRST, [100 - after, 0]];
    assert.equal(metres(layout), L);
    await checkPair(layout);
  }
});

test('a kink in the middle of one braking zone leaves the braking to the slower corner, released over it or not', async () => {
  const layout = [[500, 0], arc(-20, 150), [30, 0], arc(90, 20), [300, 0], arc(75, 60), [300, 0], arc(180, 60)];
  const release = (row, o) => { if (o.s % o.L > 500 && o.s % o.L < 520) row.Brake = 0; };
  for (const mutate of [undefined, release]) {
    const x = analyse(await load(layout, { mutate }));
    const [kink, hairpin] = x.r.turns, m = x.r.perLap[x.r.refId].turns;
    assert.ok(kink.heading < 20 && hairpin.heading > 80);
    assert.equal(m[kink.name].brake_onset_m, null);
    assert.ok(m[hairpin.name].brake_onset_m < kink.apex, String(m[hairpin.name].brake_onset_m));
  }
});

test('two dabs before one corner, the car picking up speed between them, both belong to it', async () => {
  const layout = [[500, 0], arc(180, 30), [500, 0], arc(180, 30)];
  const dab = (row, o) => { const at = o.s % o.L; if (at > 340 && at < 355) Object.assign(row, { Brake: 0.3, Throttle: 0, ThrottleRaw: 0 }); if (at > 340 && at < 370) row.Speed -= 6; };
  const x = analyse(await load(layout, { mutate: dab }));
  const t = x.r.turns[0], m = x.r.perLap[x.r.refId].turns[t.name];
  assert.ok(t.bw[0] < 345 && m.brake_short_taps === 0 && m.brake_applications === 2 && m.brake_onset_m > 370, t.bw + ' ' + JSON.stringify(m));
});

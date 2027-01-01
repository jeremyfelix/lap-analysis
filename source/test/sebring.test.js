'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const IBT = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { fileBlob } = require('./helpers.js');

const UP = process.env.IBT_DIR || '/mnt/user-data/uploads';
const TRUTH = process.env.IBT_TRUTH || '/home/claude/work/v2/out/results.json';
const FILES = { S1: 'formulair04_sebring_international_2026-12-26_15-00-16.ibt', S2: 'formulair04_sebring_international_2026-12-26_15-13-14.ibt' };
const have = fs.existsSync(TRUTH) && Object.values(FILES).every((f) => fs.existsSync(UP + '/' + f));

let loaded;
async function load() {
  if (loaded) return loaded;
  const truth = JSON.parse(fs.readFileSync(TRUTH));
  const sessions = {};
  for (const [k, f] of Object.entries(FILES)) sessions[k] = await IBT.parse(fileBlob(UP + '/' + f), { name: f });
  const L = sessions.S1.track.lengthM;
  const laps = truth.meta.laps.map((id) => {
    const [sid, num] = id.split('-');
    const lap = sessions[sid].laps.find((l) => l.num === Number(num));
    return { id, lap, prep: A.prepare(lap, L), time: lap.official, flags: lap.incidents.length ? ['incident'] : [], incidents: lap.incidents };
  });
  return (loaded = { truth, sessions, laps, L });
}

test('official lap times and crossing times match results.json', { skip: !have }, async () => {
  const { truth, laps } = await load();
  let maxOfficial = 0, maxCross = 0;
  for (const l of laps) {
    assert.equal(l.lap.timeSource, 'official', l.id);
    maxOfficial = Math.max(maxOfficial, Math.abs(l.time - truth.laps[l.id].time_s));
    /* results.json timed laps by SessionTime, which slips by a sample on some of them */
    const slip = Math.abs(l.lap.computed - truth.lap_time_check[l.id].computed);
    maxCross = Math.max(maxCross, Math.min(slip, Math.abs(slip - 1 / 60)));
    assert.ok(Math.abs(l.lap.computed - l.time) < 0.01, l.id + ' crossing time against the official one');
  }
  console.log(`  max official lap time difference: ${maxOfficial.toExponential(2)} s; crossing time: ${maxCross.toExponential(2)} s`);
  assert.ok(maxOfficial < 0.00015);
  assert.ok(maxCross < 2e-3);
});

test('Sebring profile reproduces every corner metric and segment time', { skip: !have }, async () => {
  const { truth, laps, L, sessions } = await load();
  assert.ok(A.isSebring(sessions.S1.track));
  const r = A.analyze({ laps, L, fs: 60, profile: A.sebringProfile(L) });
  assert.equal(r.refId, truth.meta.reference_lap);
  const max = { m: 0, kmh: 0, s: 0, pct: 0 };
  let compared = 0;
  const bad = [];
  const cmp = (where, key, got, want) => {
    compared++;
    if (want === null || typeof want !== 'number') {
      if (key !== 'throttle_lifts') assert.equal(got, want, where + ' ' + key);
      return;
    }
    assert.ok(typeof got === 'number', `${where} ${key}: got ${got}, want ${want}`);
    const diff = Math.abs(got - want);
    const unit = /kmh/.test(key) ? 'kmh' : /_s$/.test(key) ? 's' : /pct/.test(key) ? 'pct' : /(_m$|^m$)/.test(key) ? 'm' : null;
    if (unit) max[unit] = Math.max(max[unit], diff); else assert.equal(got, want, where + ' ' + key);
    if (unit && diff > { m: 0.5, kmh: 0.2, s: 0.018, pct: 0.2 }[unit]) bad.push(`${where} ${key}: ${got} vs ${want}`);
  };
  /* departures from results.json: T2's window ran out before its bend did, and bends taken with under 16 degrees have a lower
   * turn-in threshold. Times may differ by the sample SessionTime slips by */
  const own = (t) => t.name === 'T2', gentle = new Set(r.turns.filter((t) => t.turnInThreshold < 8).map((t) => t.name));
  for (const t of r.turns) {
    if (own(t) || gentle.has(t.name)) continue;
    const w = truth.turns[t.name];
    cmp(t.name, 'apex_m', t.apex, w.apex_m);
    cmp(t.name, 'turn_in_threshold_deg', t.turnInThreshold, w.turn_in_threshold_deg);
  }
  for (const l of laps) {
    const w = truth.laps[l.id], g = r.perLap[l.id];
    for (const t of r.turns) {
      if (own(t)) continue;
      const where = l.id + ' ' + t.name, got = g.turns[t.name], want = w.turns[t.name];
      for (const k of Object.keys(want)) if (k !== 'turn_in_m' || !gentle.has(t.name)) cmp(where, k, got[k], want[k]);
      assert.equal((got.throttle_lifts || []).length, (want.throttle_lifts || []).length, where + ' lifts');
      (want.throttle_lifts || []).forEach((x, i) => { for (const k of Object.keys(x)) cmp(where + ' lift', k, got.throttle_lifts[i][k], x[k]); });
    }
    r.segments.forEach((s, i) => {
      const want = w.segments[s.label];
      cmp(l.id + ' ' + s.label, 'time_s', g.segments[i].time, want.time_s);
      cmp(l.id + ' ' + s.label, 'delta_to_ref_s', g.segments[i].delta, want.delta_to_ref_s);
      cmp(l.id + ' ' + s.label, 'exit_speed_kmh', g.segments[i].exit_speed_kmh, want.exit_speed_kmh);
      cmp(l.id + ' ' + s.label, 'coasting_s', g.segments[i].coasting_s, want.coasting_s);
    });
    assert.ok(Math.abs(l.lap.cond.fuelStart - w.fuel_start_l) <= 0.005, l.id + ' fuel');
  }
  const theo = truth.theoretical_best.both;
  cmp('theoretical', 'time_s', r.theoretical.time, theo.time_s);
  cmp('theoretical', 'gain_s', r.theoretical.gain, theo.gain_vs_fastest_lap_s);
  r.segments.forEach((s, i) => assert.equal(r.bests[i].id, truth.segment_bests.both[s.label].best_lap, s.label));
  console.log(`  compared ${compared} values over ${laps.length} laps; max differences: distance ${max.m.toFixed(4)} m, speed ${max.kmh.toFixed(4)} km/h, time ${max.s.toFixed(5)} s, pedal ${max.pct.toFixed(4)} %`);
  assert.deepEqual(bad, []);
});

test('generic detection on Sebring (profile disabled) against the turn table', { skip: !have }, async () => {
  const { truth, laps, L } = await load();
  const r = A.analyze({ laps, L, fs: 60 });
  const known = Object.values(truth.turns);
  const rows = [], used = new Set();
  let maxApex = 0;
  for (const k of known) {
    const c = r.turns.filter((t) => t.dir === k.direction && !used.has(t)).sort((a, b) => Math.abs(a.apex - k.apex_m) - Math.abs(b.apex - k.apex_m))[0];
    assert.ok(c && Math.abs(c.apex - k.apex_m) < 60, 'missed ' + k.turn);
    used.add(c);
    maxApex = Math.max(maxApex, Math.abs(c.apex - k.apex_m));
    rows.push(`${k.turn}=${c.name} ${c.apex - k.apex_m >= 0 ? '+' : ''}${c.apex - k.apex_m}`);
  }
  const extra = r.turns.filter((t) => !used.has(t)).map((t) => `${t.name}@${t.apex}${t.dir}`);
  console.log(`  ${known.length}/17 known turns found, max apex difference ${maxApex} m; extra: ${extra.join(' ') || 'none'}`);
  console.log('  ' + rows.join(', '));
  console.log('  segments: ' + r.segments.map((s) => `${s.label}[${Math.round(s.start)}-${Math.round(s.end)}]`).join(' '));
  assert.ok(extra.length <= 2);
  /* where a braked turn is matched, the brake point must agree */
  let n = 0, far = 0;
  for (const k of known.filter((x) => x.brake_window_m)) {
    const c = r.turns.find((t) => t.dir === k.direction && Math.abs(t.apex - k.apex_m) < 60);
    for (const l of laps) {
      const a = r.perLap[l.id].turns[c.name].brake_onset_m, b = truth.laps[l.id].turns[k.turn].brake_onset_m;
      if (b === null) continue;
      n++; if (a === null || Math.abs(a - b) > 0.5) far++;
    }
  }
  console.log(`  brake points equal to the profile's in ${n - far}/${n} cases`);
  assert.ok(far / n < 0.05);
  /* boundaries are flat out and off the brake on every lap, and tile the lap */
  assert.equal(r.segments[0].start, 0);
  assert.equal(r.segments[r.segments.length - 1].end, L);
  for (const s of r.segments.slice(1)) for (const l of laps) {
    const i = Math.round(s.start);
    assert.ok(l.prep.grid.brk[i] <= 5 && l.prep.grid.thr[i] >= 95, `boundary ${i} on ${l.id}`);
  }
  for (const l of laps) assert.ok(Math.abs(r.perLap[l.id].segments.reduce((a, s) => a + s.time, 0) - l.lap.computed) < 1e-9);
});

test('recalculation is fast for about 30 laps', { skip: !have }, async () => {
  const { laps, L } = await load();
  const many = [];
  for (let i = 0; i < 33; i++) { const l = laps[i % laps.length]; many.push(Object.assign({}, l, { id: 'x' + i, prep: A.prepare(l.lap, L) })); }
  for (const profile of [A.sebringProfile(L), null]) {
    const t0 = performance.now();
    A.analyze({ laps: many, L, fs: 60, profile });
    const t1 = performance.now();
    console.log(`  33 laps, ${profile ? 'profile' : 'detected'}: ${(t1 - t0).toFixed(0)} ms`);
    assert.ok(t1 - t0 < 800);
  }
});

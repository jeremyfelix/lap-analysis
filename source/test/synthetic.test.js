'use strict';
const test = require('node:test');
const assert = require('node:assert');
const IBT = require('../src/ibt.js');
const A = require('../src/analysis.js');
const { makeIbt, TRACKS, arc } = require('./make-ibt.js');

const blob = (buf) => new Blob([buf]);
const parse = (buf, name = 'x.ibt') => IBT.parse(blob(buf), { name });

async function analyse(layout, opts) {
  const s = await parse(makeIbt(layout, Object.assign({ pace: [1, 0.99, 0.985] }, opts)).buffer);
  const L = s.track.lengthM, flags = A.flagLaps(s.laps);
  const laps = s.laps.map((lap, i) => ({ id: 'l' + lap.key, lap, prep: A.prepare(lap, L), time: lap.official, flags: flags[i].flags, incidents: lap.incidents }))
    .filter((_, i) => flags[i].defaultSelected);
  const r = A.analyze({ laps, L, fs: s.fs });
  /* invariants for every track */
  assert.equal(r.segments[0].start, 0);
  assert.equal(r.segments[r.segments.length - 1].end, L);
  r.segments.forEach((g, i) => { assert.ok(g.end > g.start); if (i) assert.equal(g.start, r.segments[i - 1].end); });
  for (const l of laps) {
    assert.ok(Math.abs(r.perLap[l.id].segments.reduce((a, g) => a + g.time, 0) - l.lap.computed) < 1e-9);
    assert.ok(Math.abs(l.time - l.lap.computed) < 0.02);
  }
  assert.equal(new Set(r.segments.map((g) => g.label)).size, r.segments.length);
  return { s, r, laps, L };
}
const dirs = (r) => r.turns.map((t) => t.dir).join('');
const tm = (x, t, lap = 0) => x.r.perLap[x.laps[lap].id].turns[t.name];

test('oval: two braked left corners', async () => {
  const x = await analyse(TRACKS.oval);
  assert.equal(x.laps.length, 3);
  assert.equal(dirs(x.r), 'LL');
  for (const t of x.r.turns) {
    const m = tm(x, t);
    assert.ok(m.brake_onset_m > 0 && m.brake_release_m > m.brake_onset_m && m.full_throttle_m !== null, JSON.stringify(m));
    assert.ok(Math.abs(m.min_speed_kmh - Math.sqrt(18 * 150) * 3.6) < 2);
  }
});

test('lap without any braking still has corners and segments', async () => {
  const x = await analyse(TRACKS.flatOval, { vmax: 60, aLat: 30 });
  assert.equal(dirs(x.r), 'LL');
  assert.ok(x.r.segments.length >= 2);
  for (const t of x.r.turns) { const m = tm(x, t); assert.equal(m.brake_onset_m, null); assert.equal(m.throttle_pickup_m, null); }
});

test('corner across the start/finish line', async () => {
  const x = await analyse(TRACKS.acrossLine);
  assert.equal(x.r.turns.length, 2, JSON.stringify(x.r.turns.map((t) => t.apexLap)));
  const t = x.r.turns.find((u) => u.wraps);
  assert.ok(t && Math.min(t.apexLap, x.L - t.apexLap) < 40);
  for (let i = 0; i < 2; i++) {
    const m = tm(x, t, i);
    assert.ok(m.brake_onset_m > x.L - 250, 'brakes before the line: ' + m.brake_onset_m);
    assert.ok(m.full_throttle_m !== null && m.full_throttle_m < 200, 'full throttle after the line: ' + m.full_throttle_m);
    assert.ok(Math.abs(m.min_speed_kmh - Math.sqrt(18 * 40) * 3.6) < 2);
  }
  /* the recording stops 120 m after the last line, short of the exit point of the corner each lap ends in */
  const first = x.laps[0].prep, ends = A.turnInfo(A.detectCorners(first).corners, first).find((u) => u.wraps);
  assert.ok(ends.exit > x.L, 'exit ' + ends.exit);
  const exits = x.laps.map((l) => A.turnMetrics(l.prep, ends, x.s.fs).exit_speed_kmh);
  assert.ok(exits[0] > 150 && exits[2] === null, 'no made-up exit speed: ' + exits);
});

test('chicane is two corners of opposite direction', async () => {
  const x = await analyse(TRACKS.chicane);
  assert.equal(dirs(x.r), 'LRLLL');
  assert.ok(x.r.turns[1].apex - x.r.turns[0].apex < 60);
});

test('short track', async () => {
  const x = await analyse(TRACKS.short, { laps: 4 });
  assert.equal(dirs(x.r), 'LL');
  assert.ok(x.L < 450);
});

test('no corners at all', async () => {
  const x = await analyse([[1000, 0]]);
  assert.equal(x.r.turns.length, 0);
  assert.equal(x.r.segments.length, 4);
});

test('missing optional channels fall back or stay blank', async () => {
  const x = await analyse(TRACKS.oval, { omit: ['ThrottleRaw', 'PlayerCarMyIncidentCount', 'OnPitRoad', 'WindVel', 'WindDir', 'TrackTempCrew', 'TrackTemp', 'AirTemp',
    'FuelLevel', 'SteeringWheelAngle', 'Gear', 'LapLastLapTime', 'PlayerTrackSurface', 'Lat', 'Lon', 'Lap', 'SessionNum', 'SessionTick'] });
  assert.equal(x.laps.length, 3);
  assert.deepEqual(x.s.laps.map((l) => l.num), [1, 2, 3]);
  assert.equal(x.s.laps[0].timeSource, 'crossing');
  assert.equal(x.s.laps[0].cond.windVel, null);
  assert.equal(x.s.laps[0].cond.trackTemp, null);
  assert.equal(x.s.hasLatLon, false);
  assert.equal(dirs(x.r), 'LL');
  assert.equal(tm(x, x.r.turns[0]).turn_in_m, null);
  assert.equal(tm(x, x.r.turns[0]).gear_at_min_speed, null);
  const noYawRate = await analyse(TRACKS.oval, { omit: ['YawRate'] });
  assert.equal(dirs(noYawRate.r), 'LL');
});

test('record count 0 or wrong, and a truncated last record', async () => {
  const full = await parse(makeIbt(TRACKS.oval).buffer);
  for (const recordCount of [0, 17, 1e9]) assert.equal((await parse(makeIbt(TRACKS.oval, { recordCount }).buffer)).laps.length, full.laps.length);
  const made = makeIbt(TRACKS.oval, { recordCount: 0 });
  const cutAt = made.bufOff + made.bufLen * Math.floor(made.records * 0.8) + 7;
  const s = await parse(made.buffer.subarray(0, cutAt));
  assert.equal(s.laps.length, 2);
  assert.match(s.warnings.join(), /incomplete/);
});

test('wrong, short and unusable files are explained', async () => {
  const good = makeIbt(TRACKS.oval);
  await assert.rejects(parse(Buffer.from('just some text, nothing like telemetry\n'.repeat(100))), /not an iRacing/);
  await assert.rejects(parse(Buffer.alloc(10)), /not an iRacing/);
  await assert.rejects(parse(Buffer.alloc(5000)), /not an iRacing/);
  await assert.rejects(parse(good.buffer.subarray(0, 600)), /truncated/);
  await assert.rejects(parse(good.buffer.subarray(0, good.bufOff)), /truncated/);
  await assert.rejects(parse(good.buffer.subarray(0, good.bufOff + good.bufLen * 100)), /truncated and holds no usable lap/);
  assert.equal((await parse(good.buffer.subarray(0, good.bufOff + good.bufLen * 500))).partials.length, 1);
  await assert.rejects(parse(makeIbt(TRACKS.oval, { omit: ['Brake'] }).buffer), /Missing channels.*Brake/);
});

test('start time comes from the header, else the file name', async () => {
  const a = await parse(makeIbt(TRACKS.oval, { startDate: 1798326016 }).buffer, 'car_track_2020-01-01_01-02-03.ibt');
  assert.equal(a.start, 1798326016000);
  const b = await parse(makeIbt(TRACKS.oval, { startDate: 0 }).buffer, 'car_track_2026-01-02_10-11-12.ibt');
  assert.equal(b.start, new Date(2026, 0, 2, 10, 11, 12).getTime());
  assert.equal(b.startSource, 'file name');
});

test('pit road, stop, tow, incident and slow laps are flagged, not dropped', async () => {
  const s = await parse(makeIbt(TRACKS.oval, {
    laps: 8, pace: [1, 1, 1, 0.85, 1, 1, 1, 0.95],
    mutate(row, { lap, s: dist, L }) {
      const at = dist - lap * L;
      if (lap === 1 && at > 100 && at < 200) row.OnPitRoad = 1;
      if (lap === 2 && at > 100 && at < 102) row.Speed = 3;
      if (lap === 4 && at > 100) row.PlayerCarMyIncidentCount = 1;
      if (lap > 4) row.PlayerCarMyIncidentCount = 1;
      if (lap === 7 && at > 100) row.PlayerCarMyIncidentCount = 2; /* off the pace */
      if (lap === 5 && at > 300 && at < 700) row.LapDistPct = (at + 400) / L; /* skipped forward */
    }
  }).buffer);
  const f = A.flagLaps(s.laps).map((x) => x.flags.join('+'));
  assert.deepEqual(f.slice(0, 6), ['', 'pit', 'stop', 'slow', 'incident', 'reset']);
  assert.equal(f[7], 'incident');
  const ticked = (withIncidents) => A.flagLaps(s.laps, withIncidents).map((x) => x.defaultSelected);
  assert.deepEqual(ticked().slice(0, 6), [true, false, false, false, false, false]);
  assert.deepEqual(ticked(true).slice(0, 6), [true, false, false, false, true, false]);
  assert.deepEqual([ticked()[7], ticked(true)[7]], [false, false]);
});

test('a tow back to the pits is not counted as a lap', async () => {
  const s = await parse(makeIbt(TRACKS.oval, {
    laps: 4,
    mutate(row, { lap, s: dist, L }) { if (lap === 1 && dist - L > 1400) row.LapDistPct = 0.05 + (dist - L - 1400) / L; }
  }).buffer);
  assert.ok(s.laps.length >= 2 && s.laps.every((l) => l.official > 20), JSON.stringify(s.laps.map((l) => l.official)));
});

test('brake board counts down to one fixed point per corner', async () => {
  /* four 90 degree corners of 60 m radius, 500 m apart */
  const side = [[500, 0], arc(90, 60)], bendLen = Math.round(Math.PI * 30);
  const check = (x, from, starts) => {
    assert.equal(x.r.turns.length, starts.length);
    x.r.turns.forEach((t, k) => {
      assert.equal(t.board.from, from);
      assert.ok(Math.abs(t.board.m - starts[k]) < 20, 'zero ' + t.board.m + ', bend at ' + starts[k]);
      for (let i = 0; i < x.laps.length; i++) {
        const m = tm(x, t, i), board = A.brakeBoard(t, m, x.L);
        assert.ok(board > 0 && Math.abs(board - (t.board.m - m.brake_onset_m)) < 0.11, String(board));
      }
    });
  };
  const layout = [...side, ...side, ...side, ...side], starts = [0, 1, 2, 3].map((k) => 500 + k * (500 + bendLen));
  check(await analyse(layout), 'turn_in', starts);
  /* no steering channel: the start of the bend instead */
  check(await analyse(layout, { omit: ['SteeringWheelAngle'] }), 'bend', starts);
  /* in a long corner the turn-in counts however far on the tightest point is */
  check(await analyse(TRACKS.oval), 'turn_in', [400, 800 + Math.round(Math.PI * 150)]);
});

test('brake board across the start/finish line, after the zero point, and without braking', async () => {
  const x = await analyse(TRACKS.acrossLine);
  const t = x.r.turns.find((u) => u.wraps);
  for (let i = 0; i < 2; i++) { const b = A.brakeBoard(t, tm(x, t, i), x.L); assert.ok(b > 0 && b < 250, String(b)); }
  const over = { board: { m: 10 } };
  assert.equal(A.brakeBoard(over, { brake_onset_m: 950 }, 1000), 60);
  assert.equal(A.brakeBoard(over, { brake_onset_m: 25 }, 1000), -15);
  assert.equal(A.brakeBoard(over, { brake_onset_m: null }, 1000), null);
});

/* ---------- racing line ---------- */
const prepped = async (layout, opts) => {
  const s = await parse(makeIbt(layout, opts).buffer);
  return { s, P: A.prepare(s.laps[1], s.track.lengthM) };
};

test('a lap run to the side is offset by that much, left positive, through the corners too', async () => {
  for (const side of [2, -3]) {
    const a = await prepped(TRACKS.chicane, { startDate: 1798000000, offset: 0 }), b = await prepped(TRACKS.chicane, { startDate: 1798100000, offset: side, pace: [0.95] });
    assert.ok(Math.abs(b.s.origin.lat - a.s.origin.lat) + Math.abs(b.s.origin.lon - a.s.origin.lon) > 1e-6, 'each session has its own origin');
    const off = A.lineOffset(a.P, b.P, A.originShift(b.s, a.s));
    assert.equal(off.length, a.P.D.length);
    off.forEach((v, i) => assert.ok(Math.abs(v - side) < 0.15, side + ' m, got ' + v + ' at ' + i));
  }
});

test('a stopped car and the ends of the lap give no NaN', () => {
  const fake = (xs, dy) => ({ D: xs.map((_, i) => i), grid: { x: Float64Array.from(xs), y: Float64Array.from(xs, () => dy) } });
  /* parked for the first and a middle stretch, then heading east: left is north */
  const xs = [...Array(10).fill(0), 1, 2, 3, 4, 5, 6, 7, 8, ...Array(12).fill(8), 9, 10, 11, 12];
  const off = A.lineOffset(fake(xs, 0), fake(xs, 1.5), { x: 0, y: 0 });
  off.forEach((v) => assert.equal(v, 1.5));
});

test('moving coordinates from one session origin to another', () => {
  const s = (id, origin) => ({ id, origin });
  const to = s('a', { lat: 45, lon: 7 });
  /* 0.001 degrees of latitude is 111.19 m; of longitude at 45 degrees, 78.63 m */
  const d = A.originShift(s('b', { lat: 45.001, lon: 7.001 }), to);
  assert.ok(Math.abs(d.y - 111.19) < 0.01 && Math.abs(d.x - 78.63) < 0.01, JSON.stringify(d));
  assert.deepEqual(A.originShift(s('a'), s('a')), { x: 0, y: 0 });
  assert.equal(A.originShift(s('b'), to), null);
  assert.equal(A.originShift(to, s('b', null)), null);
});

test('a file without position has no origin', async () => {
  assert.equal((await parse(makeIbt(TRACKS.oval, { omit: ['Lat', 'Lon'] }).buffer)).origin, null);
});

test('gain rate is positive where the second lap loses time', () => {
  const D = Array.from({ length: 401 }, (_, i) => i);
  const lap = (f) => ({ D, grid: { t: Float64Array.from(D, f) } });
  /* a second lost evenly between 100 and 200 m, half a second won back between 300 and 350 m */
  const r = A.gainRate(lap((d) => d / 50), lap((d) => d / 50 + Math.max(0, Math.min(1, (d - 100) / 100)) - Math.max(0, Math.min(0.5, (d - 300) / 100))));
  assert.ok(Math.abs(r[150] - 1) < 1e-9 && Math.abs(r[325] + 1) < 1e-9 && Math.abs(r[50]) < 1e-9 && Math.abs(r[0]) < 1e-9 && Math.abs(r[400]) < 1e-9, [r[150], r[325], r[400]].join());
});

/* ---------- consistency ---------- */
test('consistency: medians, sample spread, nulls and distances either side of the line', () => {
  const corner = (turn_in_m, pickup, exit, onset) => ({ turn_in_m, throttle_pickup_m: pickup, min_speed_kmh: 100, exit_speed_kmh: exit, brake_onset_m: onset });
  const lap = (time, c) => ({ segments: [{ time }], turns: { C1: c } });
  const result = {
    segments: [{}], turns: [{ name: 'C1', apex: 2, board: { m: 990 } }],
    perLap: { a: lap(10, corner(985, 995, 150, 890)), b: lap(11, corner(995, 5, null, 880)), c: lap(14, corner(5, 15, 160, 870)), d: lap(11, corner(null, null, null, null)) }
  };
  const r = A.consistency(result, ['a', 'b', 'c', 'd'], 1000);
  assert.deepEqual([r.segments[0].n, r.segments[0].best, r.segments[0].median, r.segments[0].loss], [4, 10, 11, 1]);
  assert.ok(Math.abs(r.segments[0].sd - Math.sqrt(3)) < 1e-12);
  const c = r.corners[0];
  for (const [key, mid] of [['turn_in_m', 995], ['throttle_pickup_m', 5], ['board', 110]]) {
    assert.deepEqual([c[key].n, c[key].median], [3, mid], key);
    assert.ok(Math.abs(c[key].sd - 10) < 1e-9, key + ' ' + c[key].sd);
  }
  assert.deepEqual(c.min_speed_kmh, { n: 4, median: 100, sd: 0 });
  assert.deepEqual(c.exit_speed_kmh, { n: 2, median: 155, sd: null });
  assert.equal(A.consistency(result, ['a', 'b'], 1000).segments[0].sd, null);
});

test('consistency at a corner that straddles the start/finish line', async () => {
  const x = await analyse(TRACKS.acrossLine);
  const i = x.r.turns.findIndex((t) => t.wraps);
  const c = A.consistency(x.r, x.laps.map((l) => l.id), x.L).corners[i];
  for (const key of ['turn_in_m', 'throttle_pickup_m']) {
    const v = c[key];
    assert.ok(v.n === 3 && v.sd < 30 && v.median >= 0 && v.median < x.L && Math.min(v.median, x.L - v.median) < 200, key + ' ' + JSON.stringify(v));
  }
});

/* ---------- stints and fuel ---------- */
const lapOf = (num, official, fuelStart, extra) => Object.assign({ num, official, flags: {}, incidents: [], cond: { fuelStart, fuelUsed: fuelStart === null ? null : 2 } }, extra);

test('stints are broken by pit, reset, refuelling and missing laps', () => {
  const laps = [lapOf(1, 100, 40), lapOf(2, 100, 38), lapOf(3, 130, 36, { flags: { pit: true } }), lapOf(4, 100, 34), lapOf(5, 100, 32),
    lapOf(6, 100, 50), lapOf(7, 101, 48), lapOf(8, 110, 46, { flags: { reset: true } }), lapOf(9, 100, 44), lapOf(11, 100, 42), lapOf(12, 100, 40)];
  const s = A.stints(laps);
  assert.deepEqual(s.map((t) => t.laps.map((l) => l.num)), [[1, 2], [4, 5], [6, 7], [9], [11, 12]]);
  assert.deepEqual(s.map((t) => t.fuelStart), [40, 34, 50, 44, 42]);
  assert.ok(s.every((t) => t.perLap === 2 && t.trend === null));
});

test('stint trend is the median slope over pace laps only', () => {
  const times = [100, 100.1, 100.2, 100.3, 103];
  const laps = times.map((t, i) => lapOf(i + 1, t, 40 - 2 * i));
  const [s] = A.stints(laps);
  assert.ok(Math.abs(s.trend - 0.1) < 1e-9, 'one poor lap does not move it: ' + s.trend);
  assert.equal(s.typical, 100.2);
  /* a lap with an incident and one over 107% are not pace laps, but keep their place in the stint */
  const more = [...laps, lapOf(6, 90, 30, { incidents: [{ d: 1 }] }), lapOf(7, 120, 28), lapOf(8, 100.7, 26)];
  const [t] = A.stints(more);
  assert.deepEqual(t.pace.map((l) => l.num), [1, 2, 3, 4, 5, 8]);
  assert.ok(Math.abs(t.trend - 0.1) < 1e-9, String(t.trend));
  assert.equal(A.stints(laps.slice(0, 4))[0].trend, null);
});

test('fuel use leaves out pit, stop, reset and laps that used nothing', () => {
  const laps = [lapOf(1, 100, 40), lapOf(2, 100, 38, { cond: { fuelStart: 38, fuelUsed: 2.4 } }), lapOf(3, 100, 35, { flags: { stop: true }, cond: { fuelStart: 35, fuelUsed: 9 } }),
    lapOf(4, 100, 30, { cond: { fuelStart: 30, fuelUsed: -20 } })];
  assert.deepEqual(A.fuelUse(laps), { n: 2, mean: 2.2, min: 2, max: 2.4 });
  assert.equal(A.fuelUse([lapOf(1, 100, null)]), null);
});

test('race fuel by laps or minutes', () => {
  assert.deepEqual(A.fuelPlan({ laps: 10, perLap: 2.5, margin: 1 }), { laps: 10, litres: 27.5 });
  /* 20 minutes at 1:30 is 13.3 laps: the fourteenth has to be finished */
  assert.deepEqual(A.fuelPlan({ minutes: 20, lapTime: 90, perLap: 2, margin: 0 }), { laps: 14, litres: 28 });
  assert.deepEqual(A.fuelPlan({ minutes: 30, lapTime: 90, perLap: 2 }), { laps: 20, litres: 40 });
  for (const bad of [{ laps: 0, perLap: 2 }, { laps: NaN, perLap: 2 }, { laps: 5, perLap: 0 }, { laps: 5 }, { minutes: 10, perLap: 2 }, { minutes: -1, lapTime: 90, perLap: 2 }, { laps: 5, perLap: 2, margin: -1 }, { perLap: 2 }]) {
    assert.equal(A.fuelPlan(bad), null, JSON.stringify(bad));
  }
});

test('stints from a file: refuelling, and no fuel channel', async () => {
  const s = await parse(makeIbt(TRACKS.oval, { laps: 6, mutate(row, { lap }) { if (lap >= 3) row.FuelLevel += 20; } }).buffer);
  const st = A.stints(s.laps);
  assert.deepEqual(st.map((t) => t.laps.length), [3, 3]);
  /* the car burns 1 L every 2 km */
  assert.ok(Math.abs(st[0].perLap - s.track.lengthM / 2000) < 0.01, String(st[0].perLap));
  const none = await parse(makeIbt(TRACKS.oval, { laps: 6, omit: ['FuelLevel'] }).buffer);
  assert.equal(A.fuelUse(none.laps), null);
  const [t] = A.stints(none.laps);
  assert.deepEqual([t.laps.length, t.fuelStart, t.perLap], [6, null, null]);
  assert.ok(t.trend !== null && t.typical > 0);
});

/* ---------- slides ---------- */
/* the yaw rate reverses for a moment, as in a slide and its catch; the path driven is untouched */
const slide = (from, to) => (row, { lap, s, L }) => { const at = s - lap * L; if (at >= from && at < to) row.YawRate = -row.Speed * 0.004; };
const HAIRPINS = [[400, 0], arc(180, 70), [400, 0], arc(180, 70)];

test('a slide in mid-corner does not split the corner', async () => {
  const clean = await analyse(HAIRPINS), slid = await analyse(HAIRPINS, { mutate: slide(500, 522) });
  assert.equal(dirs(clean.r), 'LL');
  assert.equal(dirs(slid.r), 'LL', JSON.stringify(slid.r.turns.map((t) => t.apexLap)));
  /* the other corner is found exactly where it was */
  const at = (x) => A.detectCorners(x.laps[0].prep).corners[1];
  assert.deepEqual([at(slid).s, at(slid).e, at(slid).apex], [at(clean).s, at(clean).e, at(clean).apex]);
  /* without GPS the path is worked out from the same yaw rate, so there is nothing to check it against */
  assert.equal(A.detectCorners(slid.laps[0].prep, false).corners.length, 3);
});

test('the same yaw where the path really straightens stays two corners', async () => {
  const x = await analyse([[400, 0], arc(90, 70), [30, 0], arc(90, 70), [400, 0], arc(180, 70)], { mutate: slide(515, 535) });
  assert.equal(dirs(x.r), 'LLL');
});

test('a slide in a corner across the start/finish line', async () => {
  const x = await analyse(TRACKS.acrossLine, { offset: 0, mutate(row, { lap, s, L }) { const at = s - lap * L; if (at < 9 || at > L - 9) row.YawRate = -row.Speed * 0.008; } });
  assert.equal(dirs(x.r), 'LL', JSON.stringify(x.r.turns.map((t) => t.apexLap)));
  assert.equal(A.detectCorners(x.laps[0].prep, false).corners.length, 3);
});

/* ---------- incomplete laps ---------- */
/* from distance d of lap `lap` (from 0) on, the car is towed to the pits and stays there */
const tow = (lap, d) => (row, o) => { if (o.s >= lap * o.L + d) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 }); };
const L0 = 800 + Math.round(Math.PI * 150) * 2;

test('a recording with only a little before and after its laps has no incomplete lap', async () => {
  assert.deepEqual((await parse(makeIbt(TRACKS.oval).buffer)).partials, []);
});

test('the lap out of the pits and a lap ended by a tow', async () => {
  /* starts 70% of a lap before the line, on pit road until 100 m later; towed at 60% of the fourth time round */
  const from = -0.7 * L0, mutate = (row, o) => { tow(2, 0.6 * L0)(row, o); if (o.s < from + 100) row.OnPitRoad = 1; };
  const s = await parse(makeIbt(TRACKS.oval, { from, laps: 3, mutate }).buffer);
  const L = s.track.lengthM;
  assert.equal(s.laps.length, 2);
  const [out, towed] = s.partials;
  assert.equal(s.partials.length, 2);
  assert.ok(out.partial && out.official === null && !out.flags.pit, 'pit road trimmed off');
  assert.ok(Math.abs(out.from - (0.3 * L + 100)) < 3 && out.to === L, `out lap ${out.from}–${out.to}`);
  assert.ok(towed.from === 0 && Math.abs(towed.to - 0.6 * L) < 3 && !towed.flags.pit, `towed lap ${towed.from}–${towed.to}`);
  assert.equal(new Set([...s.laps, ...s.partials].map((l) => l.key)).size, 4);
  assert.equal(out.s.t[out.n0], 0);
  /* complete laps are what they were without the extra running */
  const plain = await parse(makeIbt(TRACKS.oval, { from, laps: 3 }).buffer);
  assert.deepEqual(s.laps.map((l) => l.official), plain.laps.slice(0, 2).map((l) => l.official));

  /* a piece from the line times like the same lap driven whole; one to the line likewise, to within a sample or two */
  const P = A.prepare(towed, L), whole = A.prepare(plain.laps[2], L), one = A.prepare(out, L), ref = A.prepare(s.laps[0], L);
  for (const d of [1, 300, 900]) assert.ok(Math.abs(P.time(d) - whole.time(d)) < 1e-9, d + ': ' + P.time(d) + ' ' + whole.time(d));
  const x = Math.ceil(out.from) + 5;
  assert.ok(Math.abs((one.time(L) - one.time(x)) - (ref.time(L) - ref.time(x))) < 0.05);
  /* nothing outside what was covered */
  P.D.forEach((d, i) => assert.equal(Number.isNaN(P.grid.speed[i]), d > towed.to + 1e-6, 'at ' + d));
  one.D.forEach((d, i) => assert.equal(Number.isNaN(one.grid.t[i]), d < out.from - 1e-6, 'at ' + d));
  assert.ok(Number.isNaN(P.val('speed', 0.8 * L)) && Number.isNaN(P.time(0.8 * L)) && Number.isNaN(one.val('speed', 50)));

  const off = A.lineOffset(ref, P, { x: 0, y: 0 }), back = A.lineOffset(P, ref, { x: 0, y: 0 }), rate = A.gainRate(ref, P);
  for (const v of [off, back, rate]) v.forEach((u, i) => assert.equal(Number.isNaN(u), P.D[i] > towed.to + 1e-6, 'at ' + i));
  A.gainRate(one, P).forEach((u, i) => assert.equal(Number.isFinite(u), i >= out.from && i <= towed.to, 'at ' + i));
});

test('an incomplete lap has segment times and corner figures only for what it covers', async () => {
  const s = await parse(makeIbt(TRACKS.oval, { laps: 3, mutate: tow(2, 0.6 * L0) }).buffer);
  const plain = await parse(makeIbt(TRACKS.oval, { laps: 3 }).buffer), L = s.track.lengthM;
  const laps = plain.laps.map((lap, i) => ({ id: String(i), lap, prep: A.prepare(lap, L), time: lap.official, flags: [], incidents: [] }));
  const r = A.analyze({ laps, L, fs: s.fs });
  const m = A.partialMetrics(r, A.prepare(s.partials[0], L), s.fs), full = r.perLap['2'];
  const covered = r.segments.map((g) => g.end <= s.partials[0].to);
  assert.ok(covered.includes(true) && covered.includes(false));
  m.segments.forEach((g, i) => (covered[i] ? assert.ok(Math.abs(g.time - full.segments[i].time) < 1e-9) : assert.equal(g, null)));
  assert.deepEqual(m.turns[r.turns[0].name], full.turns[r.turns[0].name]);
  assert.equal(m.turns[r.turns[1].name], null);
});

test('the end of the recording, a short piece and a piece between two tows', async () => {
  const made = makeIbt(TRACKS.oval, { laps: 3 }), rows = (f) => made.buffer.subarray(0, made.bufOff + made.bufLen * Math.floor(made.records * f));
  const s = await parse(rows(0.85));
  assert.equal(s.partials.length, 1);
  assert.ok(s.partials[0].from === 0 && s.partials[0].to > 0.3 * s.track.lengthM && s.partials[0].to < s.track.lengthM);
  /* a tow after less than a tenth of a lap leaves nothing */
  assert.deepEqual((await parse(makeIbt(TRACKS.oval, { laps: 3, mutate: tow(2, 0.08 * L0) }).buffer)).partials, []);
  /* set down somewhere else, driven for half a lap, then towed again */
  const mid = await parse(makeIbt(TRACKS.oval, { laps: 4, mutate(row, o) { if (o.s >= 2 * o.L + 100 && o.s < 2 * o.L + 300) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1 }); tow(2, 0.75 * L0)(row, o); } }).buffer);
  const L = mid.track.lengthM;
  assert.ok(mid.partials.some((p) => Math.abs(p.from - 300) < 3 && Math.abs(p.to - 0.75 * L) < 3), JSON.stringify(mid.partials.map((p) => [p.from, p.to])));
});

test('stopping and rolling backwards in an incomplete lap gives no NaN and no extra distance', async () => {
  const s = await parse(makeIbt(TRACKS.oval, {
    laps: 3,
    mutate(row, o) {
      const at = o.s - 2 * o.L;
      /* crawl from 500 m, reading a little further back than before */
      if (at >= 500 && at < 502) Object.assign(row, { Speed: 0.5, LapDistPct: (500 - (at - 500) * 2) / o.L });
      tow(2, 900)(row, o);
    }
  }).buffer);
  const [p] = s.partials, P = A.prepare(p, s.track.lengthM);
  assert.ok(p.flags.stop && Math.abs(p.to - 900) < 3, String(p.to));
  for (let i = 0; i <= Math.floor(p.to); i++) assert.ok(Number.isFinite(P.grid.t[i]) && Number.isFinite(P.grid.speed[i]) && (!i || P.grid.t[i] >= P.grid.t[i - 1]), 'at ' + i);
});

/* the oval from 70% of a lap before the line, on pit road for the first 100 m */
const outLap = (opts, then) => Object.assign({ from: -0.7 * L0, laps: 1, mutate(row, o) { if (o.s < -0.7 * L0 + 100) row.OnPitRoad = 1; then(row, o); } }, opts);

test('a recording with only incomplete laps is read: the lap out of the pits, or that and one cut short', async () => {
  const one = await parse(makeIbt(TRACKS.oval, outLap({}, tow(0, 40))).buffer), L = one.track.lengthM;
  assert.deepEqual(one.laps, []);
  assert.equal(one.partials.length, 1);
  assert.ok(Math.abs(one.partials[0].from - (0.3 * L + 100)) < 3 && one.partials[0].to === L);
  const two = await parse(makeIbt(TRACKS.oval, outLap({}, tow(0, 0.6 * L))).buffer);
  assert.equal(two.laps.length, 0);
  assert.deepEqual(two.partials.map((p) => [Math.round(p.from / L * 10), Math.round(p.to / L * 10)]), [[4, 10], [0, 6]]);
  assert.equal(new Set(two.partials.map((p) => p.key)).size, 2);
  /* positions are measured from where the first piece starts */
  assert.ok(two.hasLatLon && two.origin.lat && two.origin.lon);
  const [a, b] = two.partials;
  assert.ok(a.s.x[a.n0] === 0 && a.s.y[a.n0] === 0);
  assert.ok(Math.hypot(b.s.x[b.n0], b.s.y[b.n0]) > 50);
  const nogps = await parse(makeIbt(TRACKS.oval, outLap({ omit: ['Lat', 'Lon'] }, tow(0, 900))).buffer);
  assert.ok(!nogps.hasLatLon && nogps.origin === null && nogps.partials.length === 2);
  assert.ok(nogps.partials.every((p) => p.s.x.every(Number.isFinite)));
});

test('a recording with no usable lap is still refused, and one with no track length needs a complete lap', async () => {
  const little = makeIbt(TRACKS.oval, { from: -0.05 * L0, laps: 1, mutate: tow(0, 0.04 * L0) });
  await assert.rejects(parse(little.buffer), (e) => e.code === 'nolaps' && /^No usable laps: /.test(e.message));
  await assert.rejects(parse(little.buffer.subarray(0, little.buffer.length - 7)), (e) => e.code === 'nolaps' && /truncated and holds no usable lap/.test(e.message));
  const unsized = makeIbt(TRACKS.oval, outLap({}, tow(0, 900))).buffer;
  unsized.write('TrackLenXXX', unsized.indexOf('TrackLength'), 'latin1');
  await assert.rejects(parse(unsized), (e) => e.code === 'nolaps' && /^No complete laps: /.test(e.message));
});

/* ---------- gears and downshifts ---------- */
/* a stored lap at 60 Hz made by hand: 40 m/s, so 2/3 m a sample; `at(i)` overrides what is given there.
 * The g readings are those of a line bending at the yaw rate, unless `turn` (rad/s) says it bends otherwise. */
function storedLap(n, at, extra) {
  const s = { t: new Float64Array(n), d: new Float64Array(n), speed: new Float32Array(n), thr: new Float32Array(n), brk: new Float32Array(n),
    steer: new Float32Array(n), gear: new Int8Array(n), yaw: new Float32Array(n), x: new Float64Array(n), y: new Float64Array(n), gLat: new Float32Array(n), gLon: new Float32Array(n) };
  for (let i = 0, course = 0; i < n; i++) {
    const { turn, ...v } = Object.assign({ speed: 40, brk: 0, steer: 0, gear: 3, yaw: 0 }, at(i));
    if (i) { s.x[i] = s.x[i - 1] + Math.cos(course) * v.speed / 60; s.y[i] = s.y[i - 1] + Math.sin(course) * v.speed / 60; }
    course += (turn === undefined ? v.yaw : turn) / 60;
    s.gLat[i] = (turn === undefined ? v.yaw : turn) * v.speed / 9.81;
    s.t[i] = i / 60; s.d[i] = i * 2 / 3;
    for (const k of Object.keys(v)) s[k][i] = v[k];
  }
  return Object.assign({ s, n0: 0, n1: n - 1 }, extra);
}

test('a short neutral is part of the shift; a long one and reverse stay', () => {
  /* 30 samples are half a second */
  const gear = (i) => (i < 60 ? 4 : i < 90 ? 0 : i < 120 ? 3 : i < 151 ? 0 : i < 180 ? 2 : i < 200 ? -1 : 1);
  const g = A.cleanGear(storedLap(220, (i) => ({ gear: gear(i) })).s);
  assert.deepEqual([g[59], g[60], g[89], g[90], g[120], g[150], g[151], g[180], g[200]], [4, 4, 4, 3, 0, 0, 2, -1, 1]);
  assert.equal(A.cleanGear({ gear: null }), null);
});

test('a downshift is reported once, at the first sample in the new gear, with what the car was doing', () => {
  /* 4 to 2 through neutral at sample 126, turning left with 0.5 rad/s at 40 m/s: 2.039 g */
  const lap = storedLap(300, (i) => ({ gear: i < 120 ? 4 : i < 126 ? 0 : 2, yaw: 0.5, steer: Math.PI / 6, brk: i < 126 ? 0 : 0.6 }));
  const [v, ...rest] = A.downshifts(lap);
  assert.equal(rest.length, 0);
  assert.deepEqual([v.from, v.to, v.m, v.t], [4, 2, 84, 2.1]);
  assert.ok(Math.abs(v.speed - 144) < 1e-6 && Math.abs(v.steer - 30) < 1e-4 && Math.abs(v.brake - 60) < 1e-4 && Math.abs(v.g - 2.0387) < 1e-3, JSON.stringify(v));
  /* turning right is the same load, and the angle keeps its sign */
  const [r] = A.downshifts(storedLap(300, (i) => ({ gear: i < 120 ? 3 : 2, yaw: -0.5, steer: -0.1 })));
  assert.ok(r.g > 2 && r.steer < 0);
});

test('the load is what the car measured, not how fast it rotates in a slide', () => {
  /* the car reads 1.019 g whichever way it is spinning */
  for (const yaw of [0.25, 1.5, -1]) {
    const [v] = A.downshifts(storedLap(100, (i) => ({ yaw, turn: 0.25, gear: i < 50 ? 3 : 2 })));
    assert.ok(Math.abs(v.g - 1.0194) < 1e-3, yaw + ': ' + v.g);
  }
  /* driving straight and then standing still is no load at all */
  const still = storedLap(60, (i) => ({ speed: i < 30 ? 40 : 0, gear: 3 }));
  assert.equal(A.corneringLimit([still]), null);
});

test('without g readings a downshift is still listed, with no load, limit or flag', () => {
  const at = (i) => ({ gear: i < 120 ? 3 : 2, yaw: 0.5, brk: 0.6 }), read = storedLap(300, at), bare = storedLap(300, at);
  bare.s.gLat = bare.s.gLon = null;
  const [v] = A.downshifts(bare);
  assert.deepEqual([v.from, v.to, v.g, Math.round(v.brake)], [3, 2, null, 60]);
  assert.equal(A.corneringLimit([bare]), null);
  assert.equal(A.classifyShift(v, 2), null);
  /* the limit comes from the laps that have readings */
  assert.equal(A.corneringLimit([bare, read]), A.corneringLimit([read]));
});

test('no downshifts to or from reverse or neutral, when slow, outside the lap, or without gears', () => {
  const lap = (gear, extra) => A.downshifts(storedLap(200, gear, extra));
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : -1 })).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : i < 160 ? 0 : 1 })).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : 4 })).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : 2, speed: 5 })).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : 2 }), { n0: 110 }).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : 2 }), { n1: 90 }).length, 0);
  assert.equal(lap((i) => ({ gear: i < 100 ? 3 : 2 }), { n0: 100 }).length, 1);
  const bare = storedLap(10, () => ({}));
  bare.s.gear = null;
  assert.deepEqual(A.downshifts(bare), []);
});

test('the limit comes from the bends alone, and turning is half of it', () => {
  /* half straight, half load rising evenly from 1.0 to 2.0 g: the 95th percentile is near 1.95 */
  const lap = storedLap(2000, (i) => ({ yaw: i >= 1000 ? (1 + (i - 1000) / 1000) * 9.81 / 40 : 0.01 }));
  assert.ok(Math.abs(A.corneringLimit([lap]) - 1.95) < 0.02, String(A.corneringLimit([lap])));
  assert.equal(A.corneringLimit([storedLap(100, () => ({}))]), null);
  assert.equal(A.TURNING_SHARE, 0.5);
  assert.equal(A.classifyShift({ g: 1.01, brake: 6 }, 2), 'turning-braking');
  assert.equal(A.classifyShift({ g: 1.01, brake: 5 }, 2), 'turning');
  assert.equal(A.classifyShift({ g: 0.99, brake: 90 }, 2), null);
  assert.equal(A.classifyShift({ g: 3, brake: 90 }, null), null);
});

test('a shift belongs to the next corner exit, round the lap', () => {
  const turns = [{ exit: 1040 }, { exit: 400 }, { exit: 800 }];
  /* the first corner's exit is 40 m past the line of a 1000 m lap */
  assert.deepEqual([30, 40, 41, 400, 401, 799, 801, 999].map((m) => A.cornerAfter(m, turns, 1000)), [0, 0, 1, 1, 2, 2, 0, 0]);
});

test('the stepped gear never takes a value between gears, and stops with the data', async () => {
  const mutate = (row, o) => { row.Gear = o.s - o.lap * o.L < 600 ? 5 : 2; tow(2, 0.6 * L0)(row, o); };
  const s = await parse(makeIbt(TRACKS.oval, { laps: 3, mutate, accel: true }).buffer), L = s.track.lengthM;
  const P = A.prepare(s.laps[1], L), half = A.prepare(s.partials[0], L);
  assert.deepEqual([...new Set(P.grid.gearStep)].sort(), [2, 5]);
  assert.ok(P.grid.gearStep[598] === 5 && P.grid.gearStep[601] === 2);
  assert.ok(half.grid.gearStep[100] === 5 && Number.isNaN(half.grid.gearStep[Math.ceil(0.6 * L) + 5]));
  const shifts = A.downshifts(s.partials[0]);
  assert.ok(shifts.length === 1 && shifts[0].g >= 0 && Math.abs(shifts[0].m - 600) < 2 && shifts[0].from === 5 && shifts[0].to === 2, JSON.stringify(shifts));
  const none = await parse(makeIbt(TRACKS.oval, { omit: ['Gear'] }).buffer);
  assert.equal(A.prepare(none.laps[0], L).grid.gearStep, null);
  assert.deepEqual(A.downshifts(none.laps[0]), []);
});

/* ---------- track edges ---------- */
const sourcesOf = (sessions, frame) => sessions.flatMap((x) => [...x.laps, ...x.partials].map((l) => ({ s: l.s, n0: l.n0, n1: l.n1, shift: A.originShift(x, frame) })));
const drive = (offset, surface, more) => parse(makeIbt(TRACKS.chicane, Object.assign({ offset, surface: surface || {} }, more)).buffer);
/* how far the measured edges are from the true ones, over the measured stations */
function edgeError(E, truth, usual) {
  const worst = [0, 0];
  [E.left, E.right].forEach((v, side) => v.forEach((o, i) => {
    /* offsets are from the reference line, which itself runs `usual` left of the layout */
    if (!Number.isNaN(o)) worst[side] = Math.max(worst[side], Math.abs(o + usual(i) - (side ? -truth : truth)));
  }));
  return worst;
}
const chicaneL = TRACKS.chicane.reduce((a, [len]) => a + Math.round(len), 0);

test('a lap along each white line gives both edges the whole way round, across sessions with different origins', async () => {
  /* the racing lap runs on the middle, then one file along each line */
  const racing = await drive(0, {}, { laps: 2 });
  const left = await drive(6, {}, { laps: 1, startDate: 1780000100 }), right = await drive(-6, {}, { laps: 1, startDate: 1780000200 });
  assert.ok(Math.abs(left.origin.lat - right.origin.lat) * 111195 > 5, 'the origins differ');
  const ref = A.prepare(racing.laps[0], racing.track.lengthM);
  const E = A.trackEdges(ref, sourcesOf([racing, left, right], racing));
  assert.ok(E.painted && E.coverage.left > 0.99 && E.coverage.right > 0.99, JSON.stringify(E.coverage));
  assert.ok(!Number.isNaN(E.left[0]) && E.left[0] === E.left[E.left.length - 1], 'round the line');
  const worst = edgeError(E, 6, () => 0);
  assert.ok(worst[0] < 0.2 && worst[1] < 0.2, String(worst));
  assert.equal(E.left.length, ref.D.length);
});

test('kerb contact alone places the edge on the side it happened, and nowhere else', async () => {
  /* the left wheels are a little over the line between 100 and 300 m, the right ones between 600 and 800 m */
  const offset = (at) => (at > 100 && at < 300 ? 5.5 : at > 600 && at < 800 ? -5.5 : 0);
  const s = await drive(offset, {}, { laps: 3 }), mid = await drive(0, {}, { laps: 3, startDate: 1780000100 });
  const ref = A.prepare(mid.laps[0], mid.track.lengthM);
  const E = A.trackEdges(ref, sourcesOf([s, mid], mid));
  /* with no paint met, a wheel 0.8 m out is taken as the edge: 6.3 here for a true 6 */
  assert.ok(Math.abs(E.left[200] - 6.3) < 0.1 && Math.abs(E.right[700] + 6.3) < 0.1, E.left[200] + ' ' + E.right[700]);
  assert.ok(Number.isNaN(E.right[200]) && Number.isNaN(E.left[700]) && Number.isNaN(E.left[450]) && Number.isNaN(E.right[1500]), 'gaps stay');
  assert.ok(E.coverage.left < 0.15 && E.coverage.right < 0.15, JSON.stringify(E.coverage));
});

test('where paint and a kerb were both met, the kerb contacts are moved onto the paint', async () => {
  const on = await drive(6, {}, { laps: 1, startDate: 1780000100 }), mid = await drive(0, {}, { laps: 2 });
  /* 5.7 m out: the wheel, 0.8 m further, is on the kerb, which alone would read 6.5 */
  const kerb = await drive(5.7, {}, { laps: 2, startDate: 1780000200 });
  const E = A.trackEdges(A.prepare(mid.laps[0], mid.track.lengthM), sourcesOf([mid, on, kerb], mid));
  assert.ok(Math.abs(E.kerbShift - 0.5) < 0.1, String(E.kerbShift));
  assert.ok(edgeError(E, 6, () => 0)[0] < 0.2);
});

test('run-off, a spin, paint across the track and a kerb met from outside leave the edges alone', async () => {
  const good = [await drive(0, {}, { laps: 3 }), await drive(6, {}, { laps: 1, startDate: 1780000100 }), await drive(-6, {}, { laps: 1, startDate: 1780000200 })];
  /* off to 9 m, where the right wheels are on the far side of the left kerb; further off still; a spin over the line */
  const wild = (at) => (at > 100 && at < 200 ? 7.6 : at > 300 && at < 400 ? 12 : 0);
  const mutate = (row, { s }) => {
    const at = s % chicaneL;
    /* a painted grid box, a metre long, across the middle */
    if (at > 50 && at < 51) row.PlayerTrackSurfaceMaterial = 9;
    if (at > 700 && at < 740) Object.assign(row, { PlayerTrackSurfaceMaterial: 9, YawRate: 3 });
  };
  const bad = await drive(wild, {}, { laps: 2, startDate: 1780000300, mutate });
  const ref = A.prepare(good[0].laps[0], good[0].track.lengthM);
  const E = A.trackEdges(ref, sourcesOf([...good, bad], good[0]));
  const worst = edgeError(E, 6, () => 0);
  assert.ok(worst[0] < 0.2 && worst[1] < 0.2 && E.coverage.left > 0.99 && E.coverage.right > 0.99, worst + ' ' + JSON.stringify(E.coverage));
});

test('without paint the edge is where tarmac gives way; without surface channels there are no edges', async () => {
  const weave = (at, lap) => 5.6 + 0.8 * Math.sin(at / 10 + lap * 1.6);
  const mid = await drive(0, { paint: false, kerbs: 0 }, { laps: 2 }), s = await drive(weave, { paint: false, kerbs: 0 }, { laps: 4, startDate: 1780000100 });
  const E = A.trackEdges(A.prepare(mid.laps[0], mid.track.lengthM), sourcesOf([mid, s], mid));
  assert.ok(!E.painted && E.coverage.left > 0.2 && E.coverage.right === 0, JSON.stringify(E.coverage));
  assert.ok(edgeError(E, 6, () => 0)[0] < 0.35, String(edgeError(E, 6, () => 0)));
  const plain = await parse(makeIbt(TRACKS.chicane, {}).buffer);
  assert.equal(plain.laps[0].s.mat, null);
  assert.equal(plain.laps[0].s.kerb, null);
  assert.equal(A.trackEdges(A.prepare(plain.laps[0], plain.track.lengthM), sourcesOf([plain], plain)), null);
});

test('the surface is stored per sample: off track marked, pit road ignored, wheels by side', async () => {
  const mutate = (row, { s }) => {
    const at = s % chicaneL;
    if (at > 100 && at < 110) Object.assign(row, { PlayerTrackSurface: 0, PlayerTrackSurfaceMaterial: 15 });
    if (at > 200 && at < 210) Object.assign(row, { OnPitRoad: 1 });
    if (at > 300 && at < 310) Object.assign(row, { TireLF_RumblePitch: 30 });
    if (at > 400 && at < 410) Object.assign(row, { TireRR_RumblePitch: 30 });
  };
  const s = await drive(0, {}, { laps: 1, mutate }), lap = s.laps[0];
  const at = (d) => lap.s.d.findIndex((v) => v >= d);
  assert.deepEqual([50, 105, 205].map((d) => lap.s.mat[at(d)]), [1, 79, -1]);
  assert.deepEqual([50, 305, 405].map((d) => lap.s.kerb[at(d)]), [0, 1, 2]);
});

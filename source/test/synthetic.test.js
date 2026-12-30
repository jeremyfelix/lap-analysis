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
  /* the recording stops 120 m after the last line, short of that corner's exit point */
  const exits = x.laps.map((_, i) => tm(x, t, i).exit_speed_kmh);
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
  await assert.rejects(parse(good.buffer.subarray(0, good.bufOff + good.bufLen * 500)), /truncated and holds no complete lap/);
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
  /* no steering channel, or a turn-in too far from the apex: the start of the bend instead */
  check(await analyse(layout, { omit: ['SteeringWheelAngle'] }), 'bend', starts);
  check(await analyse(TRACKS.oval), 'bend', [400, 800 + Math.round(Math.PI * 150)]);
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

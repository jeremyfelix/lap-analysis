'use strict';
/* Writes small synthetic .ibt files: a point car driven round a track made of straights and arcs.
 * layout: [[length_m, radius_m]] with radius > 0 for a left turn, < 0 for a right turn, 0 for straight. */
const VARS = [
  ['SessionTime', 5], ['SessionTick', 2], ['SessionNum', 2], ['Lap', 2], ['LapDistPct', 4], ['Speed', 4], ['ThrottleRaw', 4], ['Throttle', 4], ['Brake', 4],
  ['SteeringWheelAngle', 4], ['Gear', 2], ['YawRate', 4], ['Yaw', 4], ['Lat', 5], ['Lon', 5], ['FuelLevel', 4], ['TrackTemp', 4], ['TrackTempCrew', 4],
  ['AirTemp', 4], ['WindVel', 4], ['WindDir', 4], ['PlayerCarMyIncidentCount', 2], ['LapLastLapTime', 4], ['OnPitRoad', 1], ['PlayerTrackSurface', 2]];
/* only with opts.accel */
const ACCEL = [['LatAccel', 4], ['LongAccel', 4]];
/* only with opts.surface */
const SURFACE = [['PlayerTrackSurfaceMaterial', 2], ['TireLF_RumblePitch', 4], ['TireLR_RumblePitch', 4], ['TireRF_RumblePitch', 4], ['TireRR_RumblePitch', 4]];
/* only with opts.slip */
const SLIP = [['LFspeed', 4], ['RFspeed', 4], ['LRspeed', 4], ['RRspeed', 4], ['VelocityX', 4], ['VelocityY', 4]];
/* only with opts.wet */
const WET = [['TrackWetness', 2], ['Precipitation', 4], ['PlayerTireCompound', 2]];
const SIZE = { 1: 1, 2: 4, 4: 4, 5: 8 };
const arc = (deg, r) => [Math.abs(deg) * Math.PI / 180 * Math.abs(r), Math.sign(deg) * r];

function profile(layout, vmax, aLat, accel, decel) {
  const k = [];
  for (const [len, r] of layout) for (let i = 0; i < Math.round(len); i++) k.push(r ? 1 / r : 0);
  const L = k.length, v = k.map((c) => (c ? Math.min(vmax, Math.sqrt(aLat / Math.abs(c))) : vmax));
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < 2 * L; i++) v[i % L] = Math.min(v[i % L], Math.sqrt(v[(i - 1) % L] ** 2 + 2 * accel));
    for (let i = 2 * L; i > 0; i--) v[i % L] = Math.min(v[i % L], Math.sqrt(v[(i + 1) % L] ** 2 + 2 * decel));
  }
  return { k, v, L };
}

/* position and heading at every metre of the layout, made to close */
function centreline(k) {
  const pts = [{ x: 0, y: 0, h: 0 }];
  for (const c of k) { const p = pts[pts.length - 1], mid = p.h + c / 2; pts.push({ x: p.x + Math.cos(mid), y: p.y + Math.sin(mid), h: p.h + c }); }
  const end = pts[pts.length - 1], L = k.length;
  return pts.map((p, i) => ({ x: p.x - end.x * i / L, y: p.y - end.y * i / L, h: p.h }));
}

/* opts: laps, hz, vmax, aLat, pace (per-lap speed factor), omit [names], recordCount, startDate, track, car, carPath,
 * mutate(row, {lap, s, L, i}) to inject pit road, stops, tows, incidents, refuelling,
 * from: distance the recording starts at, before (negative) the first line crossing (-150),
 * offset: metres the car runs to the left of the layout, a number or (distance in lap, lap) => number. With it, positions
 * come from the layout itself (closing error spread round the lap), so every lap and file follows the same road.
 * surface: {half: metres from the layout to each white line, paint: false for none, kerbs: metres wide (0 for none),
 * wheel: how far from the middle of the car a kerb is felt}; adds what is under the car and which wheels are on a kerb.
 * accel: adds LatAccel and LongAccel matching the motion
 * slip: adds wheel speeds and VelocityX/Y for a car that neither locks, spins nor slides; mutate can make it do so
 * tyre: in bends the steering goes up and down from 8 to 34 degrees and LatAccel follows it until 28, as a front tyre does,
 * so that the usual steering can be learned; with accel. mutate can steer past it
 * subSession: SubSessionID in the header
 * wet: TrackWetness, a number or (lap) => number; from 3 up it rains and the car is on the Wet compound, else the Hard */
function makeIbt(layout, opts = {}) {
  const hz = opts.hz || 60, laps = opts.laps || 3, decel = 18, accel = 7;
  const { k, v, L } = profile(layout, opts.vmax || 65, opts.aLat || 18, accel, decel);
  const omit = new Set(opts.omit || []), vars = VARS.concat(opts.surface ? SURFACE : [], opts.accel ? ACCEL : [], opts.slip ? SLIP : [], opts.wet === undefined ? [] : WET).filter(([n]) => !omit.has(n));
  const rows = [];
  const road = opts.offset === undefined && !opts.surface ? null : centreline(k);
  let s = opts.from === undefined ? -150 : opts.from, t = 100, x = 0, y = 0, heading = 0, last = -1, lineT = null, pendingAt = null, pending = null, i = 0;
  const dt = 1 / hz;
  while (s < laps * L + 120) {
    const lapNo = Math.floor(s / L), at = ((s % L) + L) % L, m = Math.floor(at), f = at - m;
    const pace = opts.pace ? opts.pace[Math.max(0, lapNo) % opts.pace.length] : 1;
    const speed = (v[m] + (v[(m + 1) % L] - v[m]) * f) * pace;
    const a = (v[(m + 4) % L] ** 2 - v[m] ** 2) / 8;
    const c = k[m];
    const brake = a < -2 ? Math.min(1, -a / decel) : 0;
    const throttle = brake ? 0 : a > 1 || !c || speed > (opts.vmax || 65) - 1 ? 1 : 0.4;
    const row = {
      SessionTime: t, SessionTick: i, SessionNum: 0, Lap: Math.max(0, lapNo + 1), LapDistPct: at / L, Speed: speed, ThrottleRaw: throttle, Throttle: throttle,
      Brake: brake, SteeringWheelAngle: c * 3 * 8, Gear: 1 + Math.min(5, Math.floor(speed / 14)), YawRate: speed * c, Yaw: Math.atan2(Math.sin(heading), Math.cos(heading)),
      Lat: 45 + y / 111195, Lon: 7 + x / (111195 * Math.cos(45 * Math.PI / 180)), FuelLevel: 40 - s / 2000, TrackTemp: opts.trackTemp || 30, TrackTempCrew: opts.trackTemp || 30,
      AirTemp: 20, WindVel: 2, WindDir: 1, PlayerCarMyIncidentCount: 0, LapLastLapTime: last, OnPitRoad: 0, PlayerTrackSurface: 3
    };
    if (opts.wet !== undefined) {
      const w = typeof opts.wet === 'function' ? opts.wet(lapNo) : opts.wet;
      row.TrackWetness = w; row.Precipitation = w >= 3 ? 0.17 : 0; row.PlayerTireCompound = w >= 3 ? 1 : 0;
    }
    /* accelerometer readings for the motion above: m/s², left and speeding up positive */
    if (opts.accel) { row.LatAccel = speed * speed * c; row.LongAccel = a * pace * pace; }
    if (opts.tyre && c) {
      const turned = 8 + 26 * (((s % 80) + 80) % 80) / 80, sg = Math.sign(c);
      row.SteeringWheelAngle = sg * turned * Math.PI / 180;
      row.LatAccel = sg * 1.8 * 9.80665 * Math.min(turned, 28) / 28;
    }
    /* wheels 0.75 m either side of the middle roll at these speeds, and the rear axle 1.2 m back doesn't move sideways */
    if (opts.slip) {
      row.VelocityX = speed; row.VelocityY = 1.2 * row.YawRate;
      row.LFspeed = row.LRspeed = speed - 0.75 * row.YawRate; row.RFspeed = row.RRspeed = speed + 0.75 * row.YawRate;
    }
    if (road) {
      const o = (typeof opts.offset === 'function' ? opts.offset(at, lapNo) : opts.offset) || 0, p = road[m], q = road[m + 1];
      const h = p.h + (q.h - p.h) * f, px = p.x + (q.x - p.x) * f - Math.sin(h) * o, py = p.y + (q.y - p.y) * f + Math.cos(h) * o;
      row.Lat = 45 + py / 111195; row.Lon = 7 + px / (111195 * Math.cos(45 * Math.PI / 180));
      if (opts.surface) {
        const { half = 6, paint = true, kerbs = 1.5, wheel = 0.8 } = opts.surface, out = Math.abs(o) - half;
        row.PlayerTrackSurfaceMaterial = paint && Math.abs(out) <= 0.1 ? 9 : out <= 0 ? 1 : out <= kerbs ? 11 : 15;
        row.PlayerTrackSurface = out > kerbs + 1 ? 0 : 3;
        const on = (w) => (Math.abs(w) > half && Math.abs(w) <= half + kerbs ? 1 : 0);
        row.TireLF_RumblePitch = row.TireLR_RumblePitch = on(o + wheel);
        row.TireRF_RumblePitch = row.TireRR_RumblePitch = on(o - wheel);
      }
    }
    if (opts.mutate) opts.mutate(row, { lap: lapNo, s, L, i });
    rows.push(row);
    const next = s + row.Speed * dt;
    /* the sim publishes the lap time a moment after the line */
    if (Math.floor(next / L) > lapNo && next > 0) {
      const cross = t + ((lapNo + 1) * L - s) / row.Speed;
      if (lineT !== null) { pending = cross - lineT; pendingAt = i + hz; }
      lineT = cross;
    }
    if (i === pendingAt) last = pending;
    x += Math.cos(heading) * speed * dt; y += Math.sin(heading) * speed * dt; heading += speed * c * dt;
    s = next; t += dt; i++;
  }
  const bufLen = vars.reduce((n, [, type]) => n + SIZE[type], 0);
  const tr = opts.track || {};
  const yaml = Buffer.from(['---', 'WeekendInfo:', ` TrackName: ${tr.name || 'synthetic'}`, ' TrackID: 1', ` TrackLength: ${(L / 1000).toFixed(4)} km`,
    ` TrackDisplayName: "${tr.display || 'Synthetic Ring'}"`, ` TrackDisplayShortName: "${tr.short || 'Synth'}"`, ` TrackConfigName: "${tr.config === undefined ? 'Full' : tr.config}"`,
    ...(opts.subSession === undefined ? [] : [` SubSessionID: ${opts.subSession}`]), 'SessionInfo:', ' Sessions:', ' - SessionNum: 0', '   SessionType: Practice', 'DriverInfo:', ' DriverCarIdx: 0',
    ...(opts.wet === undefined ? [] : [' DriverTires:', ' - TireIndex: 0', '   TireCompoundType: "Hard"', ' - TireIndex: 1', '   TireCompoundType: "Wet"']), ' Drivers:', ' - CarIdx: 0',
    `   CarScreenName: "${opts.car || 'Test Car'}"`, `   CarPath: ${opts.carPath || 'testcar'}`, '...', ''].join('\n'));
  const varOff = 144, infoOff = varOff + vars.length * 144, bufOff = infoOff + yaml.length;
  const out = Buffer.alloc(bufOff + rows.length * bufLen);
  [2, 1, hz, 0, yaml.length, infoOff, vars.length, varOff, 1, bufLen].forEach((n, j) => out.writeInt32LE(n, j * 4));
  out.writeInt32LE(bufOff, 52);
  out.writeBigInt64LE(BigInt(opts.startDate === undefined ? 1780000000 : opts.startDate), 112);
  out.writeInt32LE(opts.recordCount === undefined ? rows.length : opts.recordCount, 140);
  yaml.copy(out, infoOff);
  let off = 0;
  vars.forEach(([name, type], n) => {
    const o = varOff + n * 144;
    out.writeInt32LE(type, o); out.writeInt32LE(off, o + 4); out.writeInt32LE(1, o + 8); out.write(name, o + 16, 'latin1');
    for (let r = 0; r < rows.length; r++) {
      const p = bufOff + r * bufLen + off, val = rows[r][name];
      if (type === 5) out.writeDoubleLE(val, p); else if (type === 4) out.writeFloatLE(val, p); else if (type === 2) out.writeInt32LE(val, p); else out.writeUInt8(val, p);
    }
    off += SIZE[type];
  });
  return { buffer: out, L, bufOff, bufLen, records: rows.length };
}

const TRACKS = {
  oval: [[400, 0], arc(180, 150), [400, 0], arc(180, 150)],
  flatOval: [[300, 0], arc(180, 320), [300, 0], arc(180, 320)],
  /* the line is in the middle of a hairpin */
  acrossLine: [arc(90, 40), [600, 0], arc(180, 60), [600, 0], arc(90, 40)],
  chicane: [[500, 0], arc(45, 30), arc(-45, 30), [350, 0], arc(180, 70), [500, 0], arc(20, 30), [350, 0], arc(160, 90)],
  short: [[120, 0], arc(180, 30), [120, 0], arc(180, 30)]
};

/* roughly the Circuit Bugatti, 4119 m, for its built-in turn table: [where a bend begins, degrees left, radius] */
const BENDS = [[540, -37, 184], [815, 60, 44], [873, -70, 50], [1032, 20, 183], [1240, -163, 55], [1725, 100, 41], [2272, -90, 30], [2346, -60, 40],
  [3048, 60, 55], [3128, -30, 80], [3462, -80, 51], [3590, 60, 49], [3848, -70, 34], [3925, -60, 44]];
const BUGATTI = [];
let end = 0;
for (const [at, deg, r] of BENDS) { const bend = arc(deg, r); BUGATTI.push([at - end, 0], bend); end = at + Math.round(bend[0]); }
BUGATTI.push([4119 - end, 0]);

module.exports = { makeIbt, TRACKS, BUGATTI, arc };

if (require.main === module && process.argv[2]) {
  const fs = require('node:fs'), dir = process.argv[2];
  for (const [name, layout] of Object.entries(TRACKS)) fs.writeFileSync(`${dir}/${name}_2026-01-02_10-00-00.ibt`, makeIbt(layout, { pace: [1, 0.99, 0.985], track: { name, display: name, short: name } }).buffer);
}

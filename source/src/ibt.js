/* iRacing .ibt reader. Runs in the page, in a Blob worker and in node.
 * Reads through blob.slice() in chunks and keeps only the channels it needs. */
(function (root) {
  'use strict';
  const HEADER = 144, VARHDR = 144, CHUNK = 4 << 20, PAD_M = 500;
  const TYPES = [[1, 'Uint8'], [1, 'Uint8'], [4, 'Int32'], [4, 'Uint32'], [4, 'Float32'], [8, 'Float64']];
  const CHANNELS = ['SessionTime', 'SessionTick', 'SessionNum', 'Lap', 'LapDistPct', 'Speed', 'ThrottleRaw', 'Throttle', 'Brake',
    'SteeringWheelAngle', 'Gear', 'YawRate', 'Yaw', 'Lat', 'Lon', 'FuelLevel', 'TrackTemp', 'TrackTempCrew', 'AirTemp',
    'WindVel', 'WindDir', 'PlayerCarMyIncidentCount', 'LapLastLapTime', 'OnPitRoad', 'PlayerTrackSurface',
    'PlayerTrackSurfaceMaterial', 'TireLF_RumblePitch', 'TireLR_RumblePitch', 'TireRF_RumblePitch', 'TireRR_RumblePitch', 'LatAccel', 'LongAccel',
    'LFspeed', 'RFspeed', 'LRspeed', 'RRspeed', 'VelocityX', 'VelocityY',
    'TrackWetness', 'Precipitation', 'PlayerTireCompound'];

  /* Raise DATA_VERSION whenever the parser stores something new in a session, say here what it added, and name it in
   * missingData (analysis.js). Sessions stored with a lower number, or none, are marked in the app to be imported again.
   *   none: lap samples; added over time without a number: position (lines across sessions), incomplete laps,
   *         the surface under the car (track edges)
   *   1: the number itself
   *   2: G-forces (LatAccel, LongAccel)
   *   3: wheel speeds and the car's velocity in its own frame, for locks and slides
   *   4: how wet the track was, the rain and the tyres, to keep wet and dry apart
   *   5: laps iRacing did not accept (flags.invalid), and times by the sim's own tick count
   *   6: when each lap began (clock, sessionTime, sessionNum) and the session's subSession, to play videos beside the laps */
  const DATA_VERSION = 6;
  class IbtError extends Error {
    constructor(message, code) { super(message); this.name = 'IbtError'; this.code = code; }
  }
  const notIbt = () => new IbtError('This is not an iRacing .ibt telemetry file.', 'not-ibt');
  const cut = () => new IbtError('The file is truncated: it ends before the telemetry data starts.', 'truncated');

  async function bytes(blob, a, b) { return new Uint8Array(await blob.slice(a, b).arrayBuffer()); }
  function decode(u8) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) { return new TextDecoder('windows-1252').decode(u8); }
  }
  function cstr(u8, off, len) {
    let e = off; while (e < off + len && u8[e]) e++;
    return decode(u8.subarray(off, e));
  }

  async function readHeader(blob) {
    if (blob.size < HEADER) throw notIbt();
    const h = await bytes(blob, 0, HEADER), v = new DataView(h.buffer, h.byteOffset, h.byteLength);
    const i = (o) => v.getInt32(o, true);
    const hd = { ver: i(0), tickRate: i(8), infoLen: i(16), infoOff: i(20), numVars: i(24), varOff: i(28), numBuf: i(32), bufLen: i(36), bufOff: i(52) };
    if (hd.ver < 1 || hd.ver > 10 || hd.tickRate < 1 || hd.tickRate > 1000 || hd.numVars < 1 || hd.numVars > 4096 || hd.bufLen < 4 || hd.bufLen > 1 << 20 ||
        hd.varOff < HEADER || hd.infoOff < HEADER || hd.infoLen < 0 || hd.infoLen > 1 << 25 || hd.bufOff < HEADER || hd.numBuf < 1 || hd.numBuf > 4) throw notIbt();
    hd.startDate = Number(v.getBigInt64(112, true));
    hd.recordCount = i(140);
    if (hd.varOff + hd.numVars * VARHDR > blob.size || hd.infoOff + hd.infoLen > blob.size || hd.bufOff > blob.size) throw cut();
    const vh = await bytes(blob, hd.varOff, hd.varOff + hd.numVars * VARHDR), vv = new DataView(vh.buffer, vh.byteOffset, vh.byteLength);
    hd.vars = {};
    for (let n = 0; n < hd.numVars; n++) {
      const o = n * VARHDR, type = vv.getInt32(o, true), offset = vv.getInt32(o + 4, true), count = vv.getInt32(o + 8, true);
      if (!TYPES[type] || offset < 0 || count < 1 || offset + TYPES[type][0] * count > hd.bufLen) continue;
      hd.vars[cstr(vh, o + 16, 32)] = { type, offset, count };
    }
    const info = await bytes(blob, hd.infoOff, hd.infoOff + hd.infoLen);
    let end = info.indexOf(0); if (end < 0) end = info.length;
    hd.yaml = decode(info.subarray(0, end));
    return hd;
  }

  /* session-info YAML: only a few scalar keys are needed, so no general YAML parser */
  function unquote(s) {
    if (s === undefined) return '';
    s = s.trim();
    if (s.length > 1 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) s = s.slice(1, -1);
    return s;
  }
  function yget(text, key) {
    const m = new RegExp('^[ \\t-]*' + key + ':[ \\t]*(.*)$', 'm').exec(text);
    return m ? unquote(m[1]) : '';
  }
  function sessionInfo(yaml, sessionNum) {
    const km = parseFloat(yget(yaml, 'TrackLength'));
    const carIdx = yget(yaml, 'DriverCarIdx');
    let car = yaml;
    const drivers = yaml.indexOf('\n Drivers:');
    if (drivers >= 0) {
      const blocks = yaml.slice(drivers).split(/\n - CarIdx:/).slice(1);
      car = blocks.find((b) => b.split('\n')[0].trim() === carIdx) || blocks[0] || yaml;
    }
    const sessions = yaml.split(/\n - SessionNum:/).slice(1);
    const cur = sessions.find((b) => Number(b.split('\n')[0]) === sessionNum) || sessions[0] || '';
    return {
      track: {
        name: yget(yaml, 'TrackName'), display: yget(yaml, 'TrackDisplayName') || yget(yaml, 'TrackName') || 'Unknown track',
        short: yget(yaml, 'TrackDisplayShortName'), config: yget(yaml, 'TrackConfigName'), id: yget(yaml, 'TrackID'),
        lengthM: km > 0 ? Math.round(km * 1e7) / 1e4 : 0
      },
      car: { name: yget(car, 'CarScreenName') || yget(car, 'CarPath') || 'Unknown car', path: yget(car, 'CarPath') || yget(car, 'CarScreenName') },
      type: yget(cur, 'SessionType') || yget(yaml, 'EventType'),
      rubber: yget(cur, 'SessionTrackRubberState'),
      setup: yget(yaml, 'DriverSetupName'),
      subSession: yget(yaml, 'SubSessionID')
    };
  }

  /* compound names by the number PlayerTireCompound gives, from DriverInfo.DriverTires */
  function tyreNames(yaml) {
    const out = {};
    for (const m of yaml.matchAll(/TireIndex:[ \t]*(\d+)\s*\n[ \t]*TireCompoundType:[ \t]*(.*)/g)) out[m[1]] = unquote(m[2]);
    return out;
  }

  async function readChannels(blob, hd, onProgress) {
    const n = Math.floor((blob.size - hd.bufOff) / hd.bufLen);
    if (n < 2) throw new IbtError('The file is truncated: it holds no telemetry records.', 'truncated');
    const ch = {}, plan = [];
    for (const name of CHANNELS) {
      const v = hd.vars[name]; if (!v) continue;
      const Ctor = v.type === 5 ? Float64Array : v.type === 4 ? Float32Array : Int32Array;
      ch[name] = new Ctor(n);
      plan.push([ch[name], v.offset, v.type]);
    }
    const per = Math.max(1, Math.floor(CHUNK / hd.bufLen));
    for (let a = 0; a < n; a += per) {
      const b = Math.min(n, a + per);
      const u8 = await bytes(blob, hd.bufOff + a * hd.bufLen, hd.bufOff + b * hd.bufLen);
      if (u8.length < (b - a) * hd.bufLen) throw new IbtError('The file changed or could not be read completely. Try importing it again.', 'read');
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      for (const [out, off, type] of plan) {
        for (let r = a, p = off; r < b; r++, p += hd.bufLen) {
          out[r] = type === 4 ? dv.getFloat32(p, true) : type === 5 ? dv.getFloat64(p, true) : type === 2 ? dv.getInt32(p, true)
            : type === 3 ? dv.getUint32(p, true) : dv.getUint8(p);
        }
      }
      if (onProgress) onProgress(b / n);
    }
    return { ch, n };
  }

  function fileNameStart(name) {
    const m = /(\d{4})-(\d\d)-(\d\d)[ _](\d\d)-(\d\d)-(\d\d)/.exec(name || '');
    return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
  }

  /* SessionTime slips by a sample now and then against the sim's tick count, which puts a lap and the segment it happens
   * in about 17 ms out. The ticks agree with the official lap times, so time runs on them. Where the two part by more
   * than a slip (a gap, a new session) the step is SessionTime's. */
  function steadyClock(ch, n, fs) {
    const T = ch.SessionTime, K = ch.SessionTick;
    if (!K) return;
    const slip = 3.5 / fs;
    let ticks = 0, time = 0;
    for (let i = 1; i < n; i++) { const dk = K[i] - K[i - 1], dt = T[i] - T[i - 1]; if (dk >= 0 && dk < fs / 2 && dt >= 0 && dt < 0.5) { ticks += dk; time += dt; } }
    /* ticks at some other rate than the recording's */
    if (!(time > 0) || Math.abs(ticks / time / fs - 1) > 0.02) return;
    for (let i = 1, was = T[0]; i < n; i++) {
      const dt = T[i] - was, dk = K[i] - K[i - 1];
      was = T[i];
      T[i] = T[i - 1] + (dk >= 0 && Math.abs(dt - dk / fs) <= slip ? dk / fs : dt);
    }
  }

  /* Split the recording into complete laps at real start/finish crossings. */
  function extractLaps(ch, n, fs, L) {
    const P = ch.LapDistPct, V = ch.Speed, T = ch.SessionTime, K = ch.SessionTick;
    const dtOf = (i) => T[i + 1] - T[i];
    /* 0 = continuous, 1 = crossing the line forwards, 2 = jump (tow, reset, gap in the recording) */
    const link = new Uint8Array(n);
    for (let i = 0; i < n - 1; i++) {
      const dt = dtOf(i);
      let dp = P[i + 1] - P[i], kind = 0;
      if (P[i] > 0.9 && P[i + 1] >= 0 && P[i + 1] < 0.1) { dp += 1; kind = 1; }
      else if (P[i] >= 0 && P[i] < 0.1 && P[i + 1] > 0.9) dp -= 1;
      /* SessionTime can repeat for a sample, so also allow one tick of travel */
      const reach = (Math.max(V[i], V[i + 1]) * Math.max(dt, 1 / fs)) * 2 + 8;
      const gap = !(dt >= 0 && dt < 0.5) || (K && (K[i + 1] - K[i] < 0 || K[i + 1] - K[i] > fs / 2));
      if (gap || Math.abs(dp) * L > reach || P[i] < 0 || P[i + 1] < 0) kind = 2;
      link[i] = kind;
    }
    const laps = [];
    let prev = -1, count = 0;
    for (let i = 0; i < n - 1; i++) {
      if (link[i] !== 1) continue;
      if (prev >= 0) {
        const i0 = prev + 1, i1 = i;
        let dist = 0, jump = false;
        for (let j = i0; j < i1; j++) {
          if (link[j] === 2) jump = true; else dist += V[j] * dtOf(j);
        }
        /* a reset may skip part of a lap, which is kept and flagged; reversing over the line is not a lap */
        if (dist >= L * (jump ? 0.5 : 0.85)) laps.push({ i0, i1, jump, seq: ++count });
      }
      prev = i;
    }
    return { laps, link };
  }

  /* the samples a..b; dist(i) is the distance from the lap's start line, t0 the time that reads as 0 */
  function readSamples(ch, a, b, t0, dist, origin) {
    const T = ch.SessionTime, V = ch.Speed, m = b - a + 1;
    const s = { t: new Float64Array(m), d: new Float64Array(m), speed: new Float32Array(m), thr: new Float32Array(m), brk: new Float32Array(m),
      steer: ch.SteeringWheelAngle ? new Float32Array(m) : null, gear: ch.Gear ? new Int8Array(m) : null, yaw: new Float32Array(m),
      x: new Float64Array(m), y: new Float64Array(m), mat: null, kerb: null, gLat: null, gLon: null, wheels: null, vx: null, vy: null };
    /* wheel speeds LF, RF, LR, RR and velocity forwards and sideways, in cm/s: fine enough, and small to store */
    const wheels = ['LF', 'RF', 'LR', 'RR'].map((w) => ch[w + 'speed']);
    if (wheels.every(Boolean)) s.wheels = wheels.map(() => new Int16Array(m));
    if (ch.VelocityX && ch.VelocityY) { s.vx = new Int16Array(m); s.vy = new Int16Array(m); }
    /* accelerometer readings in g, gravity's share on slopes and banking included: left and speeding up are positive */
    if (ch.LatAccel && ch.LongAccel) { s.gLat = new Float32Array(m); s.gLon = new Float32Array(m); }
    /* what is under the car, for the track edges: the material, plus 64 while off track; -1 pit or not in the world */
    const material = ch.PlayerTrackSurfaceMaterial, surf = ch.PlayerTrackSurface;
    const rumble = ['LF', 'LR', 'RF', 'RR'].map((w) => ch['Tire' + w + '_RumblePitch']);
    if (material && surf) s.mat = new Int8Array(m);
    /* wheels on a kerb: 1 left, 2 right */
    if (rumble.every(Boolean)) s.kerb = new Uint8Array(m);
    const thr = ch.ThrottleRaw || ch.Throttle;
    let run = -Infinity;
    for (let k = 0; k < m; k++) {
      const i = a + k;
      s.t[k] = T[i] - t0;
      run = Math.max(run, dist(i)); s.d[k] = run;
      s.speed[k] = V[i]; s.thr[k] = thr[i]; s.brk[k] = ch.Brake[i];
      if (s.steer) s.steer[k] = ch.SteeringWheelAngle[i];
      if (s.gLat) { s.gLat[k] = ch.LatAccel[i] / 9.80665; s.gLon[k] = ch.LongAccel[i] / 9.80665; }
      if (s.gear) s.gear[k] = ch.Gear[i];
      if (s.wheels) for (let w = 0; w < 4; w++) s.wheels[w][k] = cms(wheels[w][i]);
      if (s.vx) { s.vx[k] = cms(ch.VelocityX[i]); s.vy[k] = cms(ch.VelocityY[i]); }
      if (s.mat) s.mat[k] = surf[i] < 0 || surf[i] === 1 || surf[i] === 2 || onPit(ch, i) ? -1 : Math.max(0, Math.min(63, material[i])) + (surf[i] === 0 ? 64 : 0);
      if (s.kerb) s.kerb[k] = (rumble[0][i] > 0 || rumble[1][i] > 0 ? 1 : 0) + (rumble[2][i] > 0 || rumble[3][i] > 0 ? 2 : 0);
      if (ch.YawRate) s.yaw[k] = ch.YawRate[i];
      else if (ch.Yaw && i > 0) {
        let dy = ch.Yaw[i] - ch.Yaw[i - 1]; dy -= 2 * Math.PI * Math.round(dy / (2 * Math.PI));
        const dt = T[i] - T[i - 1]; s.yaw[k] = dt > 0 ? dy / dt : 0;
      }
      if (origin) {
        const R = 6371000, rad = Math.PI / 180;
        s.x[k] = (ch.Lon[i] - origin.lon) * rad * R * Math.cos(origin.lat * rad);
        s.y[k] = (ch.Lat[i] - origin.lat) * rad * R;
      }
    }
    if (!origin) {
      let h = 0;
      for (let k = 1; k < m; k++) {
        const dt = s.t[k] - s.t[k - 1]; h += s.yaw[k] * dt;
        s.x[k] = s.x[k - 1] + Math.cos(h) * s.speed[k] * dt;
        s.y[k] = s.y[k - 1] + Math.sin(h) * s.speed[k] * dt;
      }
    }
    return s;
  }

  const cms = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 100)));
  const onPit = (ch, i) => (ch.OnPitRoad ? !!ch.OnPitRoad[i] : !!ch.PlayerTrackSurface && (ch.PlayerTrackSurface[i] === 1 || ch.PlayerTrackSurface[i] === 2));
  /* when the time that reads 0 in a lap's samples was: on the steadied clock, and by the sim's own SessionTime */
  const began = (ch, i, clock, sessionTime) => ({ clock, sessionTime, sessionNum: ch.SessionNum ? ch.SessionNum[i] : null });
  function crossingTime(ch, i, T = ch.SessionTime) {
    const a = 1 - ch.LapDistPct[i], b = ch.LapDistPct[i + 1];
    return T[i] + (a + b > 0 ? a / (a + b) : 0) * (T[i + 1] - T[i]);
  }
  /* running kept beside the line, for corners next to it */
  function padBefore(ch, link, a, L) {
    const P = ch.LapDistPct;
    while (a > 0 && link[a - 1] !== 2 && (1 - P[a - 1]) * L < PAD_M && P[a - 1] > 0.5) a--;
    return a;
  }
  function padAfter(ch, n, link, b, L) {
    const P = ch.LapDistPct;
    while (b < n - 1 && link[b] !== 2 && P[b + 1] * L < PAD_M && P[b + 1] < 0.5) b++;
    return b;
  }

  /* flags, incidents and conditions over i0..i1 */
  function summarise(ch, L, i0, i1, jump, tyres) {
    const P = ch.LapDistPct, V = ch.Speed;
    const flags = { pit: false, stop: false, reset: jump };
    const incidents = [], inc = ch.PlayerCarMyIncidentCount, surf = ch.PlayerTrackSurface;
    const sum = { trackTemp: 0, airTemp: 0, windVel: 0, ws: 0, wc: 0, wet: 0, wetted: 0, rain: 0 };
    const wetness = ch.TrackWetness, compound = ch.PlayerTireCompound;
    for (let i = i0; i <= i1; i++) {
      if (onPit(ch, i)) flags.pit = true;
      if (surf && surf[i] === -1) flags.reset = true;
      if (V[i] < 20 / 3.6) flags.stop = true;
      if (inc && inc[i] > inc[i - 1]) incidents.push({ d: Math.round(P[i] * L * 10) / 10, from: inc[i - 1], to: inc[i] });
      if (ch.TrackTempCrew || ch.TrackTemp) sum.trackTemp += (ch.TrackTemp || ch.TrackTempCrew)[i];
      if (ch.AirTemp) sum.airTemp += ch.AirTemp[i];
      if (ch.WindVel) sum.windVel += ch.WindVel[i];
      if (ch.WindDir) { sum.ws += Math.sin(ch.WindDir[i]); sum.wc += Math.cos(ch.WindDir[i]); }
      /* 0 is unknown, 1 dry, up to 7, extremely wet */
      if (wetness && wetness[i] > 0) { sum.wet += wetness[i]; sum.wetted++; }
      if (ch.Precipitation) sum.rain += ch.Precipitation[i];
    }
    const c = i1 - i0 + 1, fuel = ch.FuelLevel;
    const cond = {
      trackTemp: ch.TrackTemp || ch.TrackTempCrew ? sum.trackTemp / c : null,
      airTemp: ch.AirTemp ? sum.airTemp / c : null,
      windVel: ch.WindVel ? sum.windVel / c : null,
      windDir: ch.WindDir ? (Math.atan2(sum.ws, sum.wc) * 180 / Math.PI + 360) % 360 : null,
      fuelStart: fuel ? fuel[i0] : null,
      fuelUsed: fuel ? fuel[i0] - fuel[i1] : null,
      wetness: sum.wetted ? sum.wet / sum.wetted : null,
      rain: ch.Precipitation ? sum.rain / c : null,
      tyres: (compound && tyres[compound[i1]]) || null
    };
    return { flags, incidents, cond };
  }

  function buildLap(ch, n, fs, L, link, lap, origin, tyres, raw) {
    const P = ch.LapDistPct, { i0, i1 } = lap;
    const t0 = crossingTime(ch, i0 - 1), t1 = crossingTime(ch, i1);
    const a = padBefore(ch, link, i0 - 1, L), b = padAfter(ch, n, link, i1 + 1, L);
    const s = readSamples(ch, a, b, t0, (i) => (i < i0 ? (P[i] - 1) * L : i <= i1 ? P[i] * L : (1 + P[i]) * L), origin);
    const n0 = i0 - a, n1 = i1 - a, computed = t1 - t0;

    /* official time: LapLastLapTime once it has updated after the line, checked against the crossing time */
    let official = computed, timeSource = 'crossing', invalid = false;
    const last = ch.LapLastLapTime;
    if (last) {
      const tol = Math.max(0.05, 2 / fs);
      const at = Math.min(n - 1, i1 + Math.round(3 * fs));
      const end = Math.min(n - 1, i1 + Math.round(8 * fs));
      if (Math.abs(last[at] - computed) <= tol) { official = last[at]; timeSource = 'official'; }
      else for (let i = i1 + 1; i <= end; i++) if (Math.abs(last[i] - computed) <= tol) { official = last[i]; timeSource = 'official'; break; }
      /* -1 once the sim has had time to publish: it did not accept the lap */
      invalid = timeSource === 'crossing' && i1 + Math.round(3 * fs) <= n - 1 && last[end] < 0;
    }
    official = Math.round(official * 1e4) / 1e4;

    const num = ch.Lap ? ch.Lap[(i0 + i1) >> 1] : lap.seq;
    const sum = summarise(ch, L, i0, i1, lap.jump, tyres);
    sum.flags.invalid = invalid;
    return Object.assign({ num, official, computed, timeSource }, began(ch, i0, t0, crossingTime(ch, i0 - 1, raw)), sum, { n0, n1, s });
  }

  /* Incomplete laps: unbroken running that belongs to no complete lap, covering a tenth of the track or more. */
  function extractPieces(ch, n, L, link, laps, originAt, tyres, raw) {
    const P = ch.LapDistPct, V = ch.Speed, surf = ch.PlayerTrackSurface;
    const used = new Uint8Array(n);
    for (const l of laps) used.fill(1, l.i0, l.i1 + 1);
    /* pit road, out of the world or standing still: not part of the lap when at either end */
    const idle = (i) => onPit(ch, i) || (!!surf && surf[i] === -1) || P[i] < 0 || V[i] < 1;
    const out = [];
    for (let i = 0, start = 0; i < n; i++) {
      if (i < n - 1 && link[i] === 0) continue;
      let i0 = start, i1 = i;
      start = i + 1;
      if (used[i0]) continue;
      const first = i0, final = i1;
      while (i0 <= i1 && idle(i0)) i0++;
      while (i1 >= i0 && idle(i1)) i1--;
      if (i1 <= i0) continue;
      const fromLine = i0 === first && i0 > 0 && link[i0 - 1] === 1, toLine = i1 === final && i1 < n - 1 && link[i1] === 1;
      const d = new Float64Array(i1 - i0 + 1);
      d[0] = P[i0] * L;
      let max = d[0];
      for (let j = i0 + 1; j <= i1; j++) {
        let step = P[j] - P[j - 1]; step -= Math.round(step);
        d[j - i0] = d[j - i0 - 1] + step * L;
        max = Math.max(max, d[j - i0]);
      }
      const from = fromLine ? 0 : d[0], to = toLine ? L : max;
      if (to - from < 0.1 * L) continue;
      const a = fromLine ? padBefore(ch, link, i0 - 1, L) : i0, b = toLine ? padAfter(ch, n, link, i1 + 1, L) : i1;
      const t0 = fromLine ? crossingTime(ch, i0 - 1) : ch.SessionTime[i0];
      const s = readSamples(ch, a, b, t0, (j) => (j < i0 ? (P[j] - 1) * L : j <= i1 ? d[j - i0] : (1 + P[j]) * L), originAt(i0));
      const num = ch.Lap ? ch.Lap[(i0 + i1) >> 1] : laps.filter((l) => l.i1 < i0).length + 1;
      out.push(Object.assign({ num, partial: true, from, to, official: null }, began(ch, i0, t0, fromLine ? crossingTime(ch, i0 - 1, raw) : raw[i0]), summarise(ch, L, i0, i1, false, tyres), { n0: i0 - a, n1: i1 - a, s }));
    }
    return out;
  }

  async function parse(blob, opts) {
    const name = (opts && opts.name) || '', onProgress = opts && opts.onProgress;
    const hd = await readHeader(blob);
    const missing = ['LapDistPct', 'Speed', 'Brake', 'SessionTime'].filter((k) => !hd.vars[k]);
    if (!hd.vars.Throttle && !hd.vars.ThrottleRaw) missing.push('Throttle');
    if (missing.length) throw new IbtError('Missing channels this analysis needs: ' + missing.join(', ') + '.', 'channels');
    const { ch, n } = await readChannels(blob, hd, onProgress);
    const info = sessionInfo(hd.yaml, ch.SessionNum ? ch.SessionNum[n - 1] : 0);
    const fs = hd.tickRate;
    /* the sim's own times, kept as they were before the clock is steadied */
    const raw = ch.SessionTime.slice();
    steadyClock(ch, n, fs);
    let L = info.track.lengthM;
    const stated = !!L;
    if (!L) {
      /* no track length in the header: integrate speed between wraps of LapDistPct */
      let prev = -1, dist = 0; const found = [];
      for (let i = 0; i < n - 1; i++) {
        dist += ch.Speed[i] / fs;
        if (ch.LapDistPct[i] > 0.9 && ch.LapDistPct[i + 1] < 0.1) { if (prev >= 0) found.push(dist); prev = i; dist = 0; }
      }
      if (!found.length) throw new IbtError('No complete laps: the file never goes from one start/finish crossing to the next.', 'nolaps');
      found.sort((x, y) => x - y);
      L = info.track.lengthM = Math.round(found[found.length >> 1]);
    }
    const { laps, link } = extractLaps(ch, n, fs, L);
    const short = () => hd.recordCount > n || (blob.size - hd.bufOff) % hd.bufLen;
    const refuse = (what, why) => { throw new IbtError((short() ? 'The file is truncated and holds no ' + what.truncated : what.whole) + ': ' + why, 'nolaps'); };
    /* without a complete lap the track length can't be checked against the running, so it must be in the header */
    if (!laps.length && !stated) refuse({ truncated: 'complete lap', whole: 'No complete laps' }, 'it never goes from one start/finish crossing to the next.');
    /* GPS positions are measured from where the first lap starts, or the first piece when there is no lap */
    let origin = null, placed = false;
    const originAt = (i) => {
      if (!placed) { placed = true; const k = laps.length ? laps[0].i0 : i; origin = ch.Lat && ch.Lon && (ch.Lat[k] || ch.Lon[k]) ? { lat: ch.Lat[k], lon: ch.Lon[k] } : null; }
      return origin;
    };
    const tyres = tyreNames(hd.yaml);
    const out = laps.map((l) => buildLap(ch, n, fs, L, link, l, originAt(l.i0), tyres, raw));
    const partials = extractPieces(ch, n, L, link, laps, originAt, tyres, raw);
    if (!out.length && !partials.length) refuse({ truncated: 'usable lap', whole: 'No usable laps' }, 'it never covers a tenth of the track in one unbroken run.');
    const seen = {};
    for (const l of [...out, ...partials]) { seen[l.num] = (seen[l.num] || 0) + 1; l.key = seen[l.num] > 1 ? l.num + '.' + seen[l.num] : String(l.num); }

    let start = hd.startDate * 1000, startSource = 'header';
    if (!(start > Date.UTC(2005, 0, 1) && start < Date.UTC(2100, 0, 1))) { start = fileNameStart(name); startSource = start ? 'file name' : 'unknown'; }
    const warnings = [];
    if ((blob.size - hd.bufOff) % hd.bufLen) warnings.push('The last record is incomplete and was ignored.');
    if (hd.recordCount > n) warnings.push('The file is shorter than its header says; only what is there was read.');
    const id = [startSource === 'header' ? hd.startDate : name, info.track.name, info.track.config, info.car.path, info.subSession,
      Math.round(ch.SessionTime[0] * 10)].join('|');
    return {
      id, dataVersion: DATA_VERSION, fileName: name, start, startSource, fs, track: info.track, car: info.car, type: info.type, rubber: info.rubber,
      setup: info.setup, subSession: info.subSession, hasLatLon: !!origin, origin, hasSteer: !!ch.SteeringWheelAngle, hasGear: !!ch.Gear, warnings, laps: out, partials
    };
  }

  /* every recording in a file, plain or compressed, reported one at a time through emit:
   * {type: 'item', i, name}, {type: 'progress', i, f}, then {type: 'session', i, session} or {type: 'fail', i, message} */
  async function importAll(file, fileName, emit, transfer) {
    const Unpack = root.Unpack || require('./unpack.js');
    const message = (e) => (e && e.name === 'IbtError' ? e.message : 'Could not read this file (' + ((e && e.message) || e) + ').');
    let i = 0;
    for await (const item of Unpack.recordings(file, fileName)) {
      const name = Unpack.baseName(item.name) || fileName;
      emit({ type: 'item', i, name: item.name });
      try {
        let last = 0, from = 0, share = 1;
        const progress = (f) => { const at = from + share * f; if (at - last > 0.02 || at === 1) { last = at; emit({ type: 'progress', i, f: at }); } };
        const data = await item.open((f) => progress(f * 0.5));
        /* unpacking took the first half of the bar */
        if (data !== file) { from = 0.5; share = 0.5; }
        const session = await parse(data, { name, onProgress: progress });
        session.fileName = name;
        const buffers = [];
        if (transfer) for (const l of [...session.laps, ...session.partials]) for (const a of Object.values(l.s).flat()) if (a) buffers.push(a.buffer);
        emit({ type: 'session', i, session }, buffers);
      } catch (e) {
        emit({ type: 'fail', i, message: message(e) });
      }
      i++;
    }
  }

  const IBT = { DATA_VERSION, importAll, parse, readHeader, sessionInfo, fileNameStart, IbtError, PAD_M };
  root.IBT = IBT;
  if (typeof module !== 'undefined' && module.exports) module.exports = IBT;

  /* worker entry point */
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = async (ev) => {
      const { job, file, name } = ev.data;
      try {
        await importAll(file, name, (m, buffers) => root.postMessage(Object.assign({ job }, m), buffers || []), true);
        root.postMessage({ job, type: 'done' });
      } catch (e) {
        root.postMessage({ job, type: 'error', message: e && e.name === 'IbtError' ? e.message : 'Could not read this file (' + (e && e.message || e) + ').' });
      }
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);

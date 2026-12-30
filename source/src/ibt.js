/* iRacing .ibt reader. Runs in the page, in a Blob worker and in node.
 * Reads through blob.slice() in chunks and keeps only the channels it needs. */
(function (root) {
  'use strict';
  const HEADER = 144, VARHDR = 144, CHUNK = 4 << 20, PAD_M = 500;
  const TYPES = [[1, 'Uint8'], [1, 'Uint8'], [4, 'Int32'], [4, 'Uint32'], [4, 'Float32'], [8, 'Float64']];
  const CHANNELS = ['SessionTime', 'SessionTick', 'SessionNum', 'Lap', 'LapDistPct', 'Speed', 'ThrottleRaw', 'Throttle', 'Brake',
    'SteeringWheelAngle', 'Gear', 'YawRate', 'Yaw', 'Lat', 'Lon', 'FuelLevel', 'TrackTemp', 'TrackTempCrew', 'AirTemp',
    'WindVel', 'WindDir', 'PlayerCarMyIncidentCount', 'LapLastLapTime', 'OnPitRoad', 'PlayerTrackSurface'];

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

  function buildLap(ch, n, fs, L, link, lap, origin) {
    const P = ch.LapDistPct, T = ch.SessionTime, V = ch.Speed, { i0, i1 } = lap;
    const crossing = (i) => { const a = 1 - P[i], b = P[i + 1]; return T[i] + (a + b > 0 ? a / (a + b) : 0) * (T[i + 1] - T[i]); };
    const t0 = crossing(i0 - 1), t1 = crossing(i1);
    /* keep some running before and after the lap, for corners next to the line */
    let a = i0 - 1, b = i1 + 1;
    while (a > 0 && link[a - 1] !== 2 && (1 - P[a - 1]) * L < PAD_M && P[a - 1] > 0.5) a--;
    while (b < n - 1 && link[b] !== 2 && P[b + 1] * L < PAD_M && P[b + 1] < 0.5) b++;
    const m = b - a + 1;
    const s = { t: new Float64Array(m), d: new Float64Array(m), speed: new Float32Array(m), thr: new Float32Array(m), brk: new Float32Array(m),
      steer: ch.SteeringWheelAngle ? new Float32Array(m) : null, gear: ch.Gear ? new Int8Array(m) : null, yaw: new Float32Array(m),
      x: new Float64Array(m), y: new Float64Array(m) };
    const thr = ch.ThrottleRaw || ch.Throttle;
    let run = -Infinity;
    for (let k = 0; k < m; k++) {
      const i = a + k;
      s.t[k] = T[i] - t0;
      const d = i < i0 ? (P[i] - 1) * L : i <= i1 ? P[i] * L : (1 + P[i]) * L;
      run = Math.max(run, d); s.d[k] = run;
      s.speed[k] = V[i]; s.thr[k] = thr[i]; s.brk[k] = ch.Brake[i];
      if (s.steer) s.steer[k] = ch.SteeringWheelAngle[i];
      if (s.gear) s.gear[k] = ch.Gear[i];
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
    const n0 = i0 - a, n1 = i1 - a, computed = t1 - t0;

    /* official time: LapLastLapTime once it has updated after the line, checked against the crossing time */
    let official = computed, timeSource = 'crossing';
    const last = ch.LapLastLapTime;
    if (last) {
      const tol = Math.max(0.05, 2 / fs);
      const at = Math.min(n - 1, i1 + Math.round(3 * fs));
      const end = Math.min(n - 1, i1 + Math.round(8 * fs));
      if (Math.abs(last[at] - computed) <= tol) { official = last[at]; timeSource = 'official'; }
      else for (let i = i1 + 1; i <= end; i++) if (Math.abs(last[i] - computed) <= tol) { official = last[i]; timeSource = 'official'; break; }
    }
    official = Math.round(official * 1e4) / 1e4;

    const flags = { pit: false, stop: false, reset: lap.jump };
    const incidents = [], inc = ch.PlayerCarMyIncidentCount, surf = ch.PlayerTrackSurface;
    const sum = { trackTemp: 0, airTemp: 0, windVel: 0, ws: 0, wc: 0 };
    for (let i = i0; i <= i1; i++) {
      if (ch.OnPitRoad ? ch.OnPitRoad[i] : surf && (surf[i] === 1 || surf[i] === 2)) flags.pit = true;
      if (surf && surf[i] === -1) flags.reset = true;
      if (V[i] < 20 / 3.6) flags.stop = true;
      if (inc && inc[i] > inc[i - 1]) incidents.push({ d: Math.round(P[i] * L * 10) / 10, from: inc[i - 1], to: inc[i] });
      if (ch.TrackTempCrew || ch.TrackTemp) sum.trackTemp += (ch.TrackTemp || ch.TrackTempCrew)[i];
      if (ch.AirTemp) sum.airTemp += ch.AirTemp[i];
      if (ch.WindVel) sum.windVel += ch.WindVel[i];
      if (ch.WindDir) { sum.ws += Math.sin(ch.WindDir[i]); sum.wc += Math.cos(ch.WindDir[i]); }
    }
    const c = i1 - i0 + 1, fuel = ch.FuelLevel;
    const cond = {
      trackTemp: ch.TrackTemp || ch.TrackTempCrew ? sum.trackTemp / c : null,
      airTemp: ch.AirTemp ? sum.airTemp / c : null,
      windVel: ch.WindVel ? sum.windVel / c : null,
      windDir: ch.WindDir ? (Math.atan2(sum.ws, sum.wc) * 180 / Math.PI + 360) % 360 : null,
      fuelStart: fuel ? fuel[i0] : null,
      fuelUsed: fuel ? fuel[i0] - fuel[i1] : null
    };
    const num = ch.Lap ? ch.Lap[(i0 + i1) >> 1] : lap.seq;
    return { num, official, computed, timeSource, flags, incidents, cond, n0, n1, s };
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
    let L = info.track.lengthM;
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
    if (!laps.length) {
      const short = hd.recordCount > n || (blob.size - hd.bufOff) % hd.bufLen;
      throw new IbtError((short ? 'The file is truncated and holds no complete lap' : 'No complete laps') + ': it never goes from one start/finish crossing to the next.', 'nolaps');
    }
    const origin = ch.Lat && ch.Lon && (ch.Lat[laps[0].i0] || ch.Lon[laps[0].i0]) ? { lat: ch.Lat[laps[0].i0], lon: ch.Lon[laps[0].i0] } : null;
    const out = laps.map((l) => buildLap(ch, n, fs, L, link, l, origin));
    const seen = {};
    for (const l of out) { seen[l.num] = (seen[l.num] || 0) + 1; l.key = seen[l.num] > 1 ? l.num + '.' + seen[l.num] : String(l.num); }

    let start = hd.startDate * 1000, startSource = 'header';
    if (!(start > Date.UTC(2005, 0, 1) && start < Date.UTC(2100, 0, 1))) { start = fileNameStart(name); startSource = start ? 'file name' : 'unknown'; }
    const warnings = [];
    if ((blob.size - hd.bufOff) % hd.bufLen) warnings.push('The last record is incomplete and was ignored.');
    if (hd.recordCount > n) warnings.push('The file is shorter than its header says; only what is there was read.');
    const id = [startSource === 'header' ? hd.startDate : name, info.track.name, info.track.config, info.car.path, info.subSession,
      Math.round(ch.SessionTime[0] * 10)].join('|');
    return {
      id, fileName: name, start, startSource, fs, track: info.track, car: info.car, type: info.type, rubber: info.rubber,
      setup: info.setup, hasLatLon: !!origin, origin, hasSteer: !!ch.SteeringWheelAngle, hasGear: !!ch.Gear, warnings, laps: out
    };
  }

  const IBT = { parse, readHeader, sessionInfo, fileNameStart, IbtError, PAD_M };
  root.IBT = IBT;
  if (typeof module !== 'undefined' && module.exports) module.exports = IBT;

  /* worker entry point */
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = async (ev) => {
      const { job, file, name } = ev.data;
      try {
        let last = 0;
        const session = await parse(file, { name, onProgress: (f) => { if (f - last > 0.02 || f === 1) { last = f; root.postMessage({ job, progress: f }); } } });
        const buffers = [];
        for (const l of session.laps) for (const a of Object.values(l.s)) if (a) buffers.push(a.buffer);
        root.postMessage({ job, session }, buffers);
      } catch (e) {
        root.postMessage({ job, error: e && e.name === 'IbtError' ? e.message : 'Could not read this file (' + (e && e.message || e) + ').' });
      }
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);

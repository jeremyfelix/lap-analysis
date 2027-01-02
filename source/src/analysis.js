/* Lap analysis: resampling, corner and segment detection, corner metrics.
 * No DOM. The definitions follow the original Python analysis (analyze2.py). */
(function (root) {
  'use strict';
  const G_WIN_PAD = 60;

  /* ---------- small numeric helpers ---------- */
  function lowerBound(a, x) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }
  function interp(x, xs, ys) {
    const n = xs.length;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    const i = lowerBound(xs, x);
    if (xs[i] === x) return ys[i];
    return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  }
  function roundEven(v) { const f = Math.floor(v), d = v - f; return d > 0.5 ? f + 1 : d < 0.5 ? f : f + (f & 1); }
  const rd = (v, n) => { const k = 10 ** (n === undefined ? 1 : n); return Math.round(v * k) / k; };
  const finite = (v) => (Number.isFinite(v) ? rd(v) : null);
  /* runs of true as [start, end) pairs */
  function runs(test, from, to) {
    const out = []; let a = -1;
    for (let i = from; i < to; i++) {
      if (test(i)) { if (a < 0) a = i; } else if (a >= 0) { out.push([a, i]); a = -1; }
    }
    if (a >= 0) out.push([a, to]);
    return out;
  }
  function firstSustained(test, start, stop, n) {
    for (const [a, b] of runs(test, start, stop)) if (b - a >= n) return a;
    return null;
  }
  const samples = (seconds, fs) => Math.max(1, Math.round(seconds * fs));
  function gaussianWrap(src, sigma) {
    const n = src.length, h = Math.floor(4 * sigma + 0.5), w = [];
    let sum = 0;
    for (let j = -h; j <= h; j++) { const v = Math.exp(-0.5 * (j / sigma) ** 2); w.push(v); sum += v; }
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let j = -h; j <= h; j++) v += w[j + h] * src[(((i + j) % n) + n) % n];
      out[i] = v / sum;
    }
    return out;
  }

  /* ---------- gears and downshifts, straight from the stored samples ---------- */
  /* the gear reads 0 for a moment during a shift: neutral for half a second or less keeps the gear before it */
  function cleanGear(s) {
    if (!s.gear) return null;
    const out = Int8Array.from(s.gear), m = out.length;
    for (let a = 1; a < m; a++) {
      if (out[a] !== 0 || out[a - 1] === 0) continue;
      let b = a;
      while (b < m && out[b] === 0) b++;
      if (s.t[Math.min(b, m - 1)] - s.t[a] <= 0.5) out.fill(out[a - 1], a, b);
      a = b - 1;
    }
    return out;
  }
  /* every move down to a lower forward gear within the lap itself, at the first sample in the new gear. g is the lateral load
   * the car measured there, null where it has no readings */
  function downshifts(lap) {
    const s = lap.s, gear = cleanGear(s);
    if (!gear) return [];
    const g = gForces(lap), out = [];
    for (let i = Math.max(1, lap.n0); i <= lap.n1; i++) {
      const from = gear[i - 1], to = gear[i], speed = s.speed[i] * 3.6;
      if (to < 1 || to >= from || speed < 20) continue;
      out.push({ m: s.d[i], t: s.t[i], from, to, speed, steer: s.steer ? s.steer[i] * (180 / Math.PI) : null, brake: s.brk[i] * 100, g: g ? Math.abs(g.lat[i]) : null });
    }
    return out;
  }
  /* what the car can do in a corner: the 95th percentile of the measured load over these laps, leaving out the straights.
   * Laps without readings are left out; null if that leaves none */
  function corneringLimit(laps) {
    const v = [];
    for (const lap of laps) {
      const s = lap.s, g = gForces(lap);
      for (let i = lap.n0; g && i <= lap.n1; i++) if (Math.abs(g.lat[i]) > 0.3 && s.speed[i] * 3.6 > 20) v.push(Math.abs(g.lat[i]));
    }
    if (!v.length) return null;
    return Float64Array.from(v).sort()[Math.floor(0.95 * (v.length - 1))];
  }
  /* turning: at least this share of the limit */
  const TURNING_SHARE = 0.5;
  function classifyShift(shift, limit) {
    if (limit === null || shift.g === null || !(shift.g >= TURNING_SHARE * limit)) return null;
    return shift.brake > 5 ? 'turning-braking' : 'turning';
  }
  /* the corner a point leads into: the first whose exit is at or after it, round the lap */
  function cornerAfter(m, turns, L) {
    let pick = -1, near = Infinity;
    turns.forEach((t, i) => { const gap = (((t.exit - m) % L) + L) % L; if (gap < near) { near = gap; pick = i; } });
    return pick;
  }

  /* ---------- per-lap preparation ---------- */
  function prepare(lap, L) {
    const s = lap.s, m = s.d.length, n0 = lap.n0, n1 = lap.n1;
    const raw = { d: s.d, t: s.t, speed: new Float64Array(m), thr: new Float64Array(m), brk: new Float64Array(m), steer: s.steer ? new Float64Array(m) : null };
    for (let i = 0; i < m; i++) {
      raw.speed[i] = s.speed[i] * 3.6; raw.thr[i] = s.thr[i] * 100; raw.brk[i] = s.brk[i] * 100;
      if (raw.steer) raw.steer[i] = s.steer[i] * (180 / Math.PI);
    }
    const src = { speed: raw.speed, thr: raw.thr, brk: raw.brk, steer: raw.steer, gear: s.gear, yaw: s.yaw, x: s.x, y: s.y, t: s.t };
    const D = [];
    for (let d = 0; d < L; d++) D.push(d);
    D.push(L);
    /* interpolation nodes: the lap plus one sample either side, keeping distance strictly increasing */
    const nodes = (from, to) => {
      const idx = [], xd = [];
      for (let i = from; i <= to; i++) if (!idx.length || s.d[i] - xd[xd.length - 1] > 1e-6) { idx.push(i); xd.push(s.d[i]); }
      return { idx, xd };
    };
    /* an incomplete lap has values only over what it covers */
    const lo = lap.partial ? lap.from - 1e-6 : -Infinity, hi = lap.partial ? lap.to + 1e-6 : Infinity;
    const core = nodes(Math.max(0, n0 - 1), Math.min(m - 1, n1 + 1)), all = nodes(0, m - 1);
    const grid = {};
    for (const k of Object.keys(src)) {
      if (!src[k]) { grid[k] = null; continue; }
      const ys = core.idx.map((i) => src[k][i]), out = new Float64Array(D.length);
      let j = 0;
      for (let q = 0; q < D.length; q++) {
        const x = D[q];
        if (x < lo || x > hi) { out[q] = NaN; continue; }
        while (j < core.xd.length - 2 && core.xd[j + 1] < x) j++;
        const a = core.xd[j], b = core.xd[j + 1];
        const f = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
        out[q] = ys[j] + (ys[j + 1] - ys[j]) * f;
      }
      grid[k] = out;
    }
    if (grid.gear) for (let q = 0; q < D.length; q++) grid.gear[q] = roundEven(grid.gear[q]);
    /* the gear as it was at each metre, never a value between two gears */
    const gear = cleanGear(s);
    grid.gearStep = gear && new Float64Array(D.length);
    if (gear) for (let q = 0, j = core.idx[0]; q < D.length; q++) {
      while (j < n1 && s.d[j + 1] <= D[q]) j++;
      grid.gearStep[q] = D[q] < lo || D[q] > hi ? NaN : gear[j];
    }
    if (!lap.partial) { grid.t[0] = 0; grid.t[D.length - 1] = lap.computed; } else if (lap.from === 0) grid.t[0] = 0;

    const whole = {};
    const val = (k, d) => {
      if (d >= 0 && d <= L) {
        if (d === Math.floor(d)) return grid[k][d];
        return interp(d, D, grid[k]);
      }
      if (!whole[k]) whole[k] = all.idx.map((i) => src[k][i]);
      /* no data that far either side of the line (the recording starts or ends there) */
      if (d < all.xd[0] - 1 || d > all.xd[all.xd.length - 1] + 1) return NaN;
      const v = interp(d, all.xd, whole[k]);
      return k === 'gear' ? roundEven(v) : v;
    };
    let brakeRuns = null;
    /* any per-sample array on the grid, with no values outside an incomplete lap */
    const resample = (v) => {
      const out = new Float64Array(D.length);
      for (let q = 0, j = 0; q < D.length; q++) {
        const x = D[q];
        if (x < lo || x > hi) { out[q] = NaN; continue; }
        while (j < core.xd.length - 2 && core.xd[j + 1] < x) j++;
        const a = core.xd[j], b = core.xd[j + 1], f = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
        out[q] = v[core.idx[j]] + (v[core.idx[j + 1]] - v[core.idx[j]]) * f;
      }
      return out;
    };
    return {
      lap, L, D, grid, raw, n0, n1, val, resample,
      /* sample views: the lap alone, or with the running either side of the line */
      view(wraps) { return wraps ? [0, m] : [n0, n1 + 1]; },
      brakeRuns() { return brakeRuns || (brakeRuns = runs((i) => raw.brk[i] > 5, 0, m)); },
      time(d) { return interp(d, D, grid.t); }
    };
  }

  /* ---------- the Sebring International turn table and segments ---------- */
  /* name, direction, speed window, brake window, exit point, apex method */
  const SEBRING_TURNS = [
    ['T1', 'L', [400, 650], [250, 600], 700, 'max', 'high'],
    ['T2', 'R', [690, 830], null, 780, 'centroid', 'medium-high'],
    ['T3', 'L', [880, 975], [780, 960], 1000, 'max', 'high'],
    ['T4', 'R', [976, 1045], null, 1045, 'max', 'medium-high'],
    ['T5', 'L', [1058, 1195], [1030, 1180], 1220, 'max', 'high'],
    ['T6', 'R', [1215, 1470], null, 1470, 'centroid', 'medium'],
    ['T7', 'R', [1900, 2035], [1750, 2000], 2150, 'max', 'high'],
    ['T8', 'R', [2085, 2290], null, 2290, 'centroid', 'medium'],
    ['T9', 'L', [2350, 2470], null, 2470, 'max', 'medium-high'],
    ['T10', 'R', [2700, 2815], [2560, 2790], 2830, 'max', 'high'],
    ['T11', 'L', [2825, 3010], null, 3010, 'max', 'high'],
    ['T12', 'R', [3020, 3110], null, 3110, 'max', 'medium-high'],
    ['T13', 'R', [3185, 3325], [3100, 3300], 3400, 'max', 'high'],
    ['T14', 'L', [3610, 3845], null, 3840, 'centroid', 'medium-high'],
    ['T15', 'R', [3935, 4150], [3840, 4050], 4140, 'max', 'medium-high'],
    ['T16', 'R', [4170, 4320], [4100, 4280], 4450, 'max', 'high'],
    ['T17', 'R', [5205, 5540], [5000, 5400], 5700, 'max', 'high']];
  const SEBRING_SEGMENTS = [['T1-2', 0, 780], ['T3-5', 780, 1220], ['T6', 1220, 1750], ['T7-9', 1750, 2560], ['T10-12', 2560, 3100],
    ['T13', 3100, 3550], ['T14', 3550, 3840], ['T15-16', 3840, 4800], ['T17', 4800, null]];

  /* ---------- the Circuit Bugatti turn table and segments, numbered as the circuit does ---------- */
  /* windows measured on wet laps in an F4 car, and the braking checked against dry ones; 7/8 and 13/14 are double apexes, split where the line opens between them */
  const BUGATTI_TURNS = [
    ['T1', 'R', [450, 650], null, 650, 'centroid', 'medium'],
    ['T2', 'L', [770, 865], [500, 850], 866, 'max', 'high'],
    ['T3', 'R', [866, 985], [850, 970], 1000, 'max', 'high'],
    ['T4', 'L', [985, 1145], null, 1110, 'centroid', 'medium'],
    ['T5', 'R', [1150, 1505], [1080, 1300], 1560, 'centroid', 'medium-high'],
    ['T6', 'L', [1650, 1950], [1540, 1780], 2030, 'max', 'high'],
    ['T7', 'R', [2225, 2330], [2060, 2320], 2330, 'max', 'high'],
    ['T8', 'R', [2330, 2430], null, 2540, 'max', 'medium-high'],
    ['T9', 'L', [2990, 3116], [2800, 3100], 3117, 'max', 'high'],
    ['T10', 'R', [3117, 3240], null, 3300, 'max', 'medium-high'],
    ['T11', 'R', [3400, 3570], [3300, 3540], 3560, 'max', 'high'],
    ['T12', 'L', [3572, 3765], [3540, 3650], 3765, 'max', 'high'],
    ['T13', 'R', [3795, 3905], [3700, 3900], 3905, 'max', 'high'],
    ['T14', 'R', [3905, 4000], null, 4080, 'max', 'medium-high']];
  const BUGATTI_SEGMENTS = [['T1-3', 0, 1050], ['T4-5', 1050, 1540], ['T6', 1540, 2080], ['T7-8', 2080, 2810], ['T9-10', 2810, 3310],
    ['T11-12', 3310, 3770], ['T13-14', 3770, null]];

  function isSebring(track) { return track.display === 'Sebring International Raceway' && track.config === 'International'; }
  /* circuits with a built-in table: name, which recordings are of it, turns, segments */
  const PROFILES = [
    ['Sebring International', isSebring, SEBRING_TURNS, SEBRING_SEGMENTS],
    ['Circuit Bugatti', (track) => track.name === 'lemans bugatti' && !track.config, BUGATTI_TURNS, BUGATTI_SEGMENTS]];
  function buildProfile([name, , turns, segments], L) {
    return {
      name,
      turns: turns.map(([name, dir, win, bw, exit, method, confidence]) => ({ name, dir, win, bw, exit, method, confidence, wraps: false })),
      segments: segments.map(([label, a, b]) => ({ label, start: a, end: b === null ? L : b }))
    };
  }
  const sebringProfile = (L) => buildProfile(PROFILES[0], L);
  function trackProfile(track, L) {
    const p = PROFILES.find((x) => x[1](track));
    return p ? buildProfile(p, L) : null;
  }

  /* apex, radius and turn-in threshold of each corner, from the reference lap */
  function refCurvature(ref) {
    const N = ref.D.length, c = new Float64Array(N);
    for (let i = 0; i < N; i++) c[i] = ref.grid.yaw[i] / (Math.max(ref.grid.speed[i], 3.6) / 3.6);
    return gaussianWrap(c, 6);
  }
  function turnInfo(turns, ref, curv) {
    const c = curv || refCurvature(ref), N = ref.D.length, L = ref.L, M = N - 1;
    const out = turns.map((t) => {
      const sg = t.dir === 'L' ? 1 : -1;
      let peakK = 0, apex = Math.round(t.win[0]), sk = 0, sdk = 0, minV = Infinity, peak = 0;
      for (let m = Math.floor(t.win[0]); m < Math.floor(t.win[1]); m++) {
        const q = m >= 0 && m < N ? m : ((m % M) + M) % M;
        const k = Math.max(c[q] * sg, 0);
        const d = m >= 0 && m < N ? ref.D[m] : m;
        if (k > peakK) { peakK = k; apex = d; }
        sk += k; sdk += d * k;
        const speed = ref.val('speed', m), steer = ref.grid.steer ? ref.val('steer', m) * sg : NaN;
        if (speed < minV) minV = speed;
        if (steer > peak) peak = steer;
      }
      if (t.method === 'centroid' && sk > 0) apex = roundEven(sdk / sk);
      let apexLap = Math.floor(apex);
      if (apexLap < 0) apexLap = Math.floor(apexLap + L); else if (apexLap >= L) apexLap = Math.floor(apexLap - L);
      /* where the bend begins: back from the tightest point until the curvature is under a quarter of it */
      const bendAt = (m) => c[((m % M) + M) % M] * sg;
      let entry = Math.floor(apex);
      for (const stop = Math.floor(t.win[0]); entry > stop && bendAt(entry - 1) >= 0.25 * peakK;) entry--;
      return Object.assign({}, t, {
        apex: Math.floor(apex), apexLap, entry, minRadius: peakK > 0 ? Math.round(1 / peakK) : null, refMin: rd(minV),
        /* a quarter of the peak, at least 8 degrees; a bend that takes less than 16 goes by half its peak, or it would never be reached */
        turnInThreshold: rd(Math.max(2, Math.min(8, 0.5 * peak), 0.25 * peak))
      });
    });
    /* the second of a double apex, its window starting where the first one's ends the same way round: steering held since
     * before the first apex is that one's turn-in, not its own */
    out.forEach((t, i) => { const p = out[i - 1]; t.heldFrom = p && p.dir === t.dir && p.win[1] === t.win[0] ? p.apex : null; });
    return out;
  }

  /* ---------- automatic corner detection ---------- */
  /* curvature of the line driven: how far its direction turns between the 12 m before and after each metre */
  function pathCurvature(ref) {
    const n = ref.D.length - 1, H = 12, { x, y } = ref.grid;
    /* past either end, carry on from the other: the two ends need not meet exactly */
    const at = (v, j) => (j < 0 ? v[j + n] - (v[n] - v[0]) : j > n ? v[j - n] + (v[n] - v[0]) : v[j]);
    return Float64Array.from({ length: n }, (_, i) => {
      let turn = Math.atan2(at(y, i + H) - y[i], at(x, i + H) - x[i]) - Math.atan2(y[i] - at(y, i - H), x[i] - at(x, i - H));
      turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
      return turn / H;
    });
  }
  /* A slide and its catch make the yaw rate drop or reverse for a moment in mid-corner, which would cut the corner
   * in two. Where the yaw rate stops showing a bend for a short stretch but the line driven carries straight on
   * turning, and the two clearly disagree, take the curvature from the line there, blended at the edges.
   * slid marks the metres taken wholly from the line: a corner is not split in two there either. */
  function mendSlides(c, ref, TH) {
    const path = pathCurvature(ref), n = path.length, MARGIN = 15, BLEND = 8, wrap = (i) => ((i % n) + n) % n;
    const weight = new Float64Array(n);
    for (const sg of [1, -1]) {
      const bent = (i) => c[wrap(i)] * sg > TH;
      let first = 0;
      while (first < n && !bent(first)) first++;
      for (let i = first + 1; i < first + n; i++) {
        if (bent(i)) continue;
        let e = i, carries = true, apart = 0;
        for (; !bent(e) && e < first + n; e++) {
          const k = path[wrap(e)] * sg;
          if (k <= TH) carries = false;
          apart = Math.max(apart, k - c[wrap(e)] * sg);
        }
        if (carries && e - i <= 60 && apart > 0.004) {
          for (let j = i - MARGIN - BLEND; j < e + MARGIN + BLEND; j++) {
            const out = Math.max(i - MARGIN - j, j - (e - 1) - MARGIN, 0);
            weight[wrap(j)] = Math.max(weight[wrap(j)], 1 - out / BLEND);
          }
        }
        i = e;
      }
    }
    const curv = c.slice();
    for (let i = 0; i < n; i++) if (weight[i] > 0) curv[i] += weight[i] * (path[i] - c[i]);
    return { curv, slid: Array.from(weight, (w) => w === 1) };
  }
  /* The reference lap's braking zones in lap order, {o: where it starts, end}. Applications belong to one zone unless
   * the car got going again between them: it picked up REGAIN km/h on the slowest it had been since the brakes came off. */
  const REGAIN = 3;
  function brakeGroups(ref) {
    const L = ref.L, { d, brk } = ref.raw, wrap = (m) => ((m % L) + L) % L;
    const found = [];
    for (const [a, b] of ref.brakeRuns()) {
      /* the recording either side of the lap holds other laps' braking */
      if (b - a < 6 || d[a] >= L || d[b - 1] < 0) continue;
      let peak = 0; for (let i = a; i < b; i++) peak = Math.max(peak, brk[i]);
      if (peak < 10) continue;
      const o = wrap(d[a]);
      found.push({ o, end: o + d[b - 1] - d[a] });
    }
    found.sort((p, q) => p.o - q.o);
    const together = (g, o) => {
      if (o <= g.end) return true;
      for (let m = Math.round(g.end), low = Infinity; m <= o; m++) {
        const v = ref.val('speed', Math.round(wrap(m)));
        if (v - low >= REGAIN) return false;
        low = Math.min(low, v);
      }
      return true;
    };
    const groups = [];
    for (const z of found) {
      const g = groups[groups.length - 1];
      if (g && together(g, z.o)) g.end = Math.max(g.end, z.end); else groups.push(z);
    }
    /* the last one may run on into the first, across the line */
    if (groups.length > 1) {
      const last = groups[groups.length - 1], first = groups[0];
      if (together(last, first.o + L)) { last.end = Math.max(last.end, first.end + L); groups.shift(); }
    }
    return groups;
  }
  /* gps: the lap's x and y are positions, not a path worked out from the yaw rate itself */
  function lapBends(prep, gps) {
    const c = refCurvature(prep);
    return gps === false || prep.D.length < 50 ? { curv: c, slid: [] } : mendSlides(c, prep, 1 / 700);
  }
  /* The bends of the track as the laps usually drive them: the median curvature at each metre. One lap's line makes a
   * gentle bend come and go and moves the tightest point of a long one, so corners found on the reference lap alone
   * changed number with it. */
  const bendsOf = new WeakMap();
  function usualBends(laps) {
    const each = laps.map((l) => { let b = bendsOf.get(l.prep); if (!b) bendsOf.set(l.prep, (b = lapBends(l.prep, l.gps))); return b; });
    if (each.length === 1) return each[0];
    const n = each[0].curv.length, curv = new Float64Array(n), slid = new Array(n), at = new Float64Array(each.length), h = each.length >> 1;
    for (let i = 0; i < n; i++) {
      let s = 0;
      each.forEach((b, k) => { at[k] = b.curv[i]; if (b.slid[i]) s++; });
      at.sort();
      curv[i] = each.length % 2 ? at[h] : (at[h - 1] + at[h]) / 2;
      slid[i] = s * 2 > each.length;
    }
    return { curv, slid };
  }
  /* bends: from usualBends; without it, those of the reference lap. Braking is the reference lap's either way */
  function detectCorners(ref, gps, bends) {
    const L = ref.L, N = Math.max(8, ref.D.length - 1);
    const TH = 1 / 700;
    const { curv: c, slid } = bends || lapBends(ref, gps);
    let start = 0;
    for (let i = 0; i < N; i++) if (Math.abs(c[i]) < Math.abs(c[start])) start = i;
    const at = (j) => c[(start + j) % N];
    const side = (j) => (at(j) > TH ? 1 : at(j) < -TH ? -1 : 0);
    let regions = [];
    for (let j = 0; j < N;) {
      const sg = side(j); let e = j + 1;
      while (e < N && side(e) === sg) e++;
      if (sg) regions.push({ s: j, e, sg });
      j = e;
    }
    /* a circle all the way round (no point below the threshold) */
    if (regions.length === 1 && regions[0].e - regions[0].s >= N) regions = [0, 1, 2, 3].map((q) => ({ s: Math.floor(q * N / 4), e: Math.floor((q + 1) * N / 4), sg: regions[0].sg }));
    else {
      const merged = [];
      for (const r of regions) {
        const p = merged[merged.length - 1];
        if (p && p.sg === r.sg && r.s - p.e < 15) p.e = r.e; else merged.push(Object.assign({}, r));
      }
      regions = merged;
    }
    /* split a long same-direction region where the curvature all but disappears between two peaks */
    const split = [];
    const work = regions.slice();
    while (work.length) {
      const r = work.shift();
      let cut = -1, best = 0.3;
      const k = []; for (let j = r.s; j < r.e; j++) k.push(at(j) * r.sg);
      const left = k.slice(), right = k.slice();
      for (let i = 1; i < k.length; i++) left[i] = Math.max(left[i - 1], k[i]);
      for (let i = k.length - 2; i >= 0; i--) right[i] = Math.max(right[i + 1], k[i]);
      for (let i = 50; i < k.length - 50; i++) { if (slid[(start + r.s + i) % N]) continue; const ratio = k[i] / Math.min(left[i], right[i]); if (ratio < best) { best = ratio; cut = r.s + i; } }
      if (cut < 0) split.push(r); else work.unshift({ s: r.s, e: cut, sg: r.sg }, { s: cut, e: r.e, sg: r.sg });
    }
    for (const r of split) {
      let h = 0, peak = 0, pj = r.s;
      for (let j = r.s; j < r.e; j++) { h += at(j); const k = Math.abs(at(j)); if (k > peak) { peak = k; pj = j; } }
      r.heading = Math.abs(h) * 180 / Math.PI; r.peak = peak; r.pj = pj;
      r.flat = Math.abs(h) / (r.e - r.s) / peak;
    }
    let found = split.filter((r) => r.heading >= 9.5);
    /* a small wiggle right next to a much bigger corner is a steering correction, not a corner */
    found = found.filter((r, i) => !(r.heading < 15 && [found[i - 1], found[i + 1]].some((o) => o && o.heading > 4 * r.heading && Math.max(o.s - r.e, r.s - o.e) < 15)));

    const corners = found.map((r) => {
      const shift = Math.floor((start + r.pj) % N) - (start + r.pj);
      const s = start + r.s + shift, e = start + r.e + shift, apex = start + r.pj + shift;
      return { s, e, apex, dir: r.sg > 0 ? 'L' : 'R', heading: Math.round(r.heading), method: r.flat > 0.62 && r.e - r.s > 150 && r.peak < 1 / 150 ? 'centroid' : 'max', confidence: 'detected' };
    }).sort((a, b) => a.apex - b.apex);

    const n = corners.length;
    const prevOf = (i) => (i > 0 ? corners[i - 1] : n ? shiftCorner(corners[n - 1], -L) : null);
    const nextOf = (i) => (i < n - 1 ? corners[i + 1] : n ? shiftCorner(corners[0], L) : null);
    function shiftCorner(q, by) { return Object.assign({}, q, { s: q.s + by, e: q.e + by, apex: q.apex + by, ref: q }); }

    /* which corner does each braking zone of the reference lap belong to */
    const on = new Array(n).fill(null), groups = brakeGroups(ref);
    groups.forEach((g, k) => {
      const next = groups[(k + 1) % groups.length].o + (k === groups.length - 1 ? L : 0);
      /* the slowest corner with its apex in [from, to], round the lap too */
      const slowest = (from, to) => {
        let pick = -1, slow = Infinity;
        corners.forEach((q, i) => {
          const v = ref.val('speed', Math.round(q.apex));
          if (v < slow && [-L, 0, L].some((shift) => q.apex + shift >= from && q.apex + shift <= to)) { slow = v; pick = i; }
        });
        return pick;
      };
      /* a corner reached only after the brakes have gone on again counts only if there is no nearer one: two dabs before one corner */
      let pick = slowest(g.o, Math.min(g.end + 180, next));
      if (pick < 0) pick = slowest(g.o, g.end + 180);
      if (pick < 0) {
        let near = 450;
        for (let i = 0; i < n; i++) for (const shift of [-L, 0, L]) { const gap = corners[i].apex + shift - g.o; if (gap >= 0 && gap < near) { near = gap; pick = i; } }
      }
      if (pick < 0) return;
      let rel = g.o;
      while (rel > corners[pick].apex) rel -= L;
      while (rel < corners[pick].apex - L) rel += L;
      if (on[pick] === null || rel < on[pick]) on[pick] = rel;
    });

    corners.forEach((q, i) => {
      const p = prevOf(i), x = nextOf(i);
      let lo = Math.max(q.s - G_WIN_PAD, n > 1 ? (p.e + q.s) / 2 : q.s - G_WIN_PAD);
      let hi = Math.min(q.e + G_WIN_PAD, n > 1 ? (x.s + q.e) / 2 : q.e + G_WIN_PAD);
      lo = Math.floor(Math.min(lo, q.apex - 5)); hi = Math.ceil(Math.max(hi, q.apex + 5));
      q.win = [lo, hi];
      const floor = n > 1 ? p.apex + 10 : q.apex - 400;
      let bwLo = on[i] !== null ? Math.max(floor, on[i] - 150) : Math.max(floor, q.s - 100);
      bwLo = Math.floor(Math.min(bwLo, on[i] !== null ? on[i] - 5 : q.apex - 5));
      q.bw = [bwLo, Math.ceil(q.apex)];
      const nextIdx = (i + 1) % n;
      const nextOn = on[nextIdx] === null ? null : on[nextIdx] + (i === n - 1 ? L : 0);
      let ex = Math.min(q.e + 150, n > 1 ? x.s : q.e + 150);
      if (nextOn !== null && nextOn > q.apex) ex = Math.min(ex, nextOn - 10);
      q.exit = Math.round(Math.max(ex, q.apex + 10));
      q.braked = on[i] !== null;
    });
    /* a flat corner must not claim braking that belongs to a braked neighbour */
    corners.forEach((q, i) => {
      if (q.braked) return;
      for (let j = 0; j < n; j++) {
        if (j === i || !corners[j].braked) continue;
        const [a, b] = corners[j].bw;
        if (a < q.bw[1] && b > q.bw[0]) { if (a > q.bw[0]) q.bw = [q.bw[0], a]; else q.bw = [Math.min(b, q.bw[1]), q.bw[1]]; }
      }
      if (q.bw[1] - q.bw[0] < 10) q.bw = null;
    });
    corners.forEach((q, i) => {
      q.name = 'C' + (i + 1);
      q.wraps = q.win[0] < 0 || q.win[1] > L || q.exit > L || !!(q.bw && q.bw[0] < 0);
      delete q.ref;
    });
    return { corners, curv: c };
  }

  /* ---------- corner metrics for one lap ---------- */
  /* of brake runs as [from, to) sample pairs, those under 30 m apart joined into one application: the one with the most
   * pressure over time, as {onset, release, peak} */
  function mainBraking(q, d, br) {
    const groups = [[q[0]]];
    for (const e of q.slice(1)) {
      const g = groups[groups.length - 1];
      if (d[e[0]] - d[g[g.length - 1][1] - 1] < 30) g.push(e); else groups.push([e]);
    }
    const load = (g) => g.reduce((s, [a, b]) => { for (let i = a; i < b; i++) s += br[i]; return s; }, 0);
    let main = groups[0];
    for (const g of groups) if (load(g) > load(main)) main = g;
    let peak = 0;
    for (const [a, b] of main) for (let i = a; i < b; i++) peak = Math.max(peak, br[i]);
    return { onset: main[0][0], release: main[main.length - 1][1], peak };
  }
  /* where the throttle comes back: the first sample over 20% from `start`, and over 95% after it, both before `end`.
   * Neither if it never went under 20% from `since` on */
  function throttleBack(th, since, start, end, last, fs) {
    let low = Infinity;
    for (let i = since, stop = Math.min(last, Math.max(end, start + 1)); i < stop; i++) low = Math.min(low, th[i]);
    const pickup = low < 20 ? firstSustained((i) => th[i] > 20, start, end, samples(0.05, fs)) : null;
    return { pickup, full: pickup === null ? null : firstSustained((i) => th[i] > 95, pickup, end, samples(0.25, fs)) };
  }

  function turnMetrics(P, turn, fs) {
    const { raw, L, val } = P, { win, bw } = turn, ex = turn.exit, ap = turn.apex, sg = turn.dir === 'L' ? 1 : -1;
    const [v0, v1] = P.view(turn.wraps), d = raw.d, br = raw.brk, th = raw.thr, t = raw.t;
    const norm = (m) => (m === null ? null : rd(turn.wraps ? (((m % L) + L) % L) : m));
    const dist = (i) => d[Math.min(i, v1 - 1)];
    let im = Math.floor(win[0]), vmin = Infinity, thrMin = Infinity;
    const last = Math.floor(win[1]) - 1;
    for (let m = Math.floor(win[0]); m <= last; m++) {
      const v = val('speed', m);
      if (v < vmin) { vmin = v; im = m; }
      const pedal = val('thr', m);
      if (pedal < thrMin) thrMin = pedal;
    }
    const out = {
      speed_at_apex_kmh: finite(val('speed', ap)), min_speed_kmh: rd(vmin), min_speed_m: Math.round(norm(im)),
      min_speed_at_window_edge: im === Math.floor(win[0]) || im === last,
      entry_speed_kmh: finite(val('speed', turn.entry)), exit_speed_kmh: finite(val('speed', ex)), brake_onset_m: null, brake_release_m: null, peak_brake_pct: null,
      brake_applications: null, brake_short_taps: null, turn_in_m: null, throttle_pickup_m: null, pickup_after: null,
      full_throttle_m: null, throttle_lifts: null, throttle_brake_overlap_s: null, min_throttle_pct: rd(thrMin),
      gear_at_min_speed: P.grid.gear ? Math.round(val('gear', im)) : null
    };
    let onset = null, release = null;
    if (bw) {
      const q = []; let taps = 0;
      for (const [a, b] of P.brakeRuns()) {
        const lo = Math.max(a, v0), hi = Math.min(b, v1);
        if (hi <= lo || !(bw[0] <= d[lo] && d[lo] < bw[1])) continue;
        if (hi - lo >= samples(0.1, fs)) q.push([lo, hi]); else taps++;
      }
      out.brake_short_taps = taps; out.brake_applications = 0;
      if (q.length) {
        const main = mainBraking(q, d, br), pk = main.peak;
        onset = main.onset; release = main.release;
        let both = 0;
        for (let i = onset; i < release; i++) if (br[i] > 5 && th[i] > 5) both++;
        Object.assign(out, { brake_onset_m: norm(d[onset]), brake_release_m: norm(dist(release)), peak_brake_pct: rd(pk), brake_applications: q.length, throttle_brake_overlap_s: rd(both / fs, 3) });
      }
    }
    if (raw.steer) {
      const merged = [];
      for (const [a, b] of runs((i) => raw.steer[i] * sg >= turn.turnInThreshold, v0, v1)) {
        const p = merged[merged.length - 1];
        if (p && a - p[1] < samples(0.3, fs)) p[1] = b; else merged.push([a, b]);
      }
      const c = merged.find(([a, b]) => b - a >= samples(0.2, fs) && d[a] < ap + 30 && d[b - 1] > ap - 30);
      /* its own turn-in, not steering held since the corner before: within 150 m of the apex, or, as the tightest point of a
       * long corner can be further on than that, from 50 m before the window */
      if (c && d[c[0]] >= Math.min(ap - 150, win[0] - 50) && (turn.heldFrom === null || d[c[0]] > turn.heldFrom)) out.turn_in_m = norm(d[c[0]]);
    }
    /* throttle pickup and full throttle, searched up to the next corner's braking */
    const search = (x) => { let lo = v0, hi = v1; while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < x) lo = m + 1; else hi = m; } return lo; };
    let end = search(Math.max(ex, win[1]));
    for (const [a0, b] of P.brakeRuns()) {
      const a = Math.max(a0, v0), bb = Math.min(b, v1);
      if (bb - a < samples(0.1, fs) || !(d[a] > ap) || (release !== null && a < release)) continue;
      let pk = 0; for (let i = a; i < bb; i++) pk = Math.max(pk, br[i]);
      if (pk > 15) { end = Math.min(end, a); break; }
    }
    const w0 = Math.min(search(win[0]), v1 - 1);
    let start, after;
    if (release !== null) { start = release; after = 'brake_release'; }
    else {
      start = w0; after = 'min_speed';
      for (let i = w0, stop = search(win[1]); i < stop; i++) if (raw.speed[i] < raw.speed[start]) start = i;
    }
    const back = throttleBack(th, onset !== null ? onset : w0, start, end, v1, fs), ip = back.pickup;
    if (ip !== null) {
      out.throttle_pickup_m = norm(d[ip]); out.pickup_after = after;
      if (back.full !== null) out.full_throttle_m = norm(d[back.full]);
      let max = -Infinity; const drop = new Float64Array(Math.max(0, end - ip));
      for (let i = ip; i < end; i++) { max = Math.max(max, th[i]); drop[i - ip] = max - th[i]; }
      out.throttle_lifts = runs((i) => drop[i] > 10, 0, drop.length).filter(([a, b]) => b - a >= samples(0.1, fs)).map(([a, b]) => {
        let mn = Infinity; for (let i = a; i < b; i++) mn = Math.min(mn, th[ip + i]);
        return { m: norm(d[ip + a]), min_pct: rd(mn), dur_s: rd((b - a) / fs, 2) };
      });
    }
    return out;
  }

  /* ---------- time through a corner ---------- */
  /* the same two places for every lap: from the earlier of the window's start and 20 m before the reference lap first braked,
   * but never before the previous corner's exit (round the lap too), to this corner's exit */
  const GATE_LEAD = 20;
  function cornerGates(turns, ref) {
    const L = ref.L, fs = ref.fs, order = turns.slice().sort((a, b) => a.apexLap - b.apexLap), n = order.length;
    order.forEach((t, i) => {
      let start = t.win[0];
      if (t.bw) {
        const [v0, v1] = ref.view(t.wraps), d = ref.raw.d;
        const first = ref.brakeRuns().find(([a, b]) => Math.min(b, v1) - Math.max(a, v0) >= samples(0.1, fs) && d[Math.max(a, v0)] >= t.bw[0] && d[Math.max(a, v0)] < t.bw[1]);
        if (first) start = Math.min(start, d[Math.max(first[0], v0)] - GATE_LEAD);
      }
      const p = order[(i + n - 1) % n];
      /* the previous corner, moved by whole laps so that it comes just before this one */
      let by = 0;
      while (p.apex + by >= t.apex) by -= L;
      while (p.apex + by < t.apex - L) by += L;
      start = Math.floor(Math.max(start, p.exit + by));
      t.gate = start < t.exit ? [start, t.exit] : null;
    });
  }
  function cornerTime(P, gate) {
    if (!gate) return null;
    const s = P.val('t', gate[1]) - P.val('t', gate[0]);
    return Number.isFinite(s) ? s : null;
  }

  /* ---------- brake point as a distance board ---------- */
  /* the boards of a corner count down to one fixed point for every lap: the reference lap's turn-in, else the start of the bend */
  function boardZero(turn, refMetrics, L) {
    const fromTurnIn = refMetrics.turn_in_m !== null;
    const m = fromTurnIn ? refMetrics.turn_in_m : turn.entry;
    return { m: ((m % L) + L) % L, from: fromTurnIn ? 'turn_in' : 'bend' };
  }
  /* metres left to the zero point when the brakes went on; negative if that was after it */
  function brakeBoard(turn, metrics, L) {
    if (metrics.brake_onset_m === null) return null;
    const gap = (((turn.board.m - metrics.brake_onset_m) % L) + L) % L;
    return rd(gap > L / 2 ? gap - L : gap);
  }

  /* ---------- automatic segments ---------- */
  function buildSegments(preps, corners, L) {
    const n = preps.length, N = Math.ceil(L) + 1;
    const clean = new Uint16Array(N);
    for (const p of preps) for (let q = 0; q < p.D.length; q++) if (p.grid.thr[q] >= 95 && p.grid.brk[q] <= 5) clean[q]++;
    let zones = [];
    for (const p of preps) {
      for (const [a, b] of p.brakeRuns()) {
        if (b - a < 6) continue;
        let pk = 0; for (let i = a; i < b; i++) pk = Math.max(pk, p.raw.brk[i]);
        const o = p.raw.d[a];
        if (pk > 15 && o >= 0 && o < L) zones.push([o, Math.min(L, p.raw.d[b - 1])]);
      }
    }
    zones.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const z of zones) {
      const p = merged[merged.length - 1];
      if (p && z[0] - p[1] < 60) p[1] = Math.max(p[1], z[1]); else merged.push(z.slice());
    }
    const need = Math.max(1, Math.ceil(0.8 * n));
    /* best point in [lo, hi]: most laps flat out and off the brake, then nearest to `want` */
    const pickPoint = (lo, hi, want) => {
      let best = null;
      for (let x = Math.max(1, Math.ceil(lo)); x <= Math.min(Math.floor(L) - 1, Math.floor(hi)); x++) {
        const c = Math.min(clean[x], clean[Math.max(0, x - 8)], clean[Math.min(N - 1, x + 8)]);
        if (c < need) continue;
        if (!best || c > best.c || (c === best.c && Math.abs(x - want) < Math.abs(best.x - want))) best = { x, c };
      }
      return best;
    };
    const cuts = [], minLen = Math.min(100, L / 12), edge = Math.min(60, L / 20);
    const add = (p) => { if (p && p.x > edge && p.x < L - edge && cuts.every((c) => Math.abs(c - p.x) >= minLen)) cuts.push(p.x); };
    for (const [o] of merged) add(pickPoint(Math.max(edge, o - 350, (cuts.length ? cuts[cuts.length - 1] + minLen : 0)), o - 12, o - 60));
    /* few or no braking zones (ovals, flat-out laps): split on the straights between corners */
    if (cuts.length < 2) {
      for (let i = 0; i < corners.length - 1; i++) {
        const a = corners[i].e, b = corners[i + 1].s;
        if (b - a >= 20) add(pickPoint(a, b, (a + b) / 2));
      }
    }
    if (!cuts.length) for (let q = 1; q < 4; q++) cuts.push(Math.round(q * L / 4));
    cuts.sort((a, b) => a - b);
    const edges = [0, ...cuts, L];
    return edges.slice(0, -1).map((a, i) => ({ start: a, end: edges[i + 1] }));
  }

  function labelSegments(segments, corners, names) {
    const seen = {};
    return segments.map((s) => {
      if (s.label) return s;
      const inside = corners.filter((c) => c.apexLap >= s.start && c.apexLap < s.end).sort((a, b) => a.apexLap - b.apexLap);
      let label = 'Straight';
      if (inside.length) {
        const a = inside[0].name, b = inside[inside.length - 1].name;
        const na = names ? names(inside[0]) : a, nb = names ? names(inside[inside.length - 1]) : b;
        label = inside.length === 1 ? na : na === a && nb === b ? a + '–' + b.replace(/^C/, '') : na + ' – ' + nb;
      }
      seen[label] = (seen[label] || 0) + 1;
      return Object.assign({ label: seen[label] > 1 ? label + ' (' + seen[label] + ')' : label }, s);
    });
  }

  /* ---------- wet and dry ---------- */
  /* TrackWetness as irsdk numbers it. A lap is wet from "very lightly wet" up, on average. Without a value it is dry:
   * iRacing had no rain before the channel */
  const WET = 3;
  const WETNESS = ['unknown', 'dry', 'mostly dry', 'very lightly wet', 'lightly wet', 'moderately wet', 'very wet', 'extremely wet'];
  const wetnessName = (mean) => WETNESS[Math.round(mean)] || WETNESS[0];
  const isWetLap = (lap) => lap.cond.wetness >= WET;
  /* most of its complete laps, or of its incomplete ones if it has no complete lap; a tie is dry */
  function isWetSession(session) {
    const laps = session.laps.length ? session.laps : session.partials || [];
    return laps.filter(isWetLap).length * 2 > laps.length;
  }

  /* ---------- flags and default selection ---------- */
  const PACE_SLOW = 1.07, PACE_INCIDENT = 1.03;
  /* wet: whether the laps' group is a wet one. A lap in the other condition is flagged as such, and is neither the best nor slow */
  function flagLaps(laps, withIncidents, wet) {
    const other = (l) => typeof wet === 'boolean' && isWetLap(l) !== wet;
    const hard = (l) => l.flags.pit || l.flags.stop || l.flags.reset || l.flags.invalid;
    let best = Infinity;
    for (const l of laps) if (!hard(l) && !other(l)) best = Math.min(best, l.official);
    return laps.map((l) => {
      const f = [];
      if (l.flags.pit) f.push('pit');
      if (l.flags.stop) f.push('stop');
      if (l.flags.reset) f.push('reset');
      if (l.flags.invalid) f.push('invalid');
      if (l.incidents.length) f.push('incident');
      if (other(l)) f.push(wet ? 'dry' : 'wet');
      else if (l.official > best * PACE_SLOW) f.push('slow');
      const incidentOk = !!withIncidents && f.length === 1 && f[0] === 'incident' && l.official <= best * PACE_INCIDENT;
      return { flags: f, defaultSelected: f.length === 0 || incidentOk };
    });
  }

  /* ---------- the whole analysis ---------- */
  /* what one lap does at every corner and over every segment. tm: its corner metrics, if already at hand */
  function lapMetrics(turns, segments, P, fs, tm) {
    if (!tm) {
      tm = {};
      for (const t of turns) tm[t.name] = turnMetrics(P, t, fs);
    }
    const { d, thr, brk } = P.raw;
    const coast = (a, b) => { let c = 0; for (let i = P.n0; i <= P.n1; i++) if (thr[i] < 5 && brk[i] < 5 && d[i] >= a && d[i] < b) c++; return c / fs; };
    return {
      turns: tm,
      segments: segments.map((s) => ({ time: P.time(s.end) - P.time(s.start), exit_speed_kmh: P.val('speed', s.end), coasting_s: coast(s.start, s.end) })),
      coasting_s: coast(-Infinity, Infinity)
    };
  }
  /* the time through every corner, once the gates are set */
  const lapTimes = (turns, P) => Object.fromEntries(turns.map((t) => [t.name, cornerTime(P, t.gate)]));
  /* the same for a lap that had no part in the analysis: measured against the result, which it leaves as it was */
  function guestMetrics(result, P, fs) {
    const out = lapMetrics(result.turns, result.segments, P, fs), ref = result.perLap[result.refId].segments;
    out.segments.forEach((s, i) => { s.delta = s.time - ref[i].time; });
    out.times = lapTimes(result.turns, P);
    return out;
  }
  /* laps: [{id, prep, time, flags: [..], incidents: [{d}]}]; all of one track, config and car */
  function analyze({ laps, refId, L, fs, profile, names, cache }) {
    if (!laps.length) return null;
    const byTime = laps.slice().sort((a, b) => a.time - b.time);
    const ref = laps.find((l) => l.id === refId) || byTime.find((l) => !l.flags.length) || byTime[0];
    let turns, segments, detected = !profile;
    if (profile) {
      turns = turnInfo(profile.turns, ref.prep);
      segments = profile.segments.map((s) => Object.assign({}, s));
    } else {
      const det = detectCorners(ref.prep, ref.gps, usualBends(laps));
      turns = turnInfo(det.corners, ref.prep, det.curv).map((t, i) => Object.assign(t, { name: det.corners[i].name }));
      segments = buildSegments(laps.map((l) => l.prep), det.corners, L);
    }
    const nameOf = names && names.corner ? names.corner : null;
    segments = labelSegments(segments, turns, nameOf);
    /* metrics depend only on the lap and the corner definition, so they are cached across recalculations */
    const sig = turns.map((t) => [t.dir, t.win, t.bw, t.exit, t.apex, t.turnInThreshold].join()).join(';');
    if (cache && cache.sig !== sig) { cache.sig = sig; cache.map = new Map(); }
    const perLap = {};
    for (const l of laps) {
      perLap[l.id] = lapMetrics(turns, segments, l.prep, fs, cache && cache.map.get(l.prep));
      if (cache) cache.map.set(l.prep, perLap[l.id].turns);
    }
    for (const t of turns) t.board = boardZero(t, perLap[ref.id].turns[t.name], L);
    cornerGates(turns, Object.assign({ fs }, ref.prep));
    for (const l of laps) perLap[l.id].times = lapTimes(turns, l.prep);
    const refSeg = perLap[ref.id].segments;
    const bests = segments.map((s, i) => {
      let b = null, clean = null;
      for (const l of laps) {
        const t = perLap[l.id].segments[i].time;
        perLap[l.id].segments[i].delta = t - refSeg[i].time;
        if (!b || t < b.time) b = { id: l.id, time: t };
        if (!l.incidents.some((x) => x.d >= s.start && x.d < s.end) && (!clean || t < clean.time)) clean = { id: l.id, time: t };
      }
      return { id: b.id, time: b.time, gain: refSeg[i].time - b.time, cleanId: clean && clean.id, cleanTime: clean && clean.time };
    });
    /* the segments add up to the time between crossings, so that is what they are compared with */
    const total = bests.reduce((a, b) => a + b.time, 0);
    return {
      refId: ref.id, detected, turns, segments, perLap, bests,
      theoretical: { time: total, fastestId: byTime[0].id, gain: byTime[0].prep.lap.computed - total, gainVsRef: ref.prep.lap.computed - total }
    };
  }

  /* ---------- racing line ---------- */
  /* metres of Q to the left of P at each grid point; shift puts Q's coordinates in P's frame */
  function lineOffset(P, Q, shift) {
    const { x, y } = P.grid, n = P.D.length, out = new Float64Array(n);
    /* left normal of P's tangent over +-3 m, one-sided at the ends; null where the car barely moved */
    const normal = (i) => {
      let a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3);
      if (Number.isNaN(x[a])) a = i;
      if (Number.isNaN(x[b])) b = i;
      const tx = x[b] - x[a], ty = y[b] - y[a], len = Math.hypot(tx, ty);
      return len > 0.5 ? [-ty / len, tx / len] : null;
    };
    let last = null;
    for (let i = 0; i < n && !last; i++) last = normal(i);
    if (!last) return out.map((_, i) => 0 * (Q.grid.x[i] - x[i]));
    for (let i = 0; i < n; i++) {
      last = normal(i) || last;
      out[i] = (Q.grid.x[i] + shift.x - x[i]) * last[0] + (Q.grid.y[i] + shift.y - y[i]) * last[1];
    }
    return out;
  }
  /* metres to add to one session's coordinates to express them in another's; null if that can't be known */
  function originShift(from, to) {
    if (from.id === to.id) return { x: 0, y: 0 };
    const a = from.origin, b = to.origin;
    if (!a || !b) return null;
    const R = 6371000, rad = Math.PI / 180;
    return { x: (a.lon - b.lon) * rad * R * Math.cos(b.lat * rad), y: (a.lat - b.lat) * rad * R };
  }
  /* ---------- track edges, measured from where the car met paint and kerbs ---------- */
  const PAINT = 9, WHEEL_M = 0.8;
  const isTarmac = (m) => m >= 1 && m <= 8;
  /* stations every metre along the reference line: position and left normal */
  function lineFrame(ref) {
    const x = ref.grid.x, y = ref.grid.y, n = ref.D.length - 1, nx = new Float64Array(n), ny = new Float64Array(n);
    let last = [0, 1];
    for (let i = 0; i < n; i++) {
      let a = (i - 3 + n) % n, b = (i + 3) % n;
      /* the ends of an incomplete lap */
      if (Number.isNaN(x[a])) a = i;
      if (Number.isNaN(x[b])) b = i;
      const tx = x[b] - x[a], ty = y[b] - y[a], len = Math.hypot(tx, ty);
      if (len > 0.5 && len < 20) last = [-ty / len, tx / len];
      nx[i] = last[0]; ny[i] = last[1];
    }
    return { x, y, nx, ny, n };
  }
  /* nearest station to a point, looked for near `hint` first: [station, metres left of the line] */
  function locate(f, px, py, hint) {
    const { x, y, n } = f;
    let best = -1, near = Infinity;
    const look = (from, to) => {
      for (let k = from; k <= to; k++) {
        const i = ((k % n) + n) % n, d = (px - x[i]) ** 2 + (py - y[i]) ** 2;
        if (d < near) { near = d; best = i; }
      }
    };
    const h = Math.round(hint);
    look(h - 8, h + 8);
    if (near > 100) look(h - 60, h + 60);
    if (best < 0 || near > 625) return null;
    const along = (px - x[best]) * f.ny[best] - (py - y[best]) * f.nx[best];
    return [(((best + along) % n) + n) % n, (px - x[best]) * f.nx[best] + (py - y[best]) * f.ny[best]];
  }
  /* each sample of a lap against the reference line; ok marks running that says where the track is */
  function placeLap(f, src) {
    const s = src.s, n = src.n1 - src.n0 + 1, at = new Float64Array(n), off = new Float64Array(n), ok = new Uint8Array(n);
    let hint = s.d[src.n0];
    for (let k = 0, a = src.n0, b = src.n0; k < n; k++) {
      const i = src.n0 + k;
      const p = locate(f, s.x[i] + src.shift.x, s.y[i] + src.shift.y, hint + (i > src.n0 ? s.d[i] - s.d[i - 1] : 0));
      if (!p) { hint = s.d[i]; continue; }
      at[k] = p[0]; off[k] = p[1]; hint = p[0];
      if (s.mat[i] < 0 || s.speed[i] < 10 / 3.6) continue;
      /* the course over +-0.1 s */
      while (s.t[a] < s.t[i] - 0.1001) a++;
      while (b < s.d.length - 1 && s.t[b + 1] <= s.t[i] + 0.1001) b++;
      if (a >= i || b <= i) continue;
      const tx = s.x[b] - s.x[a], ty = s.y[b] - s.y[a], len = Math.hypot(tx, ty), j = Math.floor(p[0]);
      /* reversing, or across the track */
      if (!(len > 0) || (tx * f.ny[j] - ty * f.nx[j]) / len < 0.77) continue;
      /* a car turning much faster or slower than its path is sliding: the wheels aren't where they seem */
      let turn = Math.atan2(s.y[b] - s.y[i], s.x[b] - s.x[i]) - Math.atan2(s.y[i] - s.y[a], s.x[i] - s.x[a]);
      turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
      if (Math.abs(s.yaw[i] - turn / ((s.t[b] - s.t[a]) / 2)) > 0.6) continue;
      ok[k] = 1;
    }
    return { src, at, off, ok };
  }
  /* where the cars usually are at each station: the median over laps of their offset on tarmac */
  function usualLine(f, laps) {
    const at = Array.from({ length: f.n }, () => []);
    for (const l of laps) {
      let last = -1;
      for (let k = 0; k < l.at.length; k++) {
        const i = Math.floor(l.at[k]);
        if (i !== last && l.ok[k] && isTarmac(l.src.s.mat[l.src.n0 + k])) { at[i].push(l.off[k]); last = i; }
      }
    }
    const out = new Float64Array(f.n).fill(NaN);
    for (let i = 0; i < f.n; i++) if (at[i].length) out[i] = median(at[i]);
    /* stations nobody crossed on tarmac take the nearest one that was */
    for (const dir of [1, -1]) {
      for (let q = 0, v = NaN; q < 2 * f.n; q++) {
        const i = (((dir * q) % f.n) + f.n) % f.n;
        if (!Number.isNaN(out[i])) v = out[i]; else if (dir < 0 || q < f.n) out[i] = v;
      }
    }
    return out;
  }
  /* one lap's measurements of an edge: {i station, v metres left, paint}; side 0 left, 1 right */
  function lapCandidates(l, usual, painted) {
    const s = l.src.s, n0 = l.src.n0, n = l.at.length, out = [[], []];
    const usualAt = (k) => usual[Math.floor(l.at[k])];
    /* a measurement on the wrong side of where the cars run is a kerb met from outside, or other paint */
    const add = (side, k, v, paint) => {
      const u = usualAt(k), beyond = side ? u - v : v - u;
      if (beyond > -0.3 && beyond < 16) out[side].push({ i: l.at[k], v, paint });
    };
    /* which side of the track a point on the centre line of the car is */
    const sideOf = (a, b, v) => {
      let seen = 0;
      if (s.kerb) {
        for (let i = n0 + a; i >= 0 && s.t[i] >= s.t[n0 + a] - 1; i--) seen |= s.kerb[i];
        for (let i = n0 + a; i < s.d.length && s.t[i] <= s.t[n0 + b] + 1; i++) seen |= s.kerb[i];
      }
      if (seen === 1 || seen === 2) return seen - 1;
      const gap = v - usualAt(a);
      return Math.abs(gap) >= 2 ? (gap > 0 ? 0 : 1) : null;
    };
    if (painted) {
      for (const [a, b] of runs((k) => l.ok[k] && (s.mat[n0 + k] & 63) === PAINT, 0, n)) {
        /* a line across the track, or a grid box, is crossed in a moment; an edge line is run along */
        const span = s.d[n0 + b - 1] - s.d[n0 + a] + (b - a > 1 ? (s.d[n0 + b - 1] - s.d[n0 + a]) / (b - a - 1) : 0);
        if (span < 1.5) continue;
        const side = sideOf(a, b - 1, l.off[(a + b) >> 1]);
        if (side !== null) for (let k = a; k < b; k++) add(side, k, l.off[k], true);
      }
    } else {
      /* no paint: where tarmac gives way to kerb, grass or worse, or the other way */
      for (let k = 1; k < n; k++) {
        if (!l.ok[k] || !l.ok[k - 1]) continue;
        const a = s.mat[n0 + k - 1], b = s.mat[n0 + k], out1 = (m) => m >= 11;
        if (!(isTarmac(a) && out1(b)) && !(isTarmac(b) && out1(a))) continue;
        const v = (l.off[k] + l.off[k - 1]) / 2, side = sideOf(k - 1, k, v);
        /* once for the sample each side of the change, so that one crossing is enough */
        if (side !== null) { add(side, k - 1, v, true); add(side, k, v, true); }
      }
    }
    if (s.kerb) {
      for (let k = 0; k < n; k++) {
        const w = s.kerb[n0 + k];
        if (l.ok[k] && (w === 1 || w === 2) && isTarmac(s.mat[n0 + k])) add(w - 1, k, l.off[k] + (w === 1 ? WHEEL_M : -WHEEL_M), false);
      }
    }
    return out;
  }
  /* how far beyond the painted line a kerb contact puts the edge depends on the car and on how far over the wheel goes:
   * where both were measured, take the typical difference out of the kerb contacts */
  function calibrate(cands) {
    const diff = [];
    for (const side of [0, 1]) {
      const painted = new Map(), kerbs = new Map();
      for (const c of cands) for (const m of c[side]) {
        const at = m.paint ? painted : kerbs, i = Math.floor(m.i);
        if (!at.has(i)) at.set(i, []);
        at.get(i).push(m.v);
      }
      for (const [i, v] of painted) if (kerbs.has(i)) diff.push((side ? -1 : 1) * (median(kerbs.get(i)) - median(v)));
    }
    if (diff.length < 15) return 0;
    const by = Math.max(-0.2, Math.min(0.6, median(diff)));
    for (const c of cands) c.forEach((list, side) => { for (const m of list) if (!m.paint) m.v -= side ? -by : by; });
    return by;
  }
  const quantile = (v, q) => { const i = q * (v.length - 1), a = Math.floor(i); return v[a] + (v[Math.min(v.length - 1, a + 1)] - v[a]) * (i - a); };
  /* one side of the track from every lap's measurements: a value per station and the laps behind it */
  function edgeSide(f, cands, side) {
    const n = f.n, at = Array.from({ length: n }, () => []), out = new Float64Array(n).fill(NaN), support = new Uint16Array(n);
    cands.forEach((c, lap) => { for (const m of c[side]) at[Math.floor(m.i)].push({ v: m.v, paint: m.paint, lap }); });
    const inward = side ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const near = [];
      for (let j = i - 2; j <= i + 2; j++) near.push(...at[(j + n) % n]);
      if (near.length < 2) continue;
      near.sort((a, b) => inward * (a.v - b.v));
      /* groups that agree, innermost first: painted ones beat kerb contact, then more laps */
      let best = null;
      for (let a = 0, b = 1; b <= near.length; b++) {
        if (b < near.length && inward * (near[b].v - near[b - 1].v) <= 0.6) continue;
        const group = near.slice(a, b), paint = group.filter((m) => m.paint), laps = new Set(group.map((m) => m.lap)).size;
        a = b;
        const score = (paint.length > 1 ? 1000 : 0) + laps;
        if (group.length > 1 && (!best || score > best.score)) best = { score, laps, group, paint };
      }
      if (!best) continue;
      const of = best.paint.length > 1 ? best.paint : best.group;
      const v = quantile(of.map((m) => inward * m.v).sort((a, b) => a - b), 0.5);
      out[i] = inward * v; support[i] = best.laps;
    }
    return { out, support };
  }
  /* runs of measured stations round the lap; `joins` says whether the next measured one carries on from the last */
  function pieces(v, joins) {
    const n = v.length, have = [];
    for (let i = 0; i < n; i++) if (!Number.isNaN(v[i])) have.push(i);
    const out = [];
    let cur = null;
    have.forEach((i, q) => {
      const p = have[q - 1];
      if (cur && joins(v[p], v[i], i - p)) cur.push(i); else out.push((cur = [i]));
    });
    if (out.length > 1) {
      const first = out[0][0], end = cur[cur.length - 1];
      if (joins(v[end], v[first], first + n - end)) out[0] = out.pop().concat(out[0]);
    }
    return out;
  }
  function finishEdge(v, support) {
    const n = v.length, joins = (a, b, gap) => gap <= 20 && Math.abs(b - a) <= 0.2 * gap + 0.5;
    const out = new Float64Array(n).fill(NaN), all = pieces(v, joins);
    /* a short stretch that steps away from the longer one next to it, on no more laps, is a wheel far over a kerb */
    const size = (p) => ((p[p.length - 1] - p[0] + n) % n) + 1, backing = (p) => p.reduce((a, i) => a + support[i], 0) / p.length;
    const odd = (p, q) => q && q !== p && size(q) > size(p) && backing(q) >= backing(p)
      && [[p[0], q[q.length - 1]], [q[0], p[p.length - 1]]].some(([a, b]) => (a - b + n) % n <= 4 && Math.abs(v[a] - v[b]) > 0.7);
    for (const [k, piece] of all.entries()) {
      if (size(piece) < 15 && (odd(piece, all[(k + 1) % all.length]) || odd(piece, all[(k + all.length - 1) % all.length]))) continue;
      const first = piece[0], len = ((piece[piece.length - 1] - first + n) % n) + 1;
      /* a few metres on their own could be anything */
      if (len < 4 || piece.length < 3) continue;
      let full = new Float64Array(len);
      for (let q = 0; q < piece.length; q++) {
        const a = (piece[q] - first + n) % n, b = q + 1 < piece.length ? (piece[q + 1] - first + n) % n : a;
        for (let k = a; k <= b; k++) full[k] = v[piece[q]] + (b > a ? (v[(first + b) % n] - v[piece[q]]) * (k - a) / (b - a) : 0);
      }
      const whole = len === n;
      /* a running median first, so one measurement can't put a kink in the edge */
      full = full.map((_, k) => {
        const h = whole ? 4 : Math.min(4, k, len - 1 - k), near = [];
        for (let j = k - h; j <= k + h; j++) near.push(full[(j + len) % len]);
        return median(near);
      });
      for (let k = 0; k < len; k++) {
        const h = whole ? 3 : Math.min(3, k, len - 1 - k);
        let sum = 0;
        for (let j = k - h; j <= k + h; j++) sum += full[(j + len) % len];
        out[(first + k) % n] = sum / (2 * h + 1);
      }
    }
    return out;
  }
  /* sources: [{s, n0, n1, shift}], every lap there is; shift puts its coordinates in the reference lap's frame.
   * Returns offsets left of the reference line on its 1 m grid, NaN where not measured; null without surface data */
  function trackEdges(ref, sources) {
    const usable = sources.filter((q) => q.s.mat);
    if (!usable.length) return null;
    const f = lineFrame(ref), laps = usable.map((q) => placeLap(f, q)), usual = usualLine(f, laps);
    const painted = usable.some((q) => q.s.mat.some((m) => m >= 0 && (m & 63) === PAINT));
    const cands = laps.map((l) => lapCandidates(l, usual, painted));
    const kerbShift = calibrate(cands);
    const sides = [0, 1].map((side) => edgeSide(f, cands, side));
    const [l, r] = sides;
    for (let i = 0; i < f.n; i++) {
      const width = l.out[i] - r.out[i];
      if (width < 5 || width > 25) (l.support[i] < r.support[i] ? l : r).out[i] = NaN;
    }
    const [left, right] = sides.map((e) => {
      const v = finishEdge(e.out, e.support), full = new Float64Array(ref.D.length);
      full.set(v); full[f.n] = v[0];
      return full;
    });
    const share = (v) => v.reduce((a, q) => a + (Number.isNaN(q) ? 0 : 1), 0) / v.length;
    return { left, right, coverage: { left: share(left), right: share(right) }, painted, kerbShift };
  }
  /* the measurements themselves, per source, for checking one lap against the edges from the others */
  function edgeCandidates(ref, sources) {
    const usable = sources.filter((q) => q.s.mat), f = lineFrame(ref), laps = usable.map((q) => placeLap(f, q)), usual = usualLine(f, laps);
    const painted = usable.some((q) => q.s.mat.some((m) => m >= 0 && (m & 63) === PAINT));
    const cands = laps.map((l) => lapCandidates(l, usual, painted));
    calibrate(cands);
    return cands;
  }
  /* a point against the reference line: {i, offset}, or null if nowhere near; hint is a distance */
  function onLine(ref, x, y, hint) {
    const p = locate(lineFrame(ref), x, y, hint);
    return p && { i: p[0], offset: p[1] };
  }

  /* distances in [from, to] where a brake application of 0.1 s or more began */
  function brakeOnsets(P, fs, from, to) {
    return P.brakeRuns().filter(([a, b]) => b - a >= samples(0.1, fs)).map(([a]) => P.raw.d[a]).filter((d) => d >= from && d <= to);
  }
  /* how fast Q is losing time to P, in s per 100 m over about +-half metres; negative where Q gains */
  function gainRate(P, Q, half) {
    const w = half || 15, D = P.D, n = D.length, out = new Float64Array(n);
    const has = (i) => Number.isFinite(Q.grid.t[i] - P.grid.t[i]);
    for (let i = 0; i < n; i++) {
      if (!has(i)) { out[i] = NaN; continue; }
      let a = Math.max(0, i - w), b = Math.min(n - 1, i + w);
      /* the window stops where either lap's data does */
      while (!has(a)) a++;
      while (!has(b)) b--;
      out[i] = b > a ? 100 * ((Q.grid.t[b] - P.grid.t[b]) - (Q.grid.t[a] - P.grid.t[a])) / (D[b] - D[a]) : 0;
    }
    return out;
  }

  /* ---------- an incomplete lap against a finished analysis ---------- */
  /* segment times and corner metrics only where it covers all the ground they are measured over, else null */
  function partialMetrics(result, P, fs) {
    const { L } = P, { from, to } = P.lap, d = P.raw.d;
    /* ground beyond the line counts where the recording runs on across it */
    const covers = (a, b) => (a < 0 ? from === 0 && d[0] <= a : from <= a) && (b > L ? to === L && d[d.length - 1] >= b : to >= b);
    const turns = {}, times = {};
    for (const t of result.turns) {
      times[t.name] = t.gate && covers(t.gate[0], t.gate[1]) ? cornerTime(P, t.gate) : null;
      const a = Math.min(t.win[0], t.bw ? t.bw[0] : t.win[0]), b = Math.max(t.exit, t.win[1]);
      turns[t.name] = covers(a, b) ? turnMetrics(P, t, fs) : null;
    }
    return { segments: result.segments.map((s) => (covers(s.start, s.end) ? { time: P.time(s.end) - P.time(s.start) } : null)), turns, times };
  }

  /* ---------- a section picked by hand: any stretch [a, b] of one lap, not across the line ---------- */
  /* whether the lap has data for all of it: an incomplete one is known at the whole metres it covers, which the ends are read between */
  const coversSection = (lap, a, b, L) => !lap.partial || (lap.from <= Math.floor(a) && lap.to >= Math.min(Math.ceil(b), L));
  /* what turnMetrics says of a corner, for a stretch. Null unless the lap covers all of it. Braking is the application with
   * the most pressure over time among those that start in it; its release is null if that comes after the end */
  function sectionMetrics(P, a, b, fs) {
    if (!coversSection(P.lap, a, b, P.L)) return null;
    const { raw, val, n0, n1 } = P, d = raw.d, br = raw.brk, th = raw.thr;
    let min = val('speed', a), minAt = a, max = min;
    for (let m = Math.floor(a) + 1; ; m++) {
      const x = Math.min(m, b), v = val('speed', x);
      if (v < min) { min = v; minAt = x; }
      max = Math.max(max, v);
      if (x === b) break;
    }
    /* the samples of the lap in the section, as [i0, i1) */
    let i0 = n0;
    while (i0 <= n1 && d[i0] < a) i0++;
    let i1 = i0;
    while (i1 <= n1 && d[i1] < b) i1++;
    let braking = 0, coasting = 0;
    for (let i = i0; i < i1; i++) { if (br[i] > 5) braking++; else if (th[i] < 5 && br[i] < 5) coasting++; }
    const out = {
      time: P.time(b) - P.time(a), entry_speed_kmh: finite(val('speed', a)), min_speed_kmh: finite(min), min_speed_m: Math.round(minAt),
      max_speed_kmh: finite(max), exit_speed_kmh: finite(val('speed', b)), brake_onset_m: null, brake_release_m: null, peak_brake_pct: null,
      braking_s: braking / fs, coasting_s: coasting / fs, throttle_pickup_m: null, full_throttle_m: null
    };
    const q = P.brakeRuns().filter(([i, j]) => i >= i0 && i < i1 && j - i >= samples(0.1, fs));
    const main = q.length ? mainBraking(q, d, br) : null;
    let start, release = null;
    if (main) {
      release = Math.min(main.release, d.length - 1);
      out.brake_onset_m = rd(d[main.onset]); out.peak_brake_pct = rd(main.peak);
      if (d[release] <= b) out.brake_release_m = rd(d[release]);
      start = release;
    } else {
      start = Math.min(i0, n1);
      for (let i = i0; i < i1; i++) if (raw.speed[i] < raw.speed[start]) start = i;
    }
    const back = throttleBack(th, main ? main.onset : Math.min(i0, n1), start, i1, d.length, fs);
    if (back.pickup !== null) out.throttle_pickup_m = rd(d[back.pickup]);
    if (back.full !== null) out.full_throttle_m = rd(d[back.full]);
    return out;
  }
  /* the average share of the limit in use where braking or turning, and the peak lateral g. g: gripLap's answer, if at hand */
  function sectionGrip(P, a, b, limits, g) {
    const lap = g === undefined ? gripLap(P, limits) : g;
    let peak = null, sum = 0, n = 0;
    for (let m = Math.ceil(a); lap && m <= b && m < P.D.length; m++) {
      if (!Number.isNaN(lap.lat[m])) peak = Math.max(peak || 0, Math.abs(lap.lat[m]));
      if (lap.shown && !Number.isNaN(lap.shown[m])) { sum += lap.shown[m]; n++; }
    }
    return { grip: n ? sum / n : null, peak_lat_g: peak };
  }
  /* what slipCorners gives for one corner, for the events that start in [a, b). Null if there are none */
  function sectionSlips(events, a, b) {
    let out = null;
    for (const e of events) if (e.from >= a && e.from < b) addSlip(out || (out = {}), e);
    return out;
  }

  /* ---------- who may be among the quickest through a stretch ---------- */
  /* metres either side of the stretch that an incident spoils, as for the grip limit */
  const CLEAN_MARGIN = 50;
  /* where a lap's samples show it off its way: on the pit road or out of the world (surface -1), a jump in time or distance,
   * or ground driven again after being put back, which holds the distance still. [from, to] in metres each */
  function breaks(s, i0, i1) {
    const out = [];
    for (let i = i0, held = null; i <= i1; i++) {
      if (s.mat[i] < 0) out.push([s.d[i], s.d[i]]);
      if (i === i0) continue;
      const dt = s.t[i] - s.t[i - 1], reach = Math.max(s.speed[i], s.speed[i - 1]) * Math.max(dt, 0) * 2 + 8;
      if (dt < 0 || dt >= 0.5 || s.d[i] - s.d[i - 1] > reach) out.push([s.d[i - 1], s.d[i]]);
      if (s.d[i] !== s.d[i - 1] || s.speed[i] * 3.6 <= 5) held = null;
      else if (held === null) held = i - 1;
      else if (s.t[i] - s.t[held] >= 0.1) out.push([s.d[i], s.d[i]]);
    }
    return out;
  }
  /* whether a stored lap was clean from a to b, in metres, either of which may be beyond the line. before and after: the laps
   * next to it, if any, whose incidents count where the stretch runs on into them. What the lap can't say counts against it */
  function cleanThrough(lap, a, b, L, before, after) {
    const s = lap.s, f = lap.flags;
    /* sessions stored by an older version don't say whether iRacing accepted the lap */
    if (!s || !s.d || !s.t || !s.speed || !f || f.invalid !== false || !lap.incidents) return false;
    const lo = a - CLEAN_MARGIN, hi = b + CLEAN_MARGIN;
    if (lap.incidents.some((x) => (((x.d - lo) % L) + L) % L <= hi - lo)) return false;
    if (before && before.incidents.some((x) => x.d - L >= lo && x.d - L <= hi)) return false;
    if (after && after.incidents.some((x) => x.d + L >= lo && x.d + L <= hi)) return false;
    for (let i = 0; i < s.d.length; i++) {
      if (s.d[i] >= a && s.d[i] <= b && (s.speed[i] * 3.6 < 20 || (s.mat && s.mat[i] < 0))) return false;
    }
    /* the flags are for the whole lap: only samples that show where it happened can clear the stretch */
    if (f.pit || f.reset) {
      if (!s.mat) return false;
      const off = breaks(s, lap.n0, lap.n1);
      if (!off.length || off.some(([from, to]) => from <= b && to >= a)) return false;
    }
    return true;
  }
  /* of laps [{lap, session, ticked}], each session's in the order driven, those in the condition `wet` that may be listed:
   * every ticked one, and the others that were clean from a to b */
  function cleanLaps(laps, a, b, L, wet) {
    const next = (x, y) => (x && y && x.session === y.session && y.lap.num === x.lap.num + 1);
    return laps.filter((x, i) => isWetLap(x.lap) === wet
      && (x.ticked || cleanThrough(x.lap, a, b, L, next(laps[i - 1], x) ? laps[i - 1].lap : null, next(x, laps[i + 1]) ? laps[i + 1].lap : null)));
  }

  /* ---------- consistency over several laps ---------- */
  function median(v) {
    if (!v.length) return null;
    const s = v.slice().sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function sampleSd(v) {
    if (v.length < 3) return null;
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1));
  }
  const spread = (v) => ({ n: v.length, median: median(v), sd: sampleSd(v) });
  function consistency(result, ids, L) {
    const segments = result.segments.map((s, i) => {
      const v = ids.map((id) => result.perLap[id].segments[i].time);
      const best = v.length ? Math.min(...v) : null, st = spread(v);
      return Object.assign(st, { best, loss: v.length ? st.median - best : null });
    });
    const corners = result.turns.map((t) => {
      const of = (get) => ids.map((id) => get(result.perLap[id].turns[t.name])).filter((v) => v !== null);
      /* a distance that may be either side of the line: measure it from the apex, then put it back */
      const along = (key) => {
        const st = spread(of((m) => (m[key] === null ? null : (((m[key] - t.apex) % L) + L * 1.5) % L - L / 2)));
        if (st.n) st.median = (((t.apex + st.median) % L) + L) % L;
        return st;
      };
      return {
        corner_s: spread(ids.map((id) => (result.perLap[id].times || {})[t.name]).filter(Number.isFinite)), entry_speed_kmh: spread(of((m) => m.entry_speed_kmh).filter(Number.isFinite)),
        board: spread(of((m) => brakeBoard(t, m, L))), turn_in_m: along('turn_in_m'), min_speed_kmh: spread(of((m) => m.min_speed_kmh)),
        throttle_pickup_m: along('throttle_pickup_m'), exit_speed_kmh: spread(of((m) => m.exit_speed_kmh))
      };
    });
    return { segments, corners };
  }

  /* ---------- stints and fuel ---------- */
  const offTrack = (l) => l.flags.pit || l.flags.stop || l.flags.reset;
  const fuelValid = (l) => !offTrack(l) && l.cond.fuelUsed !== null && l.cond.fuelUsed > 0.001;
  /* Theil-Sen: the median of the slopes between every pair of points */
  function slope(points) {
    const v = [];
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) v.push((points[j][1] - points[i][1]) / (points[j][0] - points[i][0]));
    return median(v);
  }
  /* the laps of one session, in order */
  function stints(laps) {
    const clean = (l) => !offTrack(l) && !l.flags.invalid && !l.incidents.length;
    const limit = Math.min(...laps.filter(clean).map((l) => l.official)) * PACE_SLOW;
    const groups = [];
    let cur = null, prev = null;
    for (const l of laps) {
      if (l.flags.pit || l.flags.reset) { cur = null; continue; }
      const c = l.cond, p = prev && prev.cond;
      const refuelled = !!cur && c.fuelStart !== null && p.fuelStart !== null && c.fuelStart > p.fuelStart - p.fuelUsed + 0.3;
      if (!cur || l.num !== prev.num + 1 || refuelled) groups.push((cur = []));
      cur.push(l); prev = l;
    }
    return groups.map((g) => {
      const use = fuelUse(g), pace = g.filter((l) => clean(l) && l.official <= limit);
      return {
        laps: g, fuelStart: g[0].cond.fuelStart, perLap: use && use.mean, pace,
        typical: median(pace.map((l) => l.official)),
        trend: pace.length < 5 ? null : slope(pace.map((l) => [g.indexOf(l), l.official]))
      };
    });
  }
  function fuelUse(laps) {
    const v = laps.filter(fuelValid).map((l) => l.cond.fuelUsed);
    return v.length ? { n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length, min: Math.min(...v), max: Math.max(...v) } : null;
  }
  /* race length in laps, or in minutes with a lap time: the lap in progress at the end has to be finished */
  function fuelPlan({ laps, minutes, lapTime, perLap, margin }) {
    const pos = (v) => Number.isFinite(v) && v > 0, spare = margin === undefined ? 0 : margin;
    if (!pos(perLap) || !(Number.isFinite(spare) && spare >= 0)) return null;
    let n;
    if (minutes !== undefined && minutes !== null) {
      if (!pos(minutes) || !pos(lapTime)) return null;
      n = Math.ceil(minutes * 60 / lapTime - 1e-9);
    } else {
      if (!pos(laps)) return null;
      n = Math.ceil(laps);
    }
    return { laps: n, litres: (n + spare) * perLap };
  }

  /* ---------- g-forces and grip use ---------- */
  const G_HALF = 0.075; /* smoothing: a centred average over 0.15 s, so nothing shifts in time */
  function smooth(v, t, half) {
    const out = new Float64Array(v.length);
    for (let i = 0, a = 0, b = 0, sum = 0; i < v.length; i++) {
      while (b < v.length && t[b] <= t[i] + half) sum += v[b++];
      while (t[a] < t[i] - half) sum -= v[a++];
      out[i] = sum / (b - a);
    }
    return out;
  }
  /* lateral (left +) and longitudinal (speeding up +) g per sample as the car measured it, or null: there is no stand-in */
  const gCache = new WeakMap();
  function gForces(lap) {
    const s = lap.s;
    if (!s.gLat || !s.gLon) return null;
    let out = gCache.get(s);
    if (!out) gCache.set(s, (out = { lat: smooth(s.gLat, s.t, G_HALF), lon: smooth(s.gLon, s.t, G_HALF) }));
    return out;
  }

  /* ---------- understeer ---------- */
  /* More steering than the car usually needs at that speed for its best cornering, without more cornering. "Usual" is learned
   * from how this car was driven on this track, so these are judgement values too */
  const UNDER = {
    speed: 40, /* km/h, the slowest that is looked at */
    surface: 9, /* the highest material that is tarmac or paint; kerbs are left out */
    tailIn: -2, tailOut: 8, /* degrees of body angle at the rear axle, tail out positive: beyond these it is sliding */
    lat: 0.3, /* g, the least cornering that says anything */
    from: 50, band: 20, /* km/h: the speed bands learned */
    bin: 8, /* degrees of steering to a bin */
    hold: 0.5, bins: 3, /* s a bin needs, and bins a band needs */
    peak: 0.97, /* usual peak steering: the first bin reaching this share of the band's highest typical g */
    steer: 1.25, /* understeer: more than this times the peak steering ... */
    least: 0.6, most: 1.0, /* ... while the lateral g is between these shares of the plateau */
    min: 0.2, join: 0.1 /* s: the least time in an event, and the longest gap inside one */
  };
  /* per sample: steering in degrees and lateral g, both + into the turn, and whether it says anything. Null without the channels */
  const underCache = new WeakMap();
  function underSamples(lap) {
    const s = lap.s;
    if (!s.steer || !s.wheels || !s.vx || !s.vy || !gForces(lap)) return null;
    let out = underCache.get(s);
    if (out) return out;
    const m = s.d.length, g = gForces(lap).lat, turned = smooth(s.steer, s.t, G_HALF), yaw = smooth(s.yaw, s.t, G_HALF);
    const steer = new Float64Array(m), lat = new Float64Array(m), ok = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      const sg = Math.sign(yaw[i]) || 1;
      steer[i] = turned[i] * sg * 180 / Math.PI;
      lat[i] = g[i] * sg;
      if (offRoad(s, i) || (s.mat && s.mat[i] > UNDER.surface) || (s.kerb && s.kerb[i]) || s.speed[i] * 3.6 < UNDER.speed) continue;
      const tail = -rearAngle(s, i, yaw[i]) * sg;
      if (!(tail > UNDER.tailIn && tail < UNDER.tailOut && steer[i] > 0 && lat[i] > UNDER.lat)) continue;
      /* a locked front wheel pushes the car wide too, and is marked as what it is */
      if (s.brk[i] * 100 > SLIP.brake && [0, 1].some((w) => { const v = wheelSlip(s, w, i); return v !== null && v < SLIP.lock; })) continue;
      ok[i] = 1;
    }
    underCache.set(s, (out = { steer, lat, ok }));
    return out;
  }
  /* what is usual, from the complete laps of one track and car: by speed [{v (km/h, band centre), steer (degrees at the
   * peak), lat (the g there)}], or null if no band was driven with enough different amounts of steering */
  function understeerCurve(laps, fs) {
    const bands = [];
    for (const lap of laps) {
      const u = underSamples(lap);
      for (let i = lap.n0; u && i <= lap.n1; i++) {
        const k = Math.floor((lap.s.speed[i] * 3.6 - UNDER.from) / UNDER.band);
        if (!u.ok[i] || k < 0) continue;
        const bins = bands[k] || (bands[k] = []), b = Math.floor(u.steer[i] / UNDER.bin);
        (bins[b] || (bins[b] = [])).push(u.lat[i]);
      }
    }
    const out = [];
    bands.forEach((bins, k) => {
      const have = [];
      bins.forEach((v, b) => {
        if (v.length >= samples(UNDER.hold, fs)) have.push({ steer: (b + 0.5) * UNDER.bin, lat: Float64Array.from(v).sort()[(v.length - 1) >> 1] });
      });
      if (have.length < UNDER.bins) return;
      const top = Math.max(...have.map((x) => x.lat)), peak = have.find((x) => x.lat >= UNDER.peak * top);
      out.push({ v: UNDER.from + (k + 0.5) * UNDER.band, steer: peak.steer, lat: peak.lat });
    });
    return out.length ? out : null;
  }
  const understeerKnown = (lap, curve) => !!curve && !!underSamples(lap);
  /* between band centres in a straight line; null outside the bands learned */
  function usualAt(curve, v) {
    const half = UNDER.band / 2;
    if (v < curve[0].v - half || v > curve[curve.length - 1].v + half) return null;
    let i = 0;
    while (i < curve.length && curve[i].v < v) i++;
    if (i === 0 || i === curve.length) return curve[Math.min(i, curve.length - 1)];
    const a = curve[i - 1], b = curve[i], f = (v - a.v) / (b.v - a.v);
    return { steer: a.steer + (b.steer - a.steer) * f, lat: a.lat + (b.lat - a.lat) * f };
  }
  /* worst: the steering as a multiple of the usual peak */
  function understeerEvents(lap, curve) {
    const s = lap.s, u = underSamples(lap), m = s.d.length, dt = sampleTime(s), bad = new Float64Array(m), out = [];
    for (let i = 0; i < m; i++) {
      const at = u.ok[i] ? usualAt(curve, s.speed[i] * 3.6) : null;
      if (at && u.steer[i] > UNDER.steer * at.steer && u.lat[i] > UNDER.least * at.lat && u.lat[i] < UNDER.most * at.lat) bad[i] = u.steer[i] / at.steer;
    }
    for (const [a, b] of spans(s, bad, dt, UNDER.join)) {
      let at = a, held = 0;
      for (let i = a; i < b; i++) { if (bad[i] > bad[at]) at = i; if (bad[i]) held += dt; }
      /* the time it was so, not counting the gaps */
      if (held < UNDER.min - 1e-6 || a < lap.n0 || a > lap.n1) continue;
      out.push({ kind: 'understeer', from: s.d[a], to: s.d[b - 1], at: s.d[at], seconds: s.t[b - 1] - s.t[a] + dt, each: [0, 0, 0, 0], wheels: [], worst: bad[at] });
    }
    return out;
  }
  /* the corner with the most time understeering, if it happened there on at least 3 laps: {turn, laps, seconds} */
  function understeerLead(overview) {
    let best = -1;
    overview.forEach((o, i) => { if (o && o.understeer && (best < 0 || o.understeer.seconds > overview[best].understeer.seconds)) best = i; });
    const u = best < 0 ? null : overview[best].understeer;
    return u && u.laps >= 3 ? { turn: best, laps: u.laps, seconds: u.seconds } : null;
  }

  /* The grip limit is what this driver has shown in this car on this track, not what the tyre can do: by speed, a high
   * quantile of the lateral g and, on the brakes, of the slowing g (aero drag included) */
  const GRIP = { quantile: 0.98, from: 40, band: 28.8, seconds: 2, slide: 0.5, brake: 5, turning: 0.3 };
  /* samples that say something about grip on the road: on tarmac or paint, not on a kerb, sliding, in the pits or by an incident.
   * A slide shows as the car rotating much faster or slower than its path turns (needs GPS) */
  function gripSamples(lap, gps) {
    const s = lap.s, m = s.d.length, t = s.t, ok = new Uint8Array(m), slid = new Uint8Array(m);
    for (let i = 0, a = 0, b = 0; gps !== false && i < m; i++) {
      while (t[a] < t[i] - 0.1001) a++;
      while (b < m - 1 && t[b + 1] <= t[i] + 0.1001) b++;
      if (!(a < i && b > i && t[b] > t[a])) continue;
      let turn = Math.atan2(s.y[b] - s.y[i], s.x[b] - s.x[i]) - Math.atan2(s.y[i] - s.y[a], s.x[i] - s.x[a]);
      turn -= 2 * Math.PI * Math.round(turn / (2 * Math.PI));
      if (Math.abs(s.yaw[i] - turn / ((t[b] - t[a]) / 2)) > GRIP.slide) slid[i] = 1;
    }
    /* and half a second either side of it */
    const near = new Uint8Array(m);
    for (let i = 0, last = -Infinity; i < m; i++) { if (slid[i]) last = t[i]; if (t[i] - last <= 0.5) near[i] = 1; }
    for (let i = m - 1, next = Infinity; i >= 0; i--) { if (slid[i]) next = t[i]; if (next - t[i] <= 0.5) near[i] = 1; }
    for (let i = lap.n0; i <= lap.n1; i++) {
      const mat = s.mat ? s.mat[i] : 1;
      if (s.speed[i] * 3.6 < GRIP.from || near[i] || mat < 1 || mat > 9 || (s.kerb && s.kerb[i])) continue;
      if ((lap.incidents || []).some((x) => Math.abs(x.d - s.d[i]) < 50)) continue;
      ok[i] = 1;
    }
    return ok;
  }
  /* laps: [{lap, gps}], the complete laps of one track and car; those without G readings are left out. Null if the rest
   * can't give both limits */
  function gripLimits(laps, fs) {
    const lat = [], brk = [];
    for (const { lap, gps } of laps) {
      const g = gForces(lap);
      if (!g) continue;
      const ok = gripSamples(lap, gps), s = lap.s;
      for (let i = 0; i < ok.length; i++) {
        if (!ok[i]) continue;
        const k = Math.floor((s.speed[i] * 3.6 - GRIP.from) / GRIP.band);
        (lat[k] || (lat[k] = [])).push(Math.abs(g.lat[i]));
        if (s.brk[i] * 100 > GRIP.brake && g.lon[i] < 0) (brk[k] || (brk[k] = [])).push(-g.lon[i]);
      }
    }
    /* never falling as speed rises: a band with few quick corners or hard stops shows only what was asked for */
    const curve = (bands) => {
      const out = [];
      let top = 0;
      bands.forEach((v, k) => {
        if (v.length < GRIP.seconds * fs) return;
        top = Math.max(top, Float64Array.from(v).sort()[Math.floor(GRIP.quantile * (v.length - 1))]);
        out.push([GRIP.from + (k + 0.5) * GRIP.band, top]);
      });
      return out;
    };
    const a = curve(lat), b = curve(brk);
    return a.length && b.length ? { lat: a, brake: b } : null;
  }
  /* the limit at a speed in km/h: straight lines between the bands, level beyond the ends */
  function limitAt(curve, v) {
    let i = 0;
    while (i < curve.length && curve[i][0] < v) i++;
    if (i === 0) return curve[0][1];
    if (i === curve.length) return curve[i - 1][1];
    const [v0, g0] = curve[i - 1], [v1, g1] = curve[i];
    return g0 + (g1 - g0) * (v - v0) / (v1 - v0);
  }
  /* share of the limit in use, cornering and braking combined; off the brakes only cornering counts, the engine setting the
   * rest. brake in %, speed in km/h */
  function gripUse(lat, lon, brake, speed, limits) {
    const side = Math.abs(lat) / limitAt(limits.lat, speed), stop = brake > GRIP.brake ? Math.max(0, -lon) / limitAt(limits.brake, speed) : 0;
    return { use: 100 * Math.hypot(side, stop), turning: side >= GRIP.turning, braking: brake > GRIP.brake };
  }
  /* one lap on its grid: lat, lon, use (everywhere), shown (no value where neither braking nor cornering much, as a low figure
   * there is no fault) and kind (1 braking, 2 turning, 3 both). Null without G readings */
  function gripLap(P, limits) {
    const g = gForces(P.lap);
    if (!g) return null;
    const lat = P.resample(g.lat), lon = P.resample(g.lon), n = P.D.length;
    const use = limits ? new Float64Array(n) : null, shown = limits ? new Float64Array(n) : null, kind = new Uint8Array(n);
    for (let i = 0; limits && i < n; i++) {
      const u = gripUse(lat[i], lon[i], P.grid.brk[i], P.grid.speed[i], limits);
      use[i] = u.use;
      kind[i] = (u.braking ? 1 : 0) + (u.turning ? 2 : 0);
      shown[i] = kind[i] && !Number.isNaN(u.use) ? u.use : NaN;
    }
    return { lat, lon, use, shown, kind };
  }
  /* between two grid metres: peak g each way and the average share of the limit while braking, doing both and turning */
  function gripSummary(g, i0, i1) {
    let left = 0, right = 0, braking = 0;
    const sum = [0, 0, 0, 0], count = [0, 0, 0, 0];
    for (let i = i0; i <= i1; i++) {
      if (Number.isNaN(g.lat[i])) continue;
      left = Math.max(left, g.lat[i]); right = Math.max(right, -g.lat[i]); braking = Math.max(braking, -g.lon[i]);
      if (g.use && !Number.isNaN(g.use[i])) { sum[g.kind[i]] += g.use[i]; count[g.kind[i]]++; }
    }
    const mean = (k) => (count[k] ? sum[k] / count[k] : null);
    return { left, right, braking, whileBraking: mean(1), whileBoth: mean(3), whileTurning: mean(2) };
  }
  /* the samples of a lap between two distances, in metres round the lap near `at` */
  function between(P, from, to, at, fn) {
    const L = P.L, d = P.raw.d, near = (m) => m + L * Math.round((at - m) / L);
    const a = near(from), b = near(to), [v0, v1] = P.view(a < 0 || b > L);
    for (let i = v0; b > a && i < v1; i++) if (d[i] >= a && d[i] <= b) fn(i);
  }
  function gripBetween(P, use, from, to, at) {
    let sum = 0, n = 0;
    between(P, from, to, at, (i) => { sum += use[i]; n++; });
    return n ? sum / n : null;
  }
  /* one corner: average grip used from the brake onset (else turn-in, else where the bend begins) to throttle pickup (else the
   * slowest point), and the peak lateral g between the gates. m: that lap's turnMetrics. use is per sample, for gripShortfall */
  function cornerGrip(P, turn, m, limits) {
    const g = gForces(P.lap), s = P.lap.s;
    if (!g) return { grip: null, peak_lat_g: null, use: null };
    const from = m.brake_onset_m !== null ? m.brake_onset_m : m.turn_in_m !== null ? m.turn_in_m : turn.entry;
    const to = m.throttle_pickup_m !== null ? m.throttle_pickup_m : m.min_speed_m;
    const use = limits ? Float64Array.from(g.lat, (v, i) => gripUse(v, g.lon[i], s.brk[i] * 100, s.speed[i] * 3.6, limits).use) : null;
    let peak = null;
    const [a, b] = turn.gate || turn.win;
    between(P, a, b, turn.apex, (i) => { peak = Math.max(peak || 0, Math.abs(g.lat[i])); });
    return { grip: use && gripBetween(P, use, from, to, turn.apex), peak_lat_g: peak, use };
  }
  /* where a lap leaves the most grip unused against the quickest one through a corner, over the same stretches of road (the
   * quickest lap's braking before turn-in, braking into the turn, and from release to throttle). Null unless the gap is 15
   * points of the limit or more over 10 m or more, on a lap at least 0.05 s slower through the corner. best, lap: {P, m, use, time} */
  function gripShortfall(turn, best, lap) {
    const m = best.m, at = turn.apex;
    if (!(lap.time - best.time >= 0.05) || !best.use || !lap.use) return null;
    const L = best.P.L, near = (v) => (v === null ? null : v + L * Math.round((at - v) / L));
    const on = near(m.brake_onset_m), turnIn = near(m.turn_in_m), off = near(m.brake_release_m), pick = near(m.throttle_pickup_m);
    const zones = [['straight', on, turnIn === null || off === null ? off : Math.min(turnIn, off)], ['trail', turnIn, off], ['mid', off === null ? turnIn : off, pick]];
    let worst = null;
    for (const [phase, a, b] of zones) {
      if (a === null || b === null || b - a < 10) continue;
      const q = gripBetween(best.P, best.use, a, b, at), p = gripBetween(lap.P, lap.use, a, b, at);
      if (q !== null && p !== null && q - p >= 15 && (!worst || q - p > worst.best - worst.lap)) worst = { phase, from: a, to: b, best: q, lap: p };
    }
    return worst;
  }

  /* ---------- locks, wheelspin, slides and understeer ---------- */
  /* Judgement values, the same for every car */
  const SLIP = {
    half: 0.75, /* m, half a typical track width: the inside wheels roll less far in a bend, the outside ones further */
    rear: 1.2, /* m from the middle of the car back to the rear axle, where the body angle is read */
    lock: -0.15, stopped: -0.5, spin: 0.1, /* wheel speed against rolling speed, as a share: locking, nearly stopped, spinning */
    brake: 5, throttle: 20, /* %, pedal needed to call it a lock or wheelspin */
    angle: 8, angleSpeed: 40, /* degrees and km/h for a slide */
    wheelSpeed: 30, vx: 5, spun: 20, /* km/h, m/s forwards and degrees: outside these, wheel speeds say nothing */
    min: 0.1, join: 0.1 /* s: the shortest event, and the longest gap inside one */
  };
  const WHEELS = ['LF', 'RF', 'LR', 'RR'], SLIP_KINDS = ['front lock', 'rear lock', 'spin', 'slide', 'understeer'];
  /* after a reset to further back the distance stands still until the car is past where it was, so nothing driven then has a
   * place on the lap: samples where it holds for over a second while the car moves */
  const heldCache = new WeakMap();
  function held(s) {
    let out = heldCache.get(s);
    if (out) return out;
    heldCache.set(s, (out = new Uint8Array(s.d.length)));
    for (const [a, b] of runs((i) => i > 0 && s.d[i] === s.d[i - 1] && s.speed[i] * 3.6 > 5, 0, s.d.length)) if (s.t[b - 1] - s.t[a] > 1) out.fill(1, a, b);
    return out;
  }
  const offRoad = (s, i) => (!!s.mat && (s.mat[i] < 0 || s.mat[i] >= 64)) || !!held(s)[i];
  const wheelSlip = (s, w, i) => {
    const rolling = s.vx[i] / 100 + (w % 2 ? 1 : -1) * s.yaw[i] * SLIP.half;
    return rolling > 0 ? s.wheels[w][i] / 100 / rolling - 1 : null;
  };
  const rearAngle = (s, i, yaw) => Math.atan2(s.vy[i] / 100 - yaw * SLIP.rear, s.vx[i] / 100) * 180 / Math.PI;
  /* sample ranges where bad is above 0, those no more than `join` s apart as one */
  function spans(s, bad, dt, join) {
    const out = [];
    for (const [a, b] of runs((i) => bad[i] > 0, 0, s.d.length)) {
      const p = out[out.length - 1];
      if (p && s.t[a] - s.t[p[1] - 1] - dt <= join + 1e-6) p[1] = b; else out.push([a, b]);
    }
    return out;
  }
  const sampleTime = (s) => (s.d.length > 1 ? (s.t[s.d.length - 1] - s.t[0]) / (s.d.length - 1) : 0);
  /* a lap's events in order of where they start: {kind, from, to, at (m, at the worst), seconds, wheels (most time first),
   * each (seconds per wheel), worst (slip as a share, or degrees for a slide)}. An event belongs to the lap it starts in.
   * Null without wheel speeds and velocity: that is not the same as none */
  const slipCache = new WeakMap(), bothCache = new WeakMap();
  /* curve: from understeerCurve. Without one there are no understeer events, which understeerKnown tells apart from none */
  function slipEvents(lap, curve) {
    const base = wheelEvents(lap);
    if (!base || !understeerKnown(lap, curve)) return base;
    let c = bothCache.get(lap.s);
    if (!c || c.curve !== curve) bothCache.set(lap.s, (c = { curve, out: base.concat(understeerEvents(lap, curve)).sort((p, q) => p.from - q.from) }));
    return c.out;
  }
  /* the events that don't need anything learned */
  function wheelEvents(lap) {
    const s = lap.s;
    if (!s.wheels || !s.vx || !s.vy) return null;
    let out = slipCache.get(s);
    if (out) return out;
    const m = s.d.length, dt = sampleTime(s), kinds = SLIP_KINDS.slice(0, 4);
    /* per kind: how bad each sample is, 0 where it isn't happening, and which wheels (bits) */
    const bad = kinds.map(() => new Float64Array(m)), who = kinds.map(() => new Uint8Array(m));
    for (let i = 0; i < m; i++) {
      /* off track (64 and up), in the pits or out of the world (-1) */
      if (offRoad(s, i)) continue;
      const speed = s.speed[i] * 3.6, vx = s.vx[i] / 100, brake = s.brk[i] * 100;
      const angle = Math.abs(rearAngle(s, i, s.yaw[i]));
      if (angle > SLIP.angle && speed >= SLIP.angleSpeed) bad[3][i] = angle;
      if (speed < SLIP.wheelSpeed || !(vx > SLIP.vx) || !(angle < SLIP.spun)) continue;
      const braking = brake > SLIP.brake, driving = !braking && s.thr[i] * 100 > SLIP.throttle;
      if (!braking && !driving) continue;
      for (let w = 0; w < 4; w++) {
        const slip = wheelSlip(s, w, i);
        if (slip === null) continue;
        const k = braking && slip < SLIP.lock ? w >> 1 : driving && slip > SLIP.spin ? 2 : -1;
        if (k < 0) continue;
        who[k][i] |= 1 << w;
        bad[k][i] = Math.max(bad[k][i], Math.abs(slip));
      }
    }
    out = [];
    kinds.forEach((kind, k) => {
      for (const [a, b] of spans(s, bad[k], dt, SLIP.join)) {
        const seconds = s.t[b - 1] - s.t[a] + dt;
        if (seconds < SLIP.min - 1e-6 || a < lap.n0 || a > lap.n1) continue;
        let at = a;
        const each = [0, 0, 0, 0];
        for (let i = a; i < b; i++) {
          if (bad[k][i] > bad[k][at]) at = i;
          for (let w = 0; w < 4; w++) if (who[k][i] & (1 << w)) each[w] += dt;
        }
        out.push({ kind, from: s.d[a], to: s.d[b - 1], at: s.d[at], seconds, each,
          wheels: [0, 1, 2, 3].filter((w) => each[w]).sort((p, q) => each[q] - each[p]).map((w) => WHEELS[w]),
          worst: kind.endsWith('lock') ? -bad[k][at] : bad[k][at] });
      }
    });
    out.sort((p, q) => p.from - q.from);
    slipCache.set(s, out);
    return out;
  }
  const mostWheel = (each) => { const top = Math.max(...each); return top > 0 ? WHEELS[each.indexOf(top)] : null; };
  /* adds an event to what one stretch of road saw: per kind {seconds, each, wheel, worst} */
  function addSlip(into, e) {
    const c = into[e.kind] || (into[e.kind] = { seconds: 0, each: [0, 0, 0, 0], wheel: null, worst: 0 });
    c.seconds += e.seconds;
    e.each.forEach((v, w) => { c.each[w] += v; });
    c.wheel = mostWheel(c.each);
    if (Math.abs(e.worst) > Math.abs(c.worst)) c.worst = e.worst;
  }
  /* one lap's events by corner, each under the first whose exit comes after its start: per turn null, or per kind
   * {seconds, each, wheel, worst} */
  function slipCorners(events, turns, L) {
    const out = turns.map(() => null);
    for (const e of events) {
      const i = cornerAfter(e.from, turns, L);
      if (i < 0) continue;
      addSlip(out[i] || (out[i] = {}), e);
    }
    return out;
  }
  /* over several laps' slipCorners: per turn null, or per kind {laps (how many had it), seconds, wheel (most time)} */
  function slipOverview(perLap, turns) {
    return turns.map((t, i) => {
      let any = null;
      for (const lap of perLap) for (const [kind, c] of Object.entries(lap[i] || {})) {
        any = any || {};
        const o = any[kind] || (any[kind] = { laps: 0, seconds: 0, each: [0, 0, 0, 0], wheel: null });
        o.laps++; o.seconds += c.seconds;
        c.each.forEach((v, w) => { o.each[w] += v; });
        o.wheel = mostWheel(o.each);
      }
      return any;
    });
  }
  /* the corner with the most front locking, if it happened on at least 3 laps and a third of them: {turn (index), laps,
   * seconds, wheel, inside (the wheel is the front one on the inside of that bend)} */
  function slipLead(overview, turns, laps) {
    let best = -1;
    overview.forEach((o, i) => { if (o && o['front lock'] && (best < 0 || o['front lock'].seconds > overview[best]['front lock'].seconds)) best = i; });
    const f = best < 0 ? null : overview[best]['front lock'];
    if (!f || f.laps < 3 || f.laps * 3 < laps) return null;
    return { turn: best, laps: f.laps, seconds: f.seconds, wheel: f.wheel, inside: f.wheel === turns[best].dir + 'F' };
  }

  /* ---------- the same recording again ---------- */
  /* how much of a recording a session holds: its complete laps, then the samples of its laps and incomplete laps */
  function holds(session, partials) {
    const all = session.laps.concat((partials && session.partials) || []);
    return { laps: session.laps.length, samples: all.reduce((n, l) => n + l.n1 - l.n0 + 1, 0) };
  }
  /* an import takes the stored session's place only if it holds at least as much, so a cut-off copy can't */
  function replaces(stored, incoming) {
    /* a session stored before incomplete laps were kept can only be compared by its complete ones */
    const both = !!stored.partials, a = holds(stored, both), b = holds(incoming, both);
    return b.laps > a.laps || (b.laps === a.laps && b.samples >= a.samples);
  }

  /* stored by an older version of the parser: told by its number, never by what it lacks, as some files never had it */
  const isStale = (session, version) => !(session.dataVersion >= version);
  /* what a stale session is without, in words */
  function missingData(s) {
    const laps = s.laps.concat(s.partials || []), out = [];
    /* first, so that it only ever meets the "and" of locks and slides when the two are all that is missing */
    if (laps.length && !laps.some((l) => l.clock !== undefined)) out.push('lap videos');
    if (laps.length && !laps.some((l) => l.s.mat)) out.push('track edges');
    if (s.hasLatLon && !s.origin) out.push('line comparison across sessions');
    if (!s.partials) out.push('incomplete laps');
    /* null: the file never had it */
    if (laps.length && !laps.some((l) => l.cond.wetness !== undefined)) out.push('wet or dry track');
    if (s.laps.length && !s.laps.some((l) => l.flags.invalid !== undefined)) out.push('laps iRacing did not accept');
    /* before the G-forces: at the end of the list, its own "and" would run into the sentence's */
    if (laps.length && !laps.some((l) => l.s.wheels && l.s.vx)) out.push('locks and slides');
    if (laps.length && !laps.some((l) => l.s.gLat)) out.push(...(laps.some((l) => l.s.gear) ? ['G-forces', 'downshift checks'] : ['G-forces']));
    return out;
  }

  const Analysis = { CLEAN_MARGIN, cleanThrough, cleanLaps, guestMetrics, UNDER, understeerCurve, understeerKnown, understeerLead, SLIP, SLIP_KINDS, slipEvents, slipCorners, slipOverview, slipLead, GRIP, gForces, gripSamples, gripLimits, limitAt, gripUse, gripLap, gripSummary, cornerGrip, gripShortfall, isStale, missingData, holds, replaces, cornerGates, cornerTime, lineFrame, locate, trackEdges, edgeCandidates, onLine, cleanGear, downshifts, corneringLimit, classifyShift, cornerAfter, TURNING_SHARE, partialMetrics, sectionMetrics, sectionGrip, sectionSlips, coversSection, sampleSd, lineOffset, originShift, brakeOnsets, gainRate, median, consistency, stints, fuelUse, fuelPlan, interp, runs, prepare, isSebring, sebringProfile, trackProfile, detectCorners, turnInfo, turnMetrics, brakeBoard, buildSegments, labelSegments, WET, isWetLap, isWetSession, wetnessName, flagLaps, analyze };
  root.Analysis = Analysis;
  if (typeof module !== 'undefined' && module.exports) module.exports = Analysis;
})(typeof self !== 'undefined' ? self : globalThis);

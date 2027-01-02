/* Laps and videos in step: which video shows a lap, where on the track each lap is at a moment, and how a stretch plays.
 * No DOM. A lap is given as its prepared samples (Analysis.prepare), whose grid.t is its time at each place.
 *
 * A source is a saved alignment { key, file: 'name|size|lastModified', name, offset, duration }:
 * video second = session clock + offset, and session clock = the lap's clock + time within the lap.
 * The mode of playing two laps is 'place' (level on track) or 'time' (both from the start of the stretch). */
(function (root) {
  'use strict';
  /* clocks of two session numbers in one recording are not comparable */
  const keyOf = (sessionId, sessionNum) => sessionId + '#' + sessionNum;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /* the first and last grid points with a time: an incomplete lap has them only over what it covers */
  const ends = new WeakMap();
  function finite(P) {
    let e = ends.get(P);
    if (!e) {
      const t = P.grid.t;
      let a = 0, b = t.length - 1;
      while (a < b && Number.isNaN(t[a])) a++;
      while (b > a && Number.isNaN(t[b])) b--;
      ends.set(P, (e = [a, b]));
    }
    return e;
  }
  /* the places and the times a lap covers */
  const placeSpan = (P) => finite(P).map((i) => P.D[i]);
  const timeSpan = (P) => finite(P).map((i) => P.grid.t[i]);

  /* the first index from lo to hi at which v is x or more, else hi */
  function search(v, x, lo, hi) {
    while (lo < hi) { const m = (lo + hi) >> 1; if (v[m] < x) lo = m + 1; else hi = m; }
    return lo;
  }
  /* the lap's time at a place; NaN outside what it covers */
  function timeAt(P, s) {
    const [a, b] = finite(P), D = P.D, t = P.grid.t;
    if (!(s >= D[a] && s <= D[b])) return NaN;
    const i = search(D, s, a, b);
    return D[i] <= s || i === a ? t[i] : t[i - 1] + (t[i] - t[i - 1]) * (s - D[i - 1]) / (D[i] - D[i - 1]);
  }
  /* the place at a time, held at the ends of what the lap covers */
  function placeAt(P, x) {
    const [a, b] = finite(P), D = P.D, t = P.grid.t;
    if (!(x > t[a])) return D[a];
    if (x >= t[b]) return D[b];
    const i = search(t, x, a, b);
    return D[i - 1] + (D[i] - D[i - 1]) * (x - t[i - 1]) / (t[i] - t[i - 1]);
  }

  /* the times within a lap that a source's video shows: its start, and its end, which is open while the length is unknown */
  function shows(source, clock) {
    const from = -source.offset - clock;
    return [from, Number.isFinite(source.duration) ? from + source.duration : Infinity];
  }
  /* the source for a lap of this key, clock and [first, last] time: one that shows all of it if any does, else the one that
   * shows most. Sources are in the order they were set and the latest wins a tie. Null if none shows any of it */
  function chooseSource(sources, key, clock, [start, end]) {
    let best = null, whole = false, most = 0;
    for (const s of sources) {
      if (s.key !== key || !Number.isFinite(s.offset)) continue;
      const [a, b] = shows(s, clock), over = Math.min(end, b) - Math.max(start, a), all = a <= start && b >= end;
      if (!(over > 0)) continue;
      if (all || (!whole && over >= most)) { best = s; whole = all; most = over; }
    }
    return best;
  }

  /* How the stretch [s, e] plays: { from: the place both start at, toA, toB: where each stops counting, seconds }.
   * It starts at the first place in the stretch that both laps cover. By time it lasts until the slower lap reaches the
   * end of it; level on track, until A does, and only over ground both cover. Null if they share none of it */
  function stretchPlay(A, B, s, e, mode) {
    const [a0, a1] = placeSpan(A), [b0, b1] = placeSpan(B);
    const from = Math.max(s, a0, b0);
    let toA = Math.min(e, a1), toB = Math.min(e, b1);
    if (!(Math.min(toA, toB) > from)) return null;
    if (mode !== 'time') toA = toB = Math.min(toA, toB);
    const lasts = (P, to) => timeAt(P, to) - timeAt(P, from);
    return { from, toA, toB, mode, seconds: mode === 'time' ? Math.max(lasts(A, toA), lasts(B, toB)) : lasts(A, toA) };
  }

  /* level on track: how much of B's time passes in a second of A's, over about a second around A's time, within 0.25 to 4 */
  function rateAt(A, B, tA) {
    const [lo, hi] = timeSpan(A), t0 = clamp(tA - 0.5, lo, hi), t1 = clamp(tA + 0.5, lo, hi);
    const rate = (timeAt(B, placeAt(A, t1)) - timeAt(B, placeAt(A, t0))) / (t1 - t0);
    return Number.isFinite(rate) ? clamp(rate, 0.25, 4) : 1;
  }

  /* Where both laps are tau seconds into a stretch (play, from stretchPlay): each one's time within its lap, its place,
   * and how fast B's time runs against the clock.
   * By time both run in real time from the same place, past the ends of the stretch and of the lap as a video does; the
   * place is held where the lap stops counting. Level on track A runs in real time and B is shown where it was when it
   * was where A is now. */
  function positions(A, B, play, tau) {
    const tA = timeAt(A, play.from) + tau, pA = Math.min(placeAt(A, tA), play.toA);
    if (play.mode === 'time') {
      const tB = timeAt(B, play.from) + tau;
      return { tA, tB, pA, pB: Math.min(placeAt(B, tB), play.toB), rateB: 1 };
    }
    const pB = clamp(pA, play.from, play.toB);
    return { tA, tB: timeAt(B, pB), pA, pB, rateB: rateAt(A, B, tA) };
  }
  /* the time into the stretch at which A is at a place */
  const tauAt = (A, play, s) => clamp(timeAt(A, clamp(s, play.from, play.toA)) - timeAt(A, play.from), 0, play.seconds);

  /* The gap at a moment, from the positions. The lap behind is the one that has got less far; the time gap is how much
   * longer it took from the common start to where it is now than the other lap took to get to that same place. So it is
   * measured at the place of the one behind, and once both have finished it is the difference of their times for the
   * stretch. metres is how far apart they are (0 level on track). time is B's minus A's: positive means B is behind */
  function gapAt(A, B, play, at) {
    const q = Math.min(at.pA, at.pB);
    const time = (timeAt(B, q) - timeAt(B, play.from)) - (timeAt(A, q) - timeAt(A, play.from));
    return { time, metres: at.pA - at.pB };
  }

  const Sync = { keyOf, placeSpan, timeSpan, timeAt, placeAt, shows, chooseSource, stretchPlay, rateAt, positions, tauAt, gapAt };
  root.Sync = Sync;
  if (typeof module !== 'undefined' && module.exports) module.exports = Sync;
})(typeof self !== 'undefined' ? self : globalThis);

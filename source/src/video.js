/* The laps played beside their videos, under the traces. A clock of its own runs through the chosen stretch; the videos
 * follow it, and it moves the reading on the traces. Nothing about a video leaves the browser: a file is only ever read
 * through a blob: address, and what is kept is its name, size and date, and where it lines up (see sync.js).
 * The page hands over what is on the traces every time it draws them: see draw(). */
(function () {
  'use strict';
  const NUDGES = [[-0.1, 'Earlier 0.1 s'], [-0.02, 'Earlier 0.02 s'], [0.02, 'Later 0.02 s'], [0.1, 'Later 0.1 s']];
  const STEPS = [[-1, '−1 s'], [-1 / 30, '−1/30 s'], [1 / 30, '+1/30 s'], [1, '+1 s']];
  const LETTER = ['A', 'B'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const idOf = (f) => f.name + '|' + f.size + '|' + f.lastModified;

  window.LapVideo = function ({ h, prefs, save, stale }) {
    const S = window.Sync, $ = (id) => document.getElementById(id);
    const box = $('videos'), stage = $('video-stage');
    /* files opened since the page was loaded: id to {url, name} */
    const files = new Map();
    let ctx = null, sig = '', play = null, tau = 0, playing = false, frame = 0, last = 0;
    /* whether the playback has a place of its own on the traces yet: not until it is played, moved or clicked to */
    let engaged = false;
    /* files of a removed session, kept open while it can still be brought back */
    let kept = [];

    const list = () => prefs.videos || [];
    const entry = (key, file) => list().find((v) => v.key === key && v.file === file);
    /* the latest set goes last */
    function setSource(s) {
      prefs.videos = list().filter((v) => v.key !== s.key || v.file !== s.file).concat({ key: s.key, file: s.file, name: s.name, offset: s.offset, duration: s.duration });
      save();
    }
    const speed = () => prefs.videoSpeed || 1;
    const mode = () => (prefs.videoMode === 'time' ? 'time' : 'place');
    const lengthOf = (v) => (Number.isFinite(v.duration) ? v.duration : null);

    /* ---------- the panes ---------- */
    const panes = LETTER.map((letter, k) => {
      const p = { k, pick: null, lining: false, src: null, loaded: '', bad: '', sought: null, said: '' };
      const button = (text, act, attrs) => h('button', Object.assign({ type: 'button', text, onclick: act }, attrs));
      p.name = h('span', { class: 'video-name' });
      p.video = h('video', { playsinline: true, preload: 'auto', 'aria-label': 'Video for lap ' + letter, disablepictureinpicture: true });
      p.video.muted = true;
      p.frame = h('div', { class: 'video-frame' }, p.video);
      p.note = h('p', { class: 'note video-note' });
      p.input = h('input', { type: 'file', accept: 'video/*,.mkv', hidden: true, onchange: () => { const f = p.input.files[0]; p.input.value = ''; if (f) choose(p, f); } });
      p.choose = button('Choose video…', () => p.input.click(), { 'aria-label': 'Choose video for lap ' + letter });
      p.line = button('Line up', () => lineUp(p, !p.lining), { 'aria-expanded': 'false', 'aria-label': 'Line up the video for lap ' + letter });
      p.atLine = button('Crosses the line here', () => fix(p, 0));
      p.atCross = button('Is at the crosshair here', () => { const t = heldTime(p); if (Number.isFinite(t)) fix(p, t); });
      p.fine = h('div', { class: 'video-row', role: 'group', 'aria-label': 'Fine adjustment, lap ' + letter },
        ...NUDGES.map(([by, text]) => button(text, () => nudge(p, by))));
      p.fineNote = h('p', { class: 'note', text: 'Fine adjustment: show an earlier or a later moment of the video for the same place on the track.' });
      p.done = h('p', { class: 'note video-done' });
      p.align = h('div', { class: 'video-align', hidden: true },
        h('p', { class: 'note' }, 'Find the moment in the video, then say what it shows. ', h('button', { type: 'button', class: 'term', 'data-def': 'lineup', 'aria-expanded': 'false', text: 'Lining up' })),
        h('div', { class: 'video-row', role: 'group', 'aria-label': 'Step through the video, lap ' + letter }, ...STEPS.map(([by, text]) => button(text, () => step(p, by)))),
        h('div', { class: 'video-row' }, p.atLine, p.atCross),
        p.done, p.fineNote, p.fine,
        h('div', { class: 'video-row' }, button('Done', () => { lineUp(p, false); p.line.focus({ preventScroll: true }); })));
      p.root = h('div', { class: 'video-pane', 'data-lap': letter },
        h('div', { class: 'video-head' }, h('span', { class: 'key key' + k }), h('b', { text: 'Lap ' + letter }), p.name),
        p.frame, p.note, h('div', { class: 'video-row' }, p.choose, p.line, p.input), p.align);
      const v = p.video;
      v.addEventListener('loadedmetadata', () => { if (!v.videoWidth) return failed(p); learn(p); apply(); });
      v.addEventListener('durationchange', () => { learn(p); apply(); });
      for (const type of ['seeked', 'canplay']) v.addEventListener(type, () => { if (!playing) apply(); });
      v.addEventListener('error', () => { if (v.getAttribute('src')) failed(p); });
      return p;
    });
    $('video-panes').replaceChildren(...panes.map((p) => p.root));

    function failed(p) { p.bad = p.loaded; p.lining = false; p.sought = null; resolve(); apply(); }
    /* the length, once the browser knows it, is kept with the file's alignments: it says which laps the video shows */
    function learn(p) {
      const length = lengthOf(p.video);
      if (length === null || !list().some((v) => v.file === p.loaded && v.duration !== length)) return;
      prefs.videos = list().map((v) => (v.file === p.loaded ? Object.assign({}, v, { duration: length }) : v));
      save();
      resolve();
    }

    function load(p, file) {
      if (p.loaded === file) return;
      p.loaded = file; p.sought = null;
      p.video.pause();
      if (file) p.video.src = files.get(file).url; else p.video.removeAttribute('src');
      p.video.load();
    }

    /* closes the files nothing refers to any more */
    function sweep(keep) {
      if (keep !== undefined) kept = keep || [];
      const used = new Set(list().concat(kept).map((v) => v.file).concat(panes.map((p) => p.pick && p.pick.file)));
      for (const [id, f] of files) {
        if (used.has(id)) continue;
        for (const p of panes) if (p.loaded === id) load(p, '');
        URL.revokeObjectURL(f.url);
        files.delete(id);
      }
    }

    const lapOf = (p) => ctx && ctx.laps[p.k];
    const keyFor = (l) => S.keyOf(l.session.id, l.lap.sessionNum);

    /* which source each pane shows, and what it says about it */
    function resolve() {
      if (!ctx || !box.open) return;
      for (const p of panes) {
        const l = lapOf(p), old = l.lap.clock === undefined;
        const key = old ? '' : keyFor(l), all = list().filter((v) => v.key === key);
        if (p.lining && p.lining !== key) p.lining = false;
        const pick = p.pick && p.pick.key === key ? p.pick : null, known = pick && entry(key, pick.file);
        let src = null, uncovered = false;
        if (!old) {
          if (pick && (p.lining || !known)) src = known || { key, file: pick.file, name: pick.name, offset: null };
          else {
            src = S.chooseSource(all, key, l.lap.clock, S.timeSpan(l.prep));
            if (!src && all.length) { src = all[all.length - 1]; uncovered = true; }
          }
        }
        p.src = src; p.uncovered = uncovered;
        const open = !!src && files.has(src.file), bad = open && p.bad === src.file;
        load(p, open && !bad ? src.file : '');
        p.name.textContent = l.name;
        p.frame.hidden = !open || bad;
        p.say = old ? (stale(l.session) ? 'Import this session again to play a video with it.' : 'This lap has no time to line a video up with.')
          : !src ? 'Choose a video of this session to see it beside the traces.'
            : bad ? 'This browser can’t play ' + src.name + '. OBS’s File > Remux Recordings can turn it into an MP4.'
              : uncovered ? (open ? 'This video doesn’t cover this lap.' : 'The videos lined up for this session don’t cover this lap.')
                : !open ? 'Choose ' + src.name + ' again. It stays lined up.'
                  : src.offset === null && !p.lining ? 'Not lined up yet: press Line up.' : '';
        p.choose.disabled = old;
        p.line.hidden = !open || bad;
        if (p.line.hidden) p.lining = false;
        p.line.setAttribute('aria-expanded', String(!!p.lining));
        p.align.hidden = !p.lining;
        p.video.controls = !!p.lining;
        const fixed = !!src && src.offset !== null;
        p.fine.hidden = p.fineNote.hidden = p.done.hidden = !fixed;
        p.done.textContent = fixed ? 'Lined up. This also covers the other laps of this session that the video shows.' : '';
        p.atLine.disabled = !!l.partial && l.lap.from !== 0;
        p.atLine.title = p.atLine.disabled ? 'This lap doesn’t start at the line' : '';
        note(p, p.say);
      }
      locked();
    }
    function note(p, text) {
      if (p.said !== text) p.note.textContent = p.said = text;
      p.note.hidden = !text;
    }

    function choose(p, f) {
      const l = lapOf(p);
      if (!l || l.lap.clock === undefined) return;
      pause();
      const id = idOf(f), key = keyFor(l);
      if (!files.has(id)) files.set(id, { url: URL.createObjectURL(f), name: f.name });
      /* chosen again after failing: try again */
      for (const q of panes) if (q.bad === id) q.bad = '';
      const known = entry(key, id);
      p.pick = { key, file: id, name: f.name };
      p.lining = known ? false : key;
      /* the latest choice wins where two videos show as much of a lap */
      if (known) setSource(known);
      sweep();
      resolve();
      apply();
    }

    /* ---------- lining up ---------- */
    function lineUp(p, on) {
      pause();
      if (on && p.src) { p.pick = { key: p.src.key, file: p.src.file, name: p.src.name }; p.lining = p.src.key; } else p.lining = false;
      p.sought = null;
      p.video.pause();
      /* its own controls can have turned the sound on */
      sound();
      resolve();
      apply();
    }
    function step(p, by) {
      const v = p.video;
      v.pause();
      v.currentTime = clamp(v.currentTime + by, 0, lengthOf(v) ?? Infinity);
    }
    /* the video now shows the lap at time t */
    function fix(p, t) {
      const l = lapOf(p);
      p.video.pause();
      setSource(Object.assign({}, p.src, { offset: p.video.currentTime - l.lap.clock - t, duration: lengthOf(p.video) }));
      resolve();
      apply();
    }
    function nudge(p, by) {
      if (!p.src || p.src.offset === null) return;
      setSource(Object.assign({}, p.src, { offset: p.src.offset + by, duration: lengthOf(p.video) }));
      p.video.pause();
      p.video.currentTime = Math.max(0, p.video.currentTime + by);
      resolve();
      apply();
    }
    /* the time at which a pane's lap is at the held reading */
    function heldTime(p) {
      const i = ctx && ctx.held();
      return i === null || i === undefined ? NaN : S.timeAt(lapOf(p).prep, lapOf(p).prep.D[i]);
    }
    function locked() {
      if (!ctx || !box.open) return;
      for (const p of panes) {
        p.atCross.disabled = !Number.isFinite(heldTime(p));
        p.atCross.title = p.atCross.disabled ? 'Hold a reading on the traces first: click one, or press Lock' : '';
      }
    }

    /* ---------- the videos follow the clock ---------- */
    /* where a pane's video should be, or null where it has no part in the playback */
    function target(p, at) {
      if (!at || !p.loaded || p.lining || !p.src || p.src.offset === null) return null;
      return lapOf(p).lap.clock + p.src.offset + (p.k ? at.tB : at.tA);
    }
    const beyond = (v, want) => want < 0 || want > (lengthOf(v) ?? Infinity) - 0.1 || (v.ended && want >= v.currentTime - 0.1);
    /* the clock stands while a video in use is not ready to go on */
    const waiting = (at) => panes.some((p) => {
      const want = target(p, at), v = p.video;
      return want !== null && !beyond(v, want) && (v.seeking || (v.readyState < 3 && want < (lengthOf(v) ?? Infinity) - 0.5));
    });
    function follow(p, at, held) {
      const v = p.video, want = target(p, at);
      if (want === null) { if (!p.lining) v.pause(); return; }
      const out = beyond(v, want);
      note(p, out ? p.say || 'The video doesn’t show this moment of the lap.' : p.say);
      if (out) { v.pause(); p.sought = null; return; }
      if (!v.readyState) return;
      if (!playing) {
        v.pause();
        /* exactly, once: the browser may round what it is asked for */
        if (!v.seeking && p.sought !== want && Math.abs(v.currentTime - want) > 0.001) v.currentTime = p.sought = want;
        return;
      }
      p.sought = null;
      /* never a seek while one is pending */
      if (v.seeking) return;
      const rate = speed() * (p.k ? at.rateB : 1), off = v.currentTime - want;
      if (Math.abs(off) > 0.15 * Math.max(1, rate)) { v.currentTime = want; return; }
      if (held) { v.pause(); return; }
      /* browsers refuse a rate under 1/16 or over 16 with an error, which would stop the clock */
      v.playbackRate = clamp(rate * (1 - clamp(off * 0.5, -0.05, 0.05)), 0.0625, 16);
      if (v.paused) v.play().catch((e) => { if (e.name === 'NotAllowedError') v.muted = true; });
    }

    const gapText = (gap) => {
      const s = Math.abs(gap.time), m = Math.abs(gap.metres);
      if (s < 0.005 && m < 0.5) return 'B is level with A';
      const parts = [s >= 0.005 ? s.toFixed(2) + ' s' : null, m >= 0.5 ? Math.round(m) + ' m' : null].filter(Boolean).join(' and ');
      return 'B is ' + parts + ((s >= 0.005 ? gap.time > 0 : gap.metres > 0) ? ' behind A' : ' ahead of A') + (mode() === 'place' ? ' here' : '');
    };
    const write = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    function showTransport(at) {
      for (const id of ['video-play', 'video-start', 'video-scrub']) $(id).disabled = !play;
      write($('video-play'), playing ? 'Pause' : 'Play');
      const scrub = $('video-scrub');
      scrub.max = play ? play.seconds : 0;
      scrub.value = play ? tau : 0;
      if (!play) {
        write($('video-time'), '');
        write($('video-status'), 'These two laps don’t cover any of the same ground here.');
        return;
      }
      write($('video-time'), tau.toFixed(2) + ' of ' + play.seconds.toFixed(2) + ' s');
      const [A, B] = ctx.laps.map((l) => l.prep);
      const ran = (P, place) => S.timeAt(P, place) - S.timeAt(P, play.from);
      const a = play.mode === 'time' ? Math.min(tau, ran(A, play.toA)) : ran(A, at.pA), b = play.mode === 'time' ? Math.min(tau, ran(B, play.toB)) : ran(B, at.pB);
      /* not while playing, when a screen reader would be told every frame */
      if (!playing) scrub.setAttribute('aria-valuetext', tau.toFixed(2) + ' s, lap A at ' + Math.round(at.pA) + ' m');
      write($('video-status'), 'A ' + a.toFixed(2) + ' s · B ' + b.toFixed(2) + ' s · ' + gapText(S.gapAt(A, B, play, at)));
    }

    /* Puts videos, traces and transport where the clock is. The reading on the traces is only moved when the clock was (move):
     * a video that has finished seeking, or a redraw, must not take it back from where it has been pointed since */
    function apply(move) {
      if (!ctx || !box.open) return;
      const at = play && S.positions(ctx.laps[0].prep, ctx.laps[1].prep, play, tau);
      const held = playing && waiting(at);
      for (const p of panes) follow(p, at, held);
      showTransport(at);
      if (!at || !engaged) return ctx.trace.other(null);
      if (move) ctx.trace.move(Math.round(at.pA), !playing);
      ctx.trace.other(play.mode === 'time' ? Math.round(at.pB) : null, Math.round(at.pA));
    }

    /* ---------- the clock ---------- */
    function tick(now) {
      if (!playing) return;
      const dt = clamp((now - last) / 1000, 0, 0.25);
      last = now;
      if (!waiting(S.positions(ctx.laps[0].prep, ctx.laps[1].prep, play, tau))) tau += dt * speed();
      if (tau >= play.seconds) {
        if (!prefs.videoRepeat) { tau = play.seconds; return pause(true); }
        tau = 0;
      }
      apply(true);
      frame = requestAnimationFrame(tick);
    }
    function start() {
      if (!play || playing) return;
      for (const p of panes) if (p.lining) { p.lining = false; p.sought = null; }
      sound();
      resolve();
      if (tau >= play.seconds - 0.001) tau = 0;
      engaged = playing = true;
      last = performance.now();
      ctx.trace.release();
      apply(true);
      frame = requestAnimationFrame(tick);
    }
    /* stops the clock and the videos, touching nothing on the traces: for when they are left or drawn anew */
    function halt() {
      if (!playing) return;
      playing = false;
      cancelAnimationFrame(frame);
      for (const p of panes) p.video.pause();
      write($('video-play'), 'Play');
    }
    /* hold: leaves the reading held on the traces, as a pause by hand or the end of the stretch does */
    function pause(hold) {
      if (!playing) return;
      halt();
      apply(true);
      if (hold) ctx.trace.hold();
    }
    function moveTo(t, fromTrace) {
      if (!play) return;
      tau = clamp(t, 0, play.seconds);
      engaged = true;
      apply(!fromTrace);
    }
    const stretchNow = () => (ctx ? S.stretchPlay(ctx.laps[0].prep, ctx.laps[1].prep, ctx.range[0], ctx.range[1], mode()) : null);

    /* ---------- the transport ---------- */
    $('video-play').onclick = () => (playing ? pause(true) : start());
    $('video-start').onclick = () => moveTo(0);
    $('video-scrub').oninput = (e) => moveTo(+e.target.value);
    $('video-speed').value = String(speed());
    $('video-speed').onchange = (e) => { prefs.videoSpeed = +e.target.value; save(); };
    $('video-repeat').checked = !!prefs.videoRepeat;
    $('video-repeat').onchange = (e) => { prefs.videoRepeat = e.target.checked; save(); };
    const sound = () => panes.forEach((p, k) => { p.video.muted = prefs.videoSound !== LETTER[k]; });
    $('video-sound').value = prefs.videoSound || '';
    $('video-sound').onchange = (e) => { prefs.videoSound = e.target.value; save(); sound(); };
    sound();
    $('video-mode').value = mode();
    /* lap A stays where it is */
    $('video-mode').onchange = (e) => {
      const was = play && S.positions(ctx.laps[0].prep, ctx.laps[1].prep, play, tau).pA;
      prefs.videoMode = e.target.value;
      save();
      play = stretchNow();
      tau = play && was !== null ? S.tauAt(ctx.laps[0].prep, play, was) : 0;
      apply();
    };
    const full = $('video-full');
    full.hidden = !(document.fullscreenEnabled && stage.requestFullscreen);
    full.onclick = () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()).catch(() => {});
    document.addEventListener('fullscreenchange', () => { full.textContent = document.fullscreenElement ? 'Leave full screen' : 'Full screen'; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) pause(true); });

    box.open = !!prefs.videoOpen;
    box.querySelector('summary').onclick = () => { prefs.videoOpen = !box.open; save(); };
    box.ontoggle = () => {
      if (box.open) { resolve(); apply(); return; }
      halt();
      engaged = false;
      for (const p of panes) { p.lining = false; p.video.pause(); }
      if (ctx) ctx.trace.other(null);
    };

    return {
      /* c: {laps: [A, B] with their samples prepared, range: the stretch chosen, group, held(): the place of a held reading,
       * trace: {move(i, now), hold(), release(), other(i, a)}}; null when there are no traces. Called every time they are drawn */
      draw(c) {
        const now = c ? [c.group, c.laps[0].id, c.laps[1].id, ...c.range].join('|') : '';
        /* other laps, another stretch or another model: to its start, paused */
        const changed = now !== sig;
        if (changed) { halt(); sig = now; tau = 0; engaged = false; for (const p of panes) p.sought = null; }
        ctx = c;
        if (!c) { play = null; return; }
        play = stretchNow();
        tau = play ? Math.min(tau, play.seconds) : 0;
        resolve();
        apply();
      },
      pause: halt,
      playing: () => playing,
      /* whether the playback has a place on the traces, so that the reading there is not to be let go */
      holds: () => box.open && engaged,
      open: () => box.open,
      locked,
      /* a click or an arrow key has moved the reading to a place */
      seek(i) {
        if (!box.open || !play) return;
        moveTo(S.tauAt(ctx.laps[0].prep, play, ctx.laps[0].prep.D[i]), true);
      },
      /* a session has been removed, or with no id all of them; keep: the alignments that may come back */
      forget(id, keep) {
        for (const p of panes) if (p.pick && (!id || p.pick.key.startsWith(id + '#'))) { p.pick = null; p.lining = false; }
        sweep(keep);
      },
      sweep
    };
  };
})();

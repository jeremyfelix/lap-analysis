/* Page behaviour. Everything that comes from a file is put on the page with textContent only. */
(function () {
  'use strict';
  const A = window.Analysis, IBT = window.IBT;
  const $ = (id) => document.getElementById(id);
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on')) el[k] = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids.filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  };

  const sessions = new Map();
  let prefs = { unit: 'kmh', group: null, overrides: {}, refs: {}, names: {}, incidents: false, navBy: 'track', navClosed: {}, allRows: false, moreCols: false, slipOpen: false, shiftOpen: false, mapColor: 'time', cornerSort: 'corner', raceLength: '', raceUnit: 'laps', spareLaps: '1', allShifts: false, tab: 'laps', lapsOpen: false, views: {}, guests: {}, throughOpen: true };
  let store = null;
  const view = { a: null, b: null, zoom: 'all', range: null, turn: null, at: null, consist: null, fuel: null };
  const preps = new WeakMap(), cache = {};
  let model = null;
  /* the laps beside their videos: see video.js */
  let videos = null;

  /* a word that explains itself: see tips.js. The name is that of its entry in the Definitions card */
  const term = (name, text) => (name ? h('button', { type: 'button', class: 'term', 'data-def': name, 'aria-expanded': 'false', text }) : text);
  const headCell = (name, text, attrs) => h('th', Object.assign({ scope: 'col' }, attrs), term(name, text));
  /* the same in a chart: the text already placed at x, its dotted rule and a taller thing to hit */
  function svgTerm(text, name) {
    const node = text.node(), g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    node.parentNode.insertBefore(g, node); g.append(node);
    const x = +node.getAttribute('x') || 0, y = +node.getAttribute('y') || 0, w = node.getComputedTextLength();
    const sel = d3.select(g).attr('class', 'term').attr('data-def', name).attr('role', 'button').attr('tabindex', 0).attr('aria-expanded', 'false');
    sel.insert('rect', 'text').attr('class', 'term-hit').attr('x', x - 4).attr('y', y - 21).attr('width', w + 8).attr('height', 30);
    sel.append('line').attr('class', 'term-rule').attr('x1', x).attr('x2', x + w).attr('y1', y + 3).attr('y2', y + 3);
    return g;
  }
  /* something on a chart that is pressed for itself: a term, or a turn number that zooms */
  const inTerm = (ev) => !!(ev.target.closest && ev.target.closest('[data-def], [data-go]'));
  /* a name in a table that leads somewhere. A redraw of the table gives it back the focus */
  const goButton = (go, text, act) => h('button', { type: 'button', class: 'go', 'data-go': go, text, onclick: act });
  function keepGo(box, fill) {
    const go = box.contains(document.activeElement) && document.activeElement.getAttribute('data-go');
    fill();
    if (go) { const again = [...box.querySelectorAll('[data-go]')].find((e) => e.getAttribute('data-go') === go); if (again) again.focus({ preventScroll: true }); }
  }

  /* ---------- formatting ---------- */
  const lapTime = (s) => { const ms = Math.round(s * 1000); return Math.floor(ms / 60000) + ':' + ((ms % 60000) / 1000).toFixed(3).padStart(6, '0'); };
  const signed = (v, n) => { const s = v.toFixed(n); return Number(s) === 0 ? (0).toFixed(n) : (Number(s) > 0 ? '+' : '') + s; };
  const num = (v, n) => (v === null || v === undefined || Number.isNaN(v) ? '—' : v.toFixed(n).replace(/^-(0(\.0*)?)$/, '$1'));
  const speedFactor = () => (prefs.unit === 'mph' ? 1 / 1.609344 : 1);
  const speedUnit = () => (prefs.unit === 'mph' ? 'mph' : 'km/h');
  const clock = (ms, sec) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + (sec ? ':' + String(d.getSeconds()).padStart(2, '0') : ''); };
  const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const when = (ms) => (ms ? day(ms) + (new Date(ms).getFullYear() === new Date().getFullYear() ? '' : ' ' + new Date(ms).getFullYear()) + ' ' + clock(ms) : 'time unknown');
  const ranges = (nums) => {
    const out = []; let a = null, b = null;
    for (const n of nums) {
      if (a !== null && n === b + 1) { b = n; continue; }
      if (a !== null) out.push(a === b ? String(a) : a + '–' + b);
      a = b = n;
    }
    if (a !== null) out.push(a === b ? String(a) : a + '–' + b);
    return out.join(', ');
  };

  /* ---------- grouping ---------- */
  /* wet sessions of a track and car are a group of their own; dry keys carry nothing extra, as saved choices use them */
  const groupKey = (s) => [s.track.name, s.track.config, s.car.path].join('|') + (A.isWetSession(s) ? '|wet' : '');
  const trackKey = (s) => [s.track.name, s.track.config].join('|');
  const trackName = (s) => s.track.display + (s.track.config ? ', ' + s.track.config : '');
  const wetName = (s) => (A.isWetSession(s) ? ', wet' : '');
  const groupName = (s) => trackName(s) + ' · ' + s.car.name + wetName(s);
  /* the navigator's outer level: track or car */
  const outerKey = (s) => (prefs.navBy === 'car' ? s.car.path : trackKey(s));
  const closedKey = (s) => prefs.navBy + ':' + outerKey(s);
  function groups() {
    const m = new Map();
    for (const s of [...sessions.values()].sort((a, b) => a.start - b.start || a.fileName.localeCompare(b.fileName))) {
      const k = groupKey(s);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(s);
    }
    return m;
  }
  function sessionNames(list) {
    const dates = new Set(list.map((s) => new Date(s.start).toDateString()));
    const times = list.map((s) => (dates.size > 1 ? day(s.start) + ' ' : '') + clock(s.start));
    return new Map(list.map((s, i) => {
      let n = times[i];
      if (!s.start) n = s.fileName;
      else if (times.filter((t) => t === n).length > 1) n = (dates.size > 1 ? day(s.start) + ' ' : '') + clock(s.start, true);
      return [s.id, n];
    }));
  }

  const savePrefs = () => store.putPrefs(prefs);
  /* ---------- sessions stored by an older version of the app ---------- */
  const stale = (s) => A.isStale(s, IBT.DATA_VERSION);
  const listed = (words) => (words.length > 1 ? words.slice(0, -1).join(', ') + ' and ' + words[words.length - 1] : words[0] || '');
  const staleBadge = (text) => h('span', { class: 'stale-badge' }, h('span', { 'aria-hidden': 'true', text: '↻ ' }), h('span', { text: text || 'Import again' }));
  const staleWhy = (s) => {
    const lacks = A.missingData(s);
    return 'Imported by an older version of the app.' + (lacks.length ? ' Missing: ' + lacks.join(', ') + '.' : '') + ' To update it, import ' + s.fileName + ' again.';
  };
  /* dismissed for this number of sessions and this version only */
  function renderStale() {
    const old = [...sessions.values()].filter(stale), key = old.length + '/' + IBT.DATA_VERSION;
    if (prefs.staleDismissed && prefs.staleDismissed !== key) { delete prefs.staleDismissed; savePrefs(); }
    $('stale').hidden = !old.length || prefs.staleDismissed === key;
    if ($('stale').hidden) { $('stale-text').textContent = ''; return; }
    const lacks = [...new Set(old.flatMap(A.missingData))], one = old.length === 1;
    const text = old.length + (one ? ' session was' : ' sessions were') + ' imported by an older version of the app. Import ' + (one ? 'its file' : 'their files')
      + ' again ' + (lacks.length ? 'to see ' + listed(lacks) : 'to bring ' + (one ? 'it' : 'them') + ' up to date') + '.';
    if ($('stale-text').textContent !== text) $('stale-text').textContent = text;
  }
  /* open the list at a stale session, one of the current group if it has one, and open the navigator's groups that hold any */
  function showStale() {
    const old = [...sessions.values()].filter(stale);
    if (!old.length) return;
    for (const s of old) peek.add(closedKey(s));
    $('nav').open = true;
    const first = old.find((s) => groupKey(s) === prefs.group) || old[0];
    showGroup(first);
    renderNav();
    savePrefs();
    revealSession(first);
    const node = [...$('sessions').children].find((e) => e.getAttribute('data-session') === first.id);
    if (node) node.focus({ preventScroll: true });
  }
  /* a note above the traces when a lap drawn there comes from a stale session */
  function staleNote(laps) {
    const by = new Map();
    laps.forEach(([who, l]) => { if (stale(l.session)) by.set(l.session, [...(by.get(l.session) || []), who]); });
    $('stale-note').hidden = !by.size;
    $('stale-note').textContent = [...by].map(([s, who]) => {
      const lacks = A.missingData(s);
      return 'Lap ' + listed(who) + (who.length > 1 ? ' are' : ' is') + ' from a session imported by an older version of the app. Import ' + s.fileName + ' again'
        + (lacks.length ? ' to see ' + listed(lacks) : '') + '.';
    }).join(' ');
  }

  /* every change of the current group goes through here: it opens that group's place in the navigator and brings back what was chosen in it */
  function setGroup(s) {
    const key = groupKey(s);
    if (key === prefs.group) return false;
    prefs.group = key;
    view.consist = view.fuel = null;
    reopen(s);
    restoreView();
    return true;
  }
  function showGroup(s) {
    if (batch) batch.moved = true;
    if (setGroup(s)) { savePrefs(); render(); }
  }
  /* an entry of the side panel that was closed by hand opens again when its track and car is gone to */
  function reopen(s) { if (prefs.navClosed[closedKey(s)]) delete prefs.navClosed[closedKey(s)]; }

  /* the laps of one track and car, with their flags and ticks; does not prepare the samples */
  function lapList(list, names) {
    const laps = [];
    for (const s of list) for (const lap of s.laps) {
      laps.push({ id: s.id + '#' + lap.key, session: s, lap, name: names.get(s.id) + ' lap ' + lap.key, short: 'Lap ' + lap.key, time: lap.official, incidents: lap.incidents, gps: s.hasLatLon });
    }
    const flags = A.flagLaps(laps.map((l) => l.lap), prefs.incidents, A.isWetSession(list[0]));
    laps.forEach((l, i) => {
      l.flags = flags[i].flags;
      const o = prefs.overrides[l.session.id] && prefs.overrides[l.session.id][l.lap.key];
      l.selected = o === undefined ? flags[i].defaultSelected : o;
    });
    return laps;
  }

  /* incomplete laps: only for lap A or B, never ticked; sessions stored by older versions have none */
  function partialList(list, names) {
    return list.flatMap((s) => (s.partials || []).map((lap) => ({ id: s.id + '#' + lap.key, session: s, lap, name: names.get(s.id) + ' lap ' + lap.key,
      short: 'Lap ' + lap.key, time: null, incidents: lap.incidents, partial: true })));
  }
  const pct = (m) => Math.floor(100 * m / model.L + 1e-9);
  const coverage = (l) => pct(l.lap.from) + '–' + pct(l.lap.to) + '%';
  const metres = (l) => 'Covers ' + Math.round(l.lap.from) + '–' + Math.round(l.lap.to) + ' m';
  /* lap A or B by id, with its samples prepared */
  function lapById(id) {
    const l = model.pool.find((x) => x.id === id);
    if (l) prepOf(l);
    return l;
  }
  /* a guest is an unticked lap on the traces: the analysis is made without it, and it is measured against the result */
  const guestCache = new WeakMap();
  function guestMetrics(l) {
    let c = guestCache.get(model.result);
    if (!c) guestCache.set(model.result, (c = new Map()));
    if (!c.has(l.prep)) c.set(l.prep, A.guestMetrics(model.result, l.prep, model.first.fs));
    return c.get(l.prep);
  }
  const metricsOf = (l) => (l.partial ? A.partialMetrics(model.result, l.prep, model.first.fs) : model.result.perLap[l.id] || guestMetrics(l));
  /* a lap with its samples prepared */
  function prepOf(l) {
    if (!l.prep) {
      let p = preps.get(l.lap);
      if (!p || p.L !== model.L) preps.set(l.lap, (p = A.prepare(l.lap, model.L)));
      l.prep = p;
    }
    return l.prep;
  }

  /* g-forces and grip, from measured readings only. The limit comes from every complete lap of the group, in its condition, that has them */
  let gripKey = '', gripLimit = null;
  function gripLimits() {
    const key = dataRev + '|' + model.own.map((l) => l.id).join();
    if (key !== gripKey) { gripKey = key; gripLimit = A.gripLimits(model.own, model.first.fs); }
    return gripLimit;
  }
  const gripCache = new WeakMap();
  function gripOf(l) {
    const limits = gripLimits();
    let c = gripCache.get(l.prep);
    if (!c || c.limits !== limits) gripCache.set(l.prep, (c = { limits, lap: A.gripLap(l.prep, limits), turns: new Map() }));
    return c;
  }
  /* a lap's grip through a corner: {grip, peak_lat_g, use}, or null */
  function cornerGripOf(l, t) {
    const c = gripOf(l);
    if (!c.turns.has(t)) { const m = metricsOf(l).turns[t.name]; c.turns.set(t, m ? A.cornerGrip(l.prep, t, m, c.limits) : null); }
    return c.turns.get(t);
  }
  const SHOW = ['gear', 'steer', 'g', 'grip', 'line', 'slip'];
  /* only the gear trace is on until asked for; a choice made before is kept */
  const showing = (key) => { const set = prefs.show && prefs.show[key]; return set === undefined ? key === 'gear' : !!set; };
  /* why a lap has no g-forces */
  const noG = (l) => (stale(l.session) ? 'import this session again to see G-forces.' : 'this recording has no G-force data.');

  /* ---------- locks, wheelspin, slides and understeer ---------- */
  /* what is usual steering, learned from the same laps as the grip limit */
  let underKey = '', underUsual = null;
  function usualSteering() {
    const key = dataRev + '|' + model.own.map((l) => l.id).join();
    if (key !== underKey) { underKey = key; underUsual = A.understeerCurve(model.own.map((l) => l.lap), model.first.fs); }
    return underUsual;
  }
  const slipsOf = (lap) => A.slipEvents(lap, usualSteering());
  /* why understeer on a lap is unknown, or null if it isn't */
  const noUnder = (l) => (A.understeerKnown(l.lap, usualSteering()) ? null
    : !l.lap.s.steer || !l.lap.s.gLat ? 'this recording has no steering or G-force data' : 'it needs more laps of this car here');
  /* kind: letter, colour, heading. The letter or the row tells them apart without colour */
  const SLIPS = { 'front lock': ['F', 'var(--lock-f)', 'Front lock'], 'rear lock': ['R', 'var(--lock-r)', 'Rear lock'], spin: ['W', 'var(--spin)', 'Wheelspin'], slide: ['S', 'var(--slide)', 'Slide'],
    understeer: ['U', 'var(--under)', 'Understeer'] };
  const slideText = (deg) => (deg >= 90 ? 'Spun round, ' : 'Slide ') + Math.round(deg) + '°';
  function slipText(e) {
    const who = e.wheels.join('+'), pct = Math.round(Math.abs(e.worst) * 100);
    if (e.kind === 'slide') return slideText(e.worst);
    if (e.kind === 'understeer') return 'Understeer, ' + Math.round((e.worst - 1) * 100) + '% more steering than usual for the grip';
    if (e.kind === 'spin') return 'Wheelspin ' + who + ' ' + pct + '%';
    return who + ' locking, ' + pct + '% slow' + (e.worst < A.SLIP.stopped ? ', nearly stopped turning' : '');
  }
  const noSlip = (l) => (stale(l.session) ? 'import this session again to see locks and slides.' : 'this recording has no wheel speed data, so locks and slides can’t be marked.');
  const SLIP_DEFS = { 'front lock': 'locking', 'rear lock': 'locking', spin: 'spin', slide: 'slide', understeer: 'under' };
  /* the whole key is the button: one inside it could only wrap on its own, which would widen the headings */
  const slipKey = (kind, text) => h('button', { type: 'button', class: 'term slip-item', 'data-def': SLIP_DEFS[kind], 'aria-expanded': 'false' },
    swatch(SLIPS[kind][1]), h('span', { class: 'slip-letter-key', text: SLIPS[kind][0] }), ' ' + (text || SLIPS[kind][2].toLowerCase()));
  const slipLegend = (unknown) => A.SLIP_KINDS.map((k) => slipKey(k, k === 'understeer' && unknown ? 'understeer (unknown here)' : null));
  /* the events at a distance, give or take `near` metres, one line per lap. sets carry .slip */
  function slipsAt(sets, d, near) {
    return sets.map((s) => {
      const on = (s.slip || []).filter((e) => d >= e.from - near && d <= Math.max(e.to, e.from + near) + near);
      return on.length ? LETTERS[s.k] + ': ' + on.map(slipText).join(' · ') : null;
    }).filter(Boolean);
  }

  /* downshifts of a stored lap, worked out once */
  const shiftCache = new WeakMap();
  const shiftsOf = (lap) => shiftCache.get(lap) || (shiftCache.set(lap, A.downshifts(lap)), shiftCache.get(lap));
  /* from the same laps, ticked or not */
  let limitKey = '', limit = null;
  function corneringLimit() {
    const key = dataRev + '|' + model.own.map((l) => l.id).join();
    if (key !== limitKey || limit === null) { limitKey = key; limit = A.corneringLimit(model.own.map((l) => l.lap)); }
    return limit;
  }

  /* ---------- build the model for the current group ---------- */
  function compute() {
    const all = groups();
    if (!all.size) { model = null; return; }
    if (!all.has(prefs.group)) setGroup([...all.values()][all.size - 1][0]);
    const list = all.get(prefs.group), names = sessionNames(list), first = list[0];
    const L = list[list.length - 1].track.lengthM;
    const laps = lapList(list, names), wet = A.isWetSession(first);
    /* the laps in the group's condition, for what is learned from them */
    const own = laps.filter((l) => A.isWetLap(l.lap) === wet);
    const selected = laps.filter((l) => l.selected);
    for (const l of selected) {
      let p = preps.get(l.lap);
      if (!p || p.L !== L) preps.set(l.lap, (p = A.prepare(l.lap, L)));
      l.prep = p;
    }
    const tk = trackKey(first);
    const saved = prefs.names[tk] || { corners: [], segments: [] };
    const near = (a, b) => Math.min(Math.abs(a - b), L - Math.abs(a - b));
    const cornerName = (c) => { const m = saved.corners.find((x) => near(x.at, c.apexLap) < 40); return m ? m.name : c.name; };
    const profile = A.trackProfile(first.track, L);
    const fs = first.fs;
    const partials = partialList(list, names);
    const guests = keptGuests(laps, wet);
    for (const l of guests) l.guest = true;
    /* what can be on the traces */
    const pool = laps.filter((l) => l.selected || l.guest).concat(partials);
    const byTime = selected.slice().sort((a, b) => a.time - b.time);
    /* lap A is settled before the analysis, which measures against it. A lap pinned in Settings takes its place as the reference */
    const pinned = selected.find((l) => l.id === prefs.refs[prefs.group]);
    if (selected.length && (!view.pickedA || !pool.some((l) => l.id === view.a))) { view.a = (byTime.find((l) => !l.flags.length) || byTime[0]).id; view.pickedA = false; }
    const refId = pinned ? pinned.id : selected.some((l) => l.id === view.a) ? view.a : undefined;
    const result = selected.length ? A.analyze({ laps: selected, refId, L, fs, profile, names: { corner: cornerName }, cache: (cache[prefs.group] = cache[prefs.group] || {}) }) : null;
    /* no session of this track and car has a complete lap: the traces compare incomplete ones, with no reference lap */
    const bare = !laps.length && partials.length > 0;
    /* a section picked before has to lie within the lap */
    if (view.zoom === 'range' && !(view.range && view.range[0] >= 0 && view.range[1] <= L && view.range[1] - view.range[0] >= MIN_SECTION)) { view.zoom = 'all'; view.range = null; }
    model = { groups: all, list, names, first, L, wet, laps, own, selected, pinned, partials, guests, pool, result, bare, profile: profile ? profile.name : '', trackKey: tk, cornerName };
    pruneSlots();
    const has = (id) => model.pool.some((l) => l.id === id);
    if (bare) {
      const widest = partials.slice().sort((p, q) => (q.lap.to - q.lap.from) - (p.lap.to - p.lap.from));
      model.ref = lapById(widest[0].id);
      if (!view.pickedA || !has(view.a)) { view.a = widest[0].id; view.pickedA = false; }
      if (!view.pickedB || !has(view.b)) { view.b = (widest.find((l) => l.id !== view.a) || widest[0]).id; view.pickedB = false; }
      return;
    }
    if (!result) return;
    result.turns.forEach((t) => { t.label = cornerName(t); });
    result.segments.forEach((s) => { const m = saved.segments.find((x) => Math.abs(x.at - s.start) < 60); s.shown = m ? m.name : s.label; });
    model.ref = selected.find((l) => l.id === result.refId);
    model.byTime = byTime;
    /* until the user picks a lap, the defaults follow what has been imported */
    if (!view.pickedB || !has(view.b)) {
      view.pickedB = false;
      const a = model.pool.find((l) => l.id === view.a);
      /* with no second complete lap, the incomplete one that covers most, from A's session if it has one */
      const rest = partials.filter((l) => l.id !== a.id).sort((p, q) => (q.session === a.session) - (p.session === a.session) || (q.lap.to - q.lap.from) - (p.lap.to - p.lap.from));
      const other = byTime.find((l) => l.session !== a.session && l.id !== a.id) || byTime.find((l) => l.id !== a.id) || rest[0] || a;
      view.b = other.id;
    }
    if (!view.pickedTurn || !result.turns.some((t) => t.name === view.turn)) {
      view.pickedTurn = false;
      const braked = result.turns.filter((t) => t.bw).sort((a, b) => a.refMin - b.refMin);
      view.turn = result.turns.length ? (braked[0] || result.turns[0]).name : null;
    }
  }

  /* ---------- guests ---------- */
  /* an unticked lap admitted to the traces stays only while it is on them and unticked */
  function keptGuests(laps, wet) {
    const had = (prefs.guests || {})[prefs.group] || [];
    if (!had.length) return [];
    const on = new Set([view.pickedA && view.a, view.pickedB && view.b, ...slots()]);
    const kept = laps.filter((l) => had.includes(l.id) && on.has(l.id) && !l.selected && A.isWetLap(l.lap) === wet);
    if (kept.length !== had.length) { setGuests(kept.map((l) => l.id)); savePrefs(); }
    return kept;
  }
  const setGuests = (ids) => { prefs.guests = Object.assign({}, prefs.guests, { [prefs.group]: ids }); };
  function admit(l) {
    const ids = (prefs.guests || {})[prefs.group] || [];
    if (!l.selected && !ids.includes(l.id)) setGuests(ids.concat(l.id));
  }

  /* ---------- conditions ---------- */
  function sessionCond(s, laps) {
    const use = laps.filter((l) => l.session === s);
    const src = use.length ? use.map((l) => l.lap) : s.laps.length ? s.laps : s.partials || [];
    const mean = (k) => { const v = src.map((l) => l.cond[k]).filter((x) => x !== null && x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const dirs = src.map((l) => l.cond.windDir).filter((x) => x !== null).map((d) => d * Math.PI / 180);
    const dir = dirs.length ? (Math.atan2(dirs.reduce((a, d) => a + Math.sin(d), 0), dirs.reduce((a, d) => a + Math.cos(d), 0)) * 180 / Math.PI + 360) % 360 : null;
    return { track: mean('trackTemp'), air: mean('airTemp'), wind: mean('windVel'), dir, fuel: src[0] ? src[0].cond.fuelStart : null,
      wetness: mean('wetness'), rain: mean('rain'), tyres: [...new Set(src.map((l) => l.cond.tyres).filter(Boolean))] };
  }
  function condText(c, withFuel, rubber) {
    const out = [];
    if (c.wetness !== null && Math.round(c.wetness) >= 2) {
      out.push(A.wetnessName(c.wetness));
      if (Math.round(c.rain * 100) > 0) out.push('rain ' + Math.round(c.rain * 100) + '%');
      if (c.tyres.length) out.push(c.tyres.join(' and ') + ' tyres');
    }
    if (c.track !== null) out.push('track ' + c.track.toFixed(1) + ' °C');
    if (c.air !== null) out.push('air ' + c.air.toFixed(1) + ' °C');
    if (c.wind !== null) out.push('wind ' + c.wind.toFixed(1) + ' m/s' + (c.dir !== null ? ' from ' + Math.round(c.dir) + '°' : ''));
    if (withFuel && c.fuel !== null) out.push('starting fuel ' + c.fuel.toFixed(1) + ' L');
    if (rubber) out.push(rubber);
    return out.join(', ');
  }
  function conditionsDiffer() {
    const used = model.list.filter((s) => model.selected.some((l) => l.session === s));
    const c = used.map((s) => sessionCond(s, model.selected));
    const spread = (k) => { const v = c.map((x) => x[k]).filter((x) => x !== null); return v.length > 1 ? Math.max(...v) - Math.min(...v) : 0; };
    const turned = c.some((x) => c.some((y) => x.dir !== null && y.dir !== null && Math.max(x.wind, y.wind) > 1.5 && Math.abs(((x.dir - y.dir + 540) % 360) - 180) > 45));
    return spread('track') > 3 || spread('wind') > 2 || turned;
  }

  /* ---------- rendering ---------- */
  function fillSelect(sel, items, value) {
    const out = [], byGroup = new Map();
    for (const [v, text, group, title] of items) {
      const o = new Option(text, v);
      if (title) o.title = title;
      if (!group) { out.push(o); continue; }
      if (!byGroup.has(group)) { const g = document.createElement('optgroup'); g.label = group; byGroup.set(group, g); out.push(g); }
      byGroup.get(group).append(o);
    }
    sel.replaceChildren(...out);
    sel.disabled = !items.length;
    if (value !== null && value !== undefined) sel.value = value;
  }
  /* the lap and its time come first, as a narrow box cuts off the end; the session is named only where there are several */
  const lapLabel = (l) => l.short + ' · ' + (l.partial ? coverage(l) : lapTime(l.time)) + (model.list.length > 1 ? ' · ' + model.names.get(l.session.id) : '') + (l.guest ? ' · unticked' : '');
  const lapOption = (l) => [l.id, lapLabel(l), model.names.get(l.session.id) + ' · ' + l.session.type];
  const partialOption = (l) => [l.id, lapLabel(l), model.names.get(l.session.id) + ' · Incomplete laps', metres(l)];

  /* ---------- tabs ---------- */
  const TABS = ['laps', 'compare', 'corners', 'consistency', 'fuel'];
  /* the tab on show: the one last chosen, or Laps while that one has nothing to show */
  let tab = 'laps', stick = 0;
  const CARD = { compare: 'traces-card', corners: 'corners-card', consistency: 'consistency-card', fuel: 'fuel-card' };
  const offered = () => TABS.filter((t) => !CARD[t] || !$(CARD[t]).hidden);
  function applyTabs() {
    const open = offered();
    tab = open.includes(prefs.tab) ? prefs.tab : 'laps';
    /* a held reading belongs to the traces: leaving them lets go */
    if (tab !== 'compare') videos.pause();
    if (tab !== 'compare' && view.locked) { if (dropHeld) dropHeld(); view.locked = false; }
    for (const t of TABS) {
      const button = $('tab-' + t);
      button.hidden = !open.includes(t);
      button.setAttribute('aria-selected', String(t === tab));
      button.tabIndex = t === tab ? 0 : -1;
      $('panel-' + t).hidden = t !== tab;
    }
    $('loaded').dataset.tab = tab;
  }
  function chooseTab(name) {
    if (batch) batch.moved = true;
    /* has the page been scrolled past where the bar belongs? */
    const past = document.querySelector('.content').getBoundingClientRect().top < 0;
    if (prefs.tab !== name) { prefs.tab = name; savePrefs(); }
    applyTabs();
    setStick();
    /* charts can't be measured while hidden, so they are drawn when shown, if anything changed meanwhile */
    if (tab === 'compare' && tracesDirty) drawTraces();
    if (tab === 'fuel' && fuelDirty) drawFuel();
    if (tab === 'corners' && model && model.result) renderQuicker();
    fillLaps();
    if (past) window.scrollBy(0, ['nolaps', 'bare', 'panel-' + tab].map($).find((e) => !e.hidden).getBoundingClientRect().top - stick - 8);
  }
  /* how much of the top of the window the bar takes while the page scrolls under it */
  function setStick() {
    const bar = $('bar'), st = getComputedStyle(bar);
    stick = st.position === 'sticky' && bar.offsetHeight ? bar.offsetHeight + (parseFloat(st.top) || 0) : 0;
    document.documentElement.style.setProperty('--stick', stick + 'px');
  }
  /* to a tab, zoomed to a segment or corner named in a table */
  function goTo(name, zoom, range) {
    setZoom(zoom, range);
    chooseTab(name);
    $('tab-' + name).focus({ preventScroll: true });
  }
  /* to the traces from the tables under them */
  function toTraces(zoom) {
    setZoom(zoom);
    $('traces').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function render() {
    renderStale();
    compute();
    const has = !!model, ok = has && !!model.result, traces = ok || (has && model.bare);
    $('empty').hidden = has;
    $('loaded').hidden = !has;
    $('head-actions').hidden = !has;
    renderBatch();
    if (!traces) videos.draw(null);
    if (!has) { openSettings(false); document.title = 'Lap analysis'; $('title').textContent = 'Lap analysis'; $('lead').textContent = ''; $('subnote').textContent = ''; $('usage').hidden = true; listFor = null; return; }
    const f = model.first;
    const title = (f.track.short || f.track.display) + ' ' + f.car.name + (model.wet ? ' wet' : '') + ' lap analysis';
    $('title').textContent = title;
    document.title = title;
    fillSelect($('group'), [...model.groups].map(([k, l]) => [k, groupName(l[0])]), prefs.group);
    $('group-wrap').hidden = model.groups.size < 2;
    $('unit-kmh').checked = prefs.unit !== 'mph';
    $('unit-mph').checked = prefs.unit === 'mph';
    $('incidents').checked = prefs.incidents;
    renderNav();
    for (const id of ['traces-card', 'definitions']) $(id).hidden = !traces;
    for (const id of ['segments-card', 'corners-card', 'consistency-card', 'pair-segments-wrap', 'pair-corners-wrap', 'ref-wrap']) $(id).hidden = !ok;
    showColumns();
    $('nolaps').hidden = traces;
    $('bare').hidden = !model.bare;
    $('fuel-card').hidden = !model.list.some((s) => s.laps.length);
    $('lapA-wrap').hidden = $('lapB-wrap').hidden = !traces;
    applyTabs();
    setStick();
    renderSessions();
    renderHeader();
    renderUsage();
    renderFuel();
    if (!traces) return;
    renderTraceControls();
    renderDefinitions();
    drawTraces();
    if (!ok) { renderPair(); return; }
    fillSelect($('ref'), [['', 'Same as lap A'], ...model.selected.map(lapOption)], model.pinned ? model.pinned.id : '');
    renderSegments();
    renderCorners();
    renderConsistency();
    renderPair();
  }

  function renderHeader() {
    const lead = $('lead');
    lead.replaceChildren();
    if (model.result) {
      const best = model.byTime[0], t = model.result.theoretical;
      lead.append('Best was ', h('b', { text: best.name }), ' at ', h('b', { text: lapTime(best.time) }),
        '. The best segments add up to ', h('b', { text: t.time.toFixed(2) }), ' s, ', h('b', { text: Math.max(0, t.gain).toFixed(2) }), ' s quicker: a ceiling, not a target.');
    }
    renderAvailable();
  }

  /* where there is most to gain, as a way there */
  function renderAvailable() {
    const box = $('subnote'), r = model.result, parts = [];
    if (model.bare) parts.push('No complete lap yet: these are incomplete laps.');
    if (r) {
      let i = 0;
      r.bests.forEach((b, j) => { if (b.gain > r.bests[i].gain) i = j; });
      if (model.selected.length > 1 && r.bests[i].gain >= 0.005) parts.push('Most time available: ', goButton('seg:' + i, r.segments[i].shown, () => goTo('compare', 'seg:' + i)), ', ' + r.bests[i].gain.toFixed(2) + ' s.');
      if (conditionsDiffer()) parts.push((parts.length ? ' ' : '') + 'Conditions differed between sessions.');
    }
    keepGo(box, () => box.replaceChildren(...parts));
  }

  /* how much of what was driven is being compared, and the incident laps that could join or leave */
  function renderUsage() {
    $('usage').hidden = !model.laps.length;
    if ($('usage').hidden) return;
    const flat = model.laps.map((l) => l.lap);
    const on = A.flagLaps(flat, true, model.wet), off = A.flagLaps(flat, false, model.wet);
    const n = model.laps.filter((l, i) => !byHand(l) && (prefs.incidents ? l.selected && !off[i].defaultSelected : !l.selected && on[i].defaultSelected)).length;
    let text = model.selected.length + ' of ' + model.laps.length + (model.laps.length === 1 ? ' lap used' : ' laps used');
    if (n) text += prefs.incidents ? ', ' + n + ' with incidents.' : ' · ' + n + ' more with incidents ' + (n === 1 ? 'is' : 'are') + ' within 3% of your best.';
    $('usage-text').textContent = text;
    $('usage-incidents').hidden = !n;
    $('usage-incidents').textContent = (prefs.incidents ? 'Leave ' : 'Include ') + (n === 1 ? 'it' : 'them') + (prefs.incidents ? ' out' : '');
  }

  /* the list of laps starts closed. It opens by itself for a track and car with no lap ticked, and closes only by hand */
  let listFor = null, listNone = false;
  function openList() {
    const none = !model.selected.length;
    if (listFor !== prefs.group) $('sessions-card').open = !!prefs.lapsOpen || none;
    else if (none && !listNone) $('sessions-card').open = true;
    listFor = prefs.group; listNone = none;
    const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    $('sessions-count').textContent = count(model.list.length, 'session') + ', ' + (model.laps.length ? count(model.laps.length, 'lap') : count(model.partials.length, 'incomplete lap'));
  }

  /* a lap shows its weightiest flag, and the others on request */
  const FLAG_ORDER = ['reset', 'pit', 'stop', 'invalid', 'incident', 'wet', 'dry', 'slow'], allFlags = new Set();
  function lapFlags(l) {
    const chip = (x) => h('span', { class: 'flag flag-' + x, text: x });
    const flags = FLAG_ORDER.filter((x) => l.flags.includes(x)), rest = flags.slice(1);
    if (!rest.length) return flags.map(chip);
    const open = allFlags.has(l.id);
    return [...(open ? flags : flags.slice(0, 1)).map(chip), h('button', { type: 'button', class: 'more-flags', 'data-more': l.id, 'aria-expanded': String(open),
      'aria-label': open ? 'Show only the ' + flags[0] + ' flag' : rest.length + ' more flag' + (rest.length === 1 ? '' : 's') + ': ' + rest.join(', '), text: open ? '−' : '+' + rest.length,
      /* inside the lap's label, whose tick it must leave alone */
      onclick: (e) => { e.preventDefault(); if (open) allFlags.delete(l.id); else allFlags.add(l.id); renderSessions(); } })];
  }

  /* The laps of each session, with their segment times. Those of an unticked lap need its samples prepared, so they wait until the
   * list can be seen. A hidden table forgets how far along it was scrolled, so that is kept here */
  const lapsShown = () => tab === 'laps' && $('sessions-card').open;
  let lapsDirty = false;
  const lapsLeft = new Map();
  function fillLaps() {
    if (!model || !lapsShown()) return;
    if (lapsDirty) renderSessions(); else placeLaps();
  }
  const lapScrolls = () => [...$('sessions').querySelectorAll('.scroll')];
  function keepLapsLeft() {
    for (const el of lapScrolls()) if (el.clientWidth) lapsLeft.set(el.parentNode.getAttribute('data-session'), el.scrollLeft);
  }
  function placeLaps() {
    for (const el of lapScrolls()) el.scrollLeft = lapsLeft.get(el.parentNode.getAttribute('data-session')) || 0;
  }
  /* lap B against lap A, the best of all or of its session, over the whole lap and with no other lap on the traces */
  function compareWith(l, best) {
    admit(l);
    view.a = best.id; view.b = l.id; view.pickedA = view.pickedB = true;
    view.zoom = 'all'; view.range = view.at = null;
    keepSlots([null, null, null]);
    saveView();
    render();
    chooseTab('compare');
    $('tab-compare').focus({ preventScroll: true });
  }
  const quickestOf = (times) => Math.min(...times.filter(Number.isFinite));
  function lapTable(s, laps, shown) {
    const r = model.result, top = r && model.byTime[0], ticked = laps.filter((l) => l.selected), segments = r ? r.segments : [];
    const own = ticked.slice().sort((p, q) => p.time - q.time)[0];
    const ownSegments = segments.map((x, i) => quickestOf(ticked.map((l) => r.perLap[l.id].segments[i].time)));
    /* the best of all is marked in words, both are in bold, and a screen reader is told which */
    const cell = (best, ...kids) => {
      const what = best === 'all' ? 'overall best' : 'session best';
      return h('td', { class: best ? 'best-' + best : null, title: best ? what[0].toUpperCase() + what.slice(1) : null }, ...kids,
        best === 'all' && h('span', { class: 'best-mark', 'aria-hidden': 'true', text: 'best' }), best && h('span', { class: 'sr', text: ', ' + what }));
    };
    const compare = (l) => {
      const button = (which, best, text, what) => h('button', { type: 'button', 'data-compare': which + '|' + l.id, text,
        'aria-label': 'Compare ' + l.name + ' with the ' + what + ', ' + best.name, onclick: () => compareWith(l, best) });
      /* an unticked lap in the other condition can't go on the traces */
      if (l === top || (!l.selected && A.isWetLap(l.lap) !== model.wet)) return h('td', { class: 'compare', text: '—' });
      return h('td', { class: 'compare' }, own && own !== top && own !== l && button('session', own, 'Session best', 'session best'), button('all', top, 'Overall best', 'overall best'));
    };
    const rows = laps.map((l) => {
      const box = h('input', { type: 'checkbox', 'data-lap': l.id, onchange: (e) => tickLap(l, e.target.checked) });
      box.checked = l.selected;
      let parts = [];
      const known = l.selected || shown;
      if (r && known) { if (!l.selected) prepOf(l); parts = metricsOf(l).segments; }
      return h('tr', { class: 'lap' + (l.selected ? ' on' : '') },
        h('th', { scope: 'row' }, h('label', {}, box, h('span', { text: l.short.toLowerCase() }))),
        cell(l === top ? 'all' : l === own && 'session', h('span', { class: 'lap-time', text: lapTime(l.time) + (l.lap.timeSource === 'crossing' ? ' ~' : '') })),
        r && compare(l),
        h('td', { class: 'flags' }, ...lapFlags(l)),
        ...segments.map((x, i) => {
          const v = parts[i] ? parts[i].time : null;
          const best = l.id === r.bests[i].id ? 'all' : l.selected && v === ownSegments[i] && 'session';
          return cell(best, Number.isFinite(v) ? v.toFixed(3) : known ? '—' : '');
        }));
    });
    return h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Laps of ' + model.names.get(s.id) + ' ' + s.fileName, onscroll: keepLapsLeft },
      h('table', { class: 'data lap-table' },
        h('thead', null, h('tr', null, headCell(null, 'Lap'), headCell(null, 'Time'), r && headCell(null, 'Compare', { class: 'compare' }), headCell(null, 'Flags', { class: 'flags' }),
          ...segments.map((x, i) => h('th', { scope: 'col' }, goButton('seg:' + i, x.shown, () => goTo('compare', 'seg:' + i)))))),
        h('tbody', null, ...rows)));
  }

  function renderSessions() {
    openList();
    const box = $('sessions'), shown = lapsShown();
    /* tables built out of sight were never scrolled, and say nothing of where the ones before them were */
    if (!lapsDirty) keepLapsLeft();
    lapsDirty = !shown;
    $('best-key').hidden = !model.result;
    renderTickBy();
    const nodes = model.list.map((s) => {
      const head = h('div', { class: 'session-head' },
        h('div', { class: 'session-title' },
          h('b', { text: (s.type || 'Session') + ' · ' + (s.start ? day(s.start) + ' ' + clock(s.start) : 'time unknown') }),
          h('span', { class: 'muted', text: s.fileName }), A.isWetSession(s) ? h('button', { type: 'button', class: 'term wet-badge', 'data-def': 'wet', 'aria-expanded': 'false', text: 'Wet' }) : null,
          stale(s) ? staleBadge() : null),
        h('button', { type: 'button', class: 'remove', 'aria-label': 'Remove session ' + model.names.get(s.id) + ' ' + s.fileName, text: 'Remove', onclick: (e) => removeSession(s.id, e.detail === 0) }));
      const rubber = s.rubber ? 'rubber: ' + s.rubber : '', laps = model.laps.filter((l) => l.session === s);
      return h('div', { class: 'session', 'data-session': s.id, tabindex: '-1' }, head,
        stale(s) ? h('div', { class: 'small stale-why', text: staleWhy(s) }) : null,
        h('div', { class: 'muted small', text: condText(sessionCond(s, model.selected), true, rubber) }),
        laps.length ? lapTable(s, laps, shown) : null,
        incompleteNote(s));
    });
    /* the focus goes back to the same thing in the same session */
    const at = document.activeElement, within = box.contains(at) && at.closest('.session');
    const attr = within && ['data-lap', 'data-more', 'data-compare', 'data-go'].find((k) => at.hasAttribute(k));
    const focused = attr ? '[' + attr + '="' + CSS.escape(at.getAttribute(attr)) + '"]' : within && at.classList.contains('scroll') && '.scroll';
    box.replaceChildren(...nodes);
    placeLaps();
    if (focused) {
      const again = box.querySelector('[data-session="' + CSS.escape(within.getAttribute('data-session')) + '"] ' + focused);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function incompleteNote(s) {
    const list = model.partials.filter((l) => l.session === s);
    if (!list.length) return null;
    return h('div', { class: 'muted small partials' }, term('incomplete', 'Incomplete laps'), ': ' + list.map((l) => 'lap ' + l.lap.key + ' (' + coverage(l) + ')').join(', ') + '. Choose them as lap A or B at the top, to compare them.');
  }

  /* ---------- navigator: every imported session, by track then car or the other way round ---------- */
  function renderNav() {
    const byCar = prefs.navBy === 'car';
    $('nav-by-track').checked = !byCar;
    $('nav-by-car').checked = byCar;
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const outer = new Map();
    for (const [key, list] of model.groups) {
      const s = list[0], k = outerKey(s);
      if (!outer.has(k)) outer.set(k, { name: byCar ? s.car.name : trackName(s), first: s, inner: [] });
      outer.get(k).inner.push({ key, list, name: byCar ? trackName(s) : s.car.name, wet: A.isWetSession(s) });
    }
    const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const sessionsOf = (g) => {
      const laps = lapList(g.list, sessionNames(g.list));
      return [...g.list].reverse().map((s) => {
        const times = laps.filter((l) => l.session === s && l.selected).map((l) => l.time);
        const about = s.laps.length ? count(s.laps.length, 'lap') + ' · ' + (times.length ? 'best ' + lapTime(Math.min(...times)) : 'no laps ticked')
          : 'no complete laps · ' + (s.partials || []).length + ' incomplete';
        return h('button', { type: 'button', class: 'nav-session', 'data-session': s.id, 'data-nav': 'session:' + s.id, title: s.fileName, onclick: () => revealSession(s) },
          h('span', { text: (s.type || 'Session') + ' · ' + when(s.start) }), h('span', { class: 'muted small', text: about }),
          stale(s) ? h('span', {}, staleBadge()) : null, stale(s) ? h('span', { class: 'muted small', text: 'File: ' + s.fileName }) : null);
      });
    };
    const groupButton = (g, ...kids) => h('button', { type: 'button', class: 'nav-group', 'aria-current': g.key === prefs.group ? 'true' : null, 'data-nav': 'group:' + g.key, onclick: () => showGroup(g.list[0]) }, ...kids);
    const nodes = [...outer.values()].sort(byName).map((o, i) => {
      const closed = closedKey(o.first), byHand = prefs.navClosed[closed];
      /* only the entry on show is open, unless the user has said otherwise */
      const open = peek.has(closed) || (byHand === undefined ? o.inner.some((g) => g.key === prefs.group) : !byHand);
      const old = o.inner.reduce((n, g) => n + g.list.filter(stale).length, 0);
      const badge = old ? h('span', { class: 'when-closed' }, staleBadge(old + ' to import again')) : null;
      const total = count(o.inner.reduce((n, g) => n + g.list.length, 0), 'session');
      const toggle = (to) => { peek.delete(closed); prefs.navClosed[closed] = to; savePrefs(); };
      /* one group inside is one entry, not two levels: the name is the button that shows it */
      if (o.inner.length === 1) {
        const g = o.inner[0], other = g.name + (g.wet ? ', wet' : '');
        return h('div', { class: 'nav-outer single' + (open ? ' open' : '') },
          h('div', { class: 'nav-head' },
            h('button', { type: 'button', class: 'nav-toggle', 'aria-expanded': String(open), 'aria-controls': 'nav-list-' + i, 'aria-label': 'Sessions of ' + o.name + ', ' + other,
              'data-nav': 'outer:' + outerKey(o.first), text: open ? '▾' : '▸', onclick: () => { toggle(open); renderNav(); } }),
            groupButton(g, h('span', { text: o.name }), h('span', { class: 'muted small', text: other + ' · ' + total }))),
          badge,
          h('div', { class: 'nav-inner', id: 'nav-list-' + i, hidden: !open }, ...sessionsOf(g)));
      }
      const summary = h('summary', { 'data-nav': 'outer:' + outerKey(o.first) }, h('span', { text: o.name }), ' ',
        h('span', { class: 'muted small', text: total }), badge ? ' ' : null, badge);
      const node = h('details', { class: 'nav-outer', open }, summary,
        ...o.inner.sort((a, b) => byName(a, b) || a.wet - b.wet).map((g) => h('div', { class: 'nav-inner' },
          groupButton(g, g.name + (g.wet ? ', wet' : '')), ...sessionsOf(g))));
      /* remembered on the user's click only: the toggle event also fires when the page opens a node */
      summary.onclick = () => toggle(node.open);
      return node;
    });
    const old = [...sessions.values()].filter(stale).length;
    $('nav-stale').replaceChildren(...(old ? [staleBadge(old + ' to import again')] : []));
    const tree = $('nav-tree'), scroll = $('nav').scrollTop;
    const focused = tree.contains(document.activeElement) && document.activeElement.getAttribute('data-nav');
    tree.replaceChildren(...nodes);
    if (focused) { const again = [...tree.querySelectorAll('[data-nav]')].find((e) => e.getAttribute('data-nav') === focused); if (again) again.focus({ preventScroll: true }); }
    $('nav').scrollTop = scroll;
  }

  /* entries opened to show what needs importing again: not remembered */
  const peek = new Set();
  /* beside the page where there is room for it, else at the top of the Laps tab */
  const wideNav = matchMedia('(min-width: 1120px)');
  function placeNav() {
    const home = $(wideNav.matches ? 'loaded' : 'panel-laps');
    if ($('nav').parentNode !== home) home.prepend($('nav'));
  }

  function revealSession(s) {
    chooseTab('laps');
    showGroup(s);
    $('sessions-card').open = true;
    fillLaps();
    const node = [...$('sessions').children].find((e) => e.getAttribute('data-session') === s.id);
    if (!node) return;
    node.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1600);
  }

  function resetView() { view.locked = false; view.a = view.b = view.turn = view.at = view.range = view.consist = view.fuel = null; view.pickedA = view.pickedB = view.pickedTurn = false; view.zoom = 'all'; }
  /* What was chosen for each track and car, for the next visit to it. Written only when the user chooses, never from the defaults
   * compute() falls back on, and what no longer exists is passed over when it is read */
  function saveView() {
    const v = { zoom: view.zoom };
    if (view.zoom === 'range') v.range = view.range;
    if (view.pickedA) v.a = view.a;
    if (view.pickedB) v.b = view.b;
    if (view.pickedTurn) v.turn = view.turn;
    prefs.views = Object.assign({}, prefs.views, { [prefs.group]: v });
    savePrefs();
  }
  function restoreView() {
    resetView();
    const v = (prefs.views || {})[prefs.group];
    if (!v) return;
    if (v.a) { view.a = v.a; view.pickedA = true; }
    if (v.b) { view.b = v.b; view.pickedB = true; }
    if (v.turn) { view.turn = v.turn; view.pickedTurn = true; }
    if (v.zoom) view.zoom = v.zoom;
    view.range = Array.isArray(v.range) ? v.range : null;
  }

  /* ticks or unticks laps by hand, one or many, and builds everything again once */
  function tickLaps(laps, on) {
    for (const l of laps) (prefs.overrides[l.session.id] || (prefs.overrides[l.session.id] = {}))[l.lap.key] = on;
    savePrefs();
    render();
  }
  const tickLap = (l, on) => tickLaps([l], on);
  const byHand = (l) => (prefs.overrides[l.session.id] || {})[l.lap.key] !== undefined;
  /* the laps of this track and car go back to ticking themselves; the choices for other laps stay */
  function tickDefaults() {
    for (const l of model.laps.filter(byHand)) {
      delete prefs.overrides[l.session.id][l.lap.key];
      if (!Object.keys(prefs.overrides[l.session.id]).length) delete prefs.overrides[l.session.id];
    }
    savePrefs();
    render();
  }
  /* a box for each type of lap there is: ticked when all of them are, mixed when some are. A lap with several flags is of each type */
  function renderTickBy() {
    const types = ['clean', ...FLAG_ORDER].map((type) => ({ type, laps: model.laps.filter((l) => (type === 'clean' ? !l.flags.length : l.flags.includes(type))) }))
      .filter((x) => x.laps.length);
    const row = $('tick-by'), at = document.activeElement, focused = row.contains(at) && (at.getAttribute('data-type') || at.id);
    row.hidden = !types.length;
    $('tick-types').replaceChildren(...types.map(({ type, laps }) => {
      const name = type === 'clean' ? 'Clean' : type, n = laps.filter((l) => l.selected).length;
      const box = h('input', { type: 'checkbox', 'data-type': type, 'aria-label': name + ', ' + n + ' of ' + laps.length + ' ticked', onchange: (e) => tickLaps(laps, e.target.checked) });
      box.checked = n === laps.length;
      box.indeterminate = n > 0 && n < laps.length;
      return h('label', {}, box, h('span', { class: type === 'clean' ? null : 'flag flag-' + type, text: name }), h('span', { text: String(laps.length) }));
    }));
    $('tick-defaults').disabled = !model.laps.some(byHand);
    if (!focused) return;
    const again = focused === 'tick-defaults' ? $(focused) : row.querySelector('[data-type="' + focused + '"]');
    (again && !again.disabled ? again : row.querySelector('input')).focus({ preventScroll: true });
  }
  async function removeSession(id, byKey) {
    const s = sessions.get(id);
    if (!s) return;
    const g = groupKey(s);
    const snap = { s, overrides: prefs.overrides[id], ref: prefs.refs[g], extras: (prefs.extras || {})[g], saved: (prefs.views || {})[g],
      guests: (prefs.guests || {})[g], videos: (prefs.videos || []).filter((v) => v.key.startsWith(id + '#')), group: prefs.group, view: Object.assign({}, view), open: $('sessions-card').open };
    if (snap.guests) prefs.guests = Object.assign({}, prefs.guests, { [g]: snap.guests.filter((x) => !x.startsWith(id + '#')) });
    sessions.delete(id);
    dataRev++;
    delete prefs.overrides[id];
    prefs.videos = (prefs.videos || []).filter((v) => !v.key.startsWith(id + '#'));
    videos.forget(id, snap.videos);
    await store.removeSession(id);
    render();
    savePrefs();
    offerUndo(snap);
    if (byKey) $('undo').focus({ preventScroll: true });
  }

  /* something that goes by itself after a while, which stands still while the pointer or the focus is on it */
  function lingering(box, gone) {
    const on = new Set();
    let timer = 0, left = 0, since = 0;
    const run = () => {
      clearTimeout(timer); timer = 0;
      if (left && !on.size) { since = Date.now(); timer = setTimeout(gone, left); }
    };
    const hold = (why, held) => {
      if (held && timer) left -= Date.now() - since;
      if (held) on.add(why); else on.delete(why);
      run();
    };
    box.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') hold('pointer', true); });
    box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hold('pointer', false); });
    box.addEventListener('focusin', () => hold('focus', true));
    box.addEventListener('focusout', (e) => { if (!box.contains(e.relatedTarget)) hold('focus', false); });
    return { start(ms) { left = ms; run(); }, stop() { left = 0; on.clear(); run(); } };
  }

  /* the last removal can be taken back for a while */
  const UNDO_MS = 20000, SUMMARY_MS = 10000;
  let removed = null, toastTimer = null, summaryTimer = null;
  function offerUndo(snap) {
    removed = snap;
    $('toast-box').hidden = false;
    $('toast-text').textContent = 'Removed ' + (snap.s.type || 'Session') + ', ' + when(snap.s.start) + '.';
    toastTimer.start(UNDO_MS);
  }
  function clearUndo() {
    removed = null; toastTimer.stop();
    videos.sweep(null);
    $('toast-box').hidden = true;
    $('toast-text').textContent = '';
  }
  async function undoRemove() {
    const u = removed;
    /* its videos stay open for it */
    if (u && !sessions.has(u.s.id)) prefs.videos = (prefs.videos || []).concat(u.videos);
    clearUndo();
    /* imported again meanwhile: the new copy stays */
    if (!u || sessions.has(u.s.id)) return;
    const id = u.s.id, g = groupKey(u.s);
    const put = (o, k, v) => { if (v === undefined) delete o[k]; else o[k] = v; };
    sessions.set(id, u.s);
    dataRev++;
    put(prefs.overrides, id, u.overrides);
    put(prefs.refs, g, u.ref);
    prefs.extras = Object.assign({}, prefs.extras); put(prefs.extras, g, u.extras);
    prefs.views = Object.assign({}, prefs.views); put(prefs.views, g, u.saved);
    prefs.guests = Object.assign({}, prefs.guests); put(prefs.guests, g, u.guests);
    prefs.group = u.group;
    Object.assign(view, u.view, { locked: false, at: null });
    reopen(u.s);
    await store.putSession(u.s);
    await savePrefs();
    render();
    $('sessions-card').open = u.open;
    fillLaps();
    const node = [...$('sessions').children].find((e) => e.getAttribute('data-session') === id);
    if (node) node.focus({ preventScroll: true });
  }

  function renderTraceControls() {
    for (const key of SHOW) $('show-' + key).checked = showing(key);
    const options = model.pool.map((l) => (l.partial ? partialOption : lapOption)(l));
    for (const [id, value] of [['lapA', view.a], ['lapB', view.b]]) {
      fillSelect($(id), options, value);
      const l = model.pool.find((x) => x.id === value);
      $(id).title = l && l.partial ? metres(l) : '';
    }
    const r = model.result;
    const items = [['all', 'Whole lap'], section() ? ['range', 'Section ' + stretch(view.range)] : ['custom', 'Custom section…']];
    if (r) r.segments.forEach((s, i) => items.push(['seg:' + i, s.shown, 'Segments']));
    if (r) r.turns.forEach((t) => items.push(['turn:' + t.name, t.label, model.profile ? 'Corners' : 'Detected corners']));
    if (!items.some((x) => x[0] === view.zoom)) view.zoom = 'all';
    fillSelect($('zoom'), items, view.zoom);
    $('mapColor').value = prefs.mapColor;
    $('reset-zoom').disabled = view.zoom === 'all';
    renderStrip();
  }

  function zoomRange() {
    const L = model.L, r = model.result;
    if (view.zoom === 'range' && view.range) return view.range;
    const [kind, key] = view.zoom.split(':');
    if (kind === 'seg' && r) { const s = r.segments[+key]; if (s) return [s.start, s.end]; }
    if (kind === 'turn' && r) {
      const t = r.turns.find((x) => x.name === key);
      if (t) return turnRange(t);
    }
    return [0, L];
  }
  const turnRange = (t) => [Math.max(0, Math.min(t.bw ? t.bw[0] : t.win[0], t.win[0])), Math.min(model.L, Math.max(t.exit, t.win[1]))];

  /* ---------- a section picked by hand ---------- */
  const MIN_SECTION = 30;
  const section = () => (model && view.zoom === 'range' && view.range ? view.range : null);
  const stretch = ([a, b]) => Math.round(a) + '–' + Math.round(b) + ' m';
  /* the corners in the order their apexes come round the lap */
  const apexes = () => (model.result ? model.result.turns.map((t) => ({ t, at: ((t.apexLap % model.L) + model.L) % model.L })).sort((p, q) => p.at - q.at) : []);
  /* what choosing a custom section starts from: the stretch zoomed to; for the whole lap the selected corner's, else the middle fifth */
  function customRange() {
    const L = model.L, t = view.zoom === 'all' && model.result && model.result.turns.find((x) => x.name === view.turn);
    let [a, b] = t ? turnRange(t) : view.zoom === 'all' ? [0.4 * L, 0.6 * L] : zoomRange();
    a = Math.max(0, Math.round(a)); b = Math.min(L, Math.round(b));
    if (b - a < MIN_SECTION) { a = Math.max(0, Math.min(a, Math.floor(L) - MIN_SECTION)); b = a + MIN_SECTION; }
    return [a, b];
  }
  /* the section with one end, or all of it, moved by some metres, as far as the lap and the other end allow */
  function movedSection([a, b], part, by) {
    const L = model.L, within = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    if (part === 'start') return [within(Math.round(a + by), 0, b - MIN_SECTION), b];
    if (part === 'end') return [a, within(Math.round(b + by), a + MIN_SECTION, L)];
    const d = within(Math.round(by), -a, L - b);
    return [a + d, b + d];
  }

  /* The section strip: the whole lap as a bar with the section filled and a handle at each end. It is part of the page, so a
   * handle keeps the focus when the traces are drawn again. While the section is being moved only the strip changes: the zoom
   * follows on letting go, or a moment after the last key */
  let draft = null, draftTimer = 0;
  function renderStrip() {
    clearTimeout(draftTimer); draft = null;
    const sec = section();
    $('section-strip').hidden = !sec;
    if (!sec) return;
    showStrip(sec);
    stripMarks();
  }
  function showStrip([a, b]) {
    const L = model.L, pct = (v) => 100 * v / L + '%', turns = apexes();
    $('strip-fill').style.left = pct(a);
    $('strip-fill').style.width = pct(b - a);
    for (const [id, at, min, max] of [['strip-start', a, 0, b - MIN_SECTION], ['strip-end', b, a + MIN_SECTION, L]]) {
      const el = $(id), next = turns.find((x) => x.at >= at), last = turns[turns.length - 1];
      el.style.left = pct(at);
      el.setAttribute('aria-valuemin', Math.round(min));
      el.setAttribute('aria-valuemax', Math.round(max));
      el.setAttribute('aria-valuenow', Math.round(at));
      el.setAttribute('aria-valuetext', Math.round(at) + ' m' + (next ? ', before ' + next.t.label : last ? ', after ' + last.t.label : ''));
    }
    const inside = turns.filter((x) => x.at >= a && x.at <= b).map((x) => x.t.label);
    $('section-text').textContent = stretch([a, b]) + ' · ' + (Math.round(b) - Math.round(a)) + ' m' + (model.result ? ' · ' + (inside.length ? inside.join(', ') : 'no corners') : '');
  }
  /* corner numbers over the bar, in as many rows as they need at its width */
  function stripMarks() {
    const box = $('strip-marks'), w = $('strip-bar').clientWidth;
    box.replaceChildren();
    if (!w || !section()) return;
    const turns = apexes(), short = turns.length > 8, ends = [];
    for (const { t, at } of turns) {
      const text = short ? t.label.replace(/^[TC](?=\d+$)/, '') : t.label, c = at / model.L * w, half = text.length * 3.5 + 2;
      let row = 0; while (ends[row] !== undefined && c - half < ends[row]) row++;
      ends[row] = c + half;
      const mark = h('span', { text });
      mark.style.left = 100 * at / model.L + '%'; mark.style.top = row * 13 + 'px';
      box.append(mark);
    }
    box.style.height = ends.length * 13 + 'px';
  }
  function commitSection() {
    clearTimeout(draftTimer);
    const to = draft, sec = section();
    draft = null;
    if (!sec) return;
    if (to && (to[0] !== sec[0] || to[1] !== sec[1])) setZoom('range', to); else showStrip(sec);
  }
  /* a step at a time, by key or button: the zoom waits for the last of a run of them */
  function nudge(part, by) {
    draft = movedSection(draft || view.range, part, by);
    showStrip(draft);
    clearTimeout(draftTimer);
    draftTimer = setTimeout(commitSection, 250);
  }
  function wireStrip() {
    for (const [id, part] of [['strip-start', 'start'], ['strip-end', 'end'], ['strip-fill', 'fill']]) {
      const el = $(id);
      el.onpointerdown = (e) => {
        if (e.button !== 0 || !section()) return;
        e.preventDefault();
        clearTimeout(draftTimer);
        const from = draft || view.range, x0 = e.clientX, width = $('strip-bar').clientWidth;
        el.setPointerCapture(e.pointerId);
        if (part !== 'fill') el.focus({ preventScroll: true });
        const end = (keep) => { el.onpointermove = el.onpointerup = el.onpointercancel = null; if (!keep) draft = null; commitSection(); };
        el.onpointermove = (m) => { if (m.pointerId !== e.pointerId) return; draft = movedSection(from, part, (m.clientX - x0) * model.L / width); showStrip(draft); };
        el.onpointerup = () => end(true);
        el.onpointercancel = () => end(false);
      };
      if (part === 'fill') continue;
      el.onkeydown = (e) => {
        const step = e.shiftKey ? 25 : 1;
        const by = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step, PageDown: -25, PageUp: 25, Home: -Infinity, End: Infinity }[e.key];
        if (by === undefined || !section()) return;
        e.preventDefault();
        nudge(part, by);
      };
    }
    for (const b of document.querySelectorAll('[data-step]')) b.onclick = () => { if (section()) nudge(b.dataset.step, +b.dataset.by); };
    new ResizeObserver(stripMarks).observe($('strip-bar'));
  }

  /* a lap's figures for the section, or null if it doesn't cover all of it */
  function sectionOf(l, [a, b]) {
    const m = A.sectionMetrics(l.prep, a, b, model.first.fs);
    return m && Object.assign(m, A.sectionGrip(l.prep, a, b, null, gripOf(l).lap));
  }
  /* the one way to zoom, and to choose a corner, which is a zoom to it */
  function setZoom(z, range) {
    const was = view.turn, from = view.zoom;
    view.zoom = z; view.range = range || null; if (!view.locked) view.at = null;
    if (model.result) turnFor(z);
    saveView();
    /* another corner or segment brings its own quickest laps */
    if (z !== from && /^(turn:|seg:)/.test(z) && quickestHere(z)) return render();
    renderTraceControls();
    drawTraces();
    renderPair();
    /* the corners tab shows the section while there is one */
    /* and the segment while zoomed to one */
    if (model.result && (view.turn !== was || /^(turn:|seg:|range)/.test(z) || /^(seg:|range)/.test(from))) renderCorners();
  }
  const selectCorner = (name) => setZoom('turn:' + name);
  /* the corner that goes with a zoom: the one zoomed to, or, in a segment without the one selected, its slowest braked corner, else its first */
  function turnFor(z) {
    const [kind, key] = z.split(':'), r = model.result, L = model.L;
    if (kind === 'turn') { view.turn = key; view.pickedTurn = true; }
    const seg = kind === 'seg' && r.segments[+key];
    if (!seg) return;
    const at = (t) => ((t.apexLap % L) + L) % L;
    const inside = r.turns.filter((t) => at(t) >= seg.start && at(t) < seg.end).sort((a, b) => at(a) - at(b));
    if (!inside.length || inside.some((t) => t.name === view.turn)) return;
    view.turn = (inside.filter((t) => t.bw).sort((a, b) => a.refMin - b.refMin)[0] || inside[0]).name;
    view.pickedTurn = true;
  }

  /* ---------- the quickest through a stretch ---------- */
  /* what a zoom is to: a corner between its gates, a segment or a section. Null for the whole lap */
  function stretchAt(z) {
    const r = model.result, [kind, key] = z.split(':');
    if (!r) return null;
    if (kind === 'turn') { const t = r.turns.find((x) => x.name === key); return t && t.gate ? { kind, t, sec: t.gate, name: t.label } : null; }
    if (kind === 'seg') { const s = r.segments[+key]; return s ? { kind, i: +key, sec: [s.start, s.end], name: s.shown } : null; }
    return kind === 'range' && view.range ? { kind, sec: view.range, name: 'this section' } : null;
  }
  /* a lap's time through it, and on request its speeds: the figures shown elsewhere for the same lap */
  function passOf(l, st) {
    const fs = model.first.fs, m = l.selected ? model.result.perLap[l.id] : null, P = prepOf(l);
    if (st.kind === 'turn') return { l, time: m ? m.times[st.t.name] : A.cornerTime(P, st.t.gate), speeds: () => (m ? m.turns[st.t.name] : A.turnMetrics(P, st.t, fs)) };
    const figures = () => A.sectionMetrics(P, st.sec[0], st.sec[1], fs);
    if (st.kind === 'seg') return { l, time: m ? m.segments[st.i].time : P.time(st.sec[1]) - P.time(st.sec[0]), speeds: figures };
    const v = figures();
    return { l, time: v ? v.time : null, speeds: () => v };
  }
  /* every lap that may be listed, quickest first */
  function passes(st) {
    const laps = model.laps.map((l) => ({ l, lap: l.lap, session: l.session, ticked: l.selected }));
    return A.cleanLaps(laps, st.sec[0], st.sec[1], model.L, model.wet).map((x) => passOf(x.l, st))
      .filter((x) => Number.isFinite(x.time)).sort((p, q) => p.time - q.time || p.l.time - q.l.time);
  }
  const LISTED = 5;
  /* the list on the Compare tab: null where there is none */
  function quickThrough() {
    const st = stretchAt(view.zoom), all = st ? passes(st) : [];
    return all.length ? { st, rows: all.slice(0, LISTED).map((x) => Object.assign(x, { m: x.speeds() })) } : null;
  }
  const ordinal = (n) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  /* why a lap in the list isn't ticked, by hand or by its weightiest flag */
  const WHY = { reset: 'reset on this lap', pit: 'pit lap', stop: 'stopped on this lap', slow: 'slow lap' };
  function whyUnticked(l) {
    if ((prefs.overrides[l.session.id] || {})[l.lap.key] === false) return 'unticked by you';
    const flag = FLAG_ORDER.find((x) => l.flags.includes(x)), turns = model.result.turns;
    const near = (d) => { const i = A.cornerAfter(d, turns, model.L); return i < 0 ? Math.round(d) + ' m' : turns[i].label; };
    /* where it stopped tells whether being quick here is what led to it */
    if (flag === 'stop') {
      const { s, n0, n1 } = l.lap, i = s.speed.findIndex((v, j) => j >= n0 && j <= n1 && v * 3.6 < 20);
      if (i >= 0) return 'unticked: stopped at ' + near(s.d[i]);
    }
    if (flag !== 'incident') return 'unticked: ' + (WHY[flag] || flag);
    const at = [...new Set(l.incidents.map((x) => near(x.d)))];
    return 'unticked: incident' + (at.length > 1 ? 's' : '') + ' at ' + at.join(', ');
  }
  /* puts a lap from the list on the traces: as A, as B, or as one more, which pressed again takes it off */
  function useLap(l, where) {
    if (where !== '+') {
      if (view[where] === l.id) return;
      admit(l);
      view[where] = l.id; view.pickedA = view.pickedB = true;
      if (!view.locked) view.at = null;
      saveView();
      render();
      return;
    }
    const list = slots().slice(), at = list.indexOf(l.id);
    if (at >= 0 && taken(l.id)) { list[at] = null; setSlots(list); return; }
    /* it may be waiting in a place of its own since it was unticked */
    const free = at >= 0 ? at : list.findIndex((x) => !taken(x));
    if (free < 0) return;
    admit(l);
    list[free] = l.id;
    setSlots(list, !l.selected);
  }
  function renderThrough() {
    const box = $('through'), table = $('through-table');
    const focused = box.contains(document.activeElement) && document.activeElement.getAttribute('data-use');
    box.hidden = !through;
    if (!through) { table.replaceChildren(); return; }
    box.open = prefs.throughOpen !== false;
    const { st, rows } = through, best = rows[0].time, kv = speedFactor();
    $('through-title').textContent = 'Quickest through ' + st.name + ' · ' + rows[0].l.name + ', ' + best.toFixed(3) + ' s';
    /* a lap's place among all the laps of this condition; one iRacing didn't accept, or with a reset, has no time to rank */
    const timed = model.own.filter((x) => !x.lap.flags.invalid && !x.lap.flags.reset);
    const place = (l) => (timed.includes(l) ? ' · ' + ordinal(1 + timed.filter((x) => x.time < l.time).length) : '');
    const list = slots(), full = list.every(taken);
    const use = (l, where, text, label, on, off) => h('button', { type: 'button', 'data-use': where + '|' + l.id, 'aria-label': label, 'aria-pressed': String(on), disabled: off, text, onclick: () => useLap(l, where) });
    const speed = (v) => num(v === null || v === undefined ? null : v * kv, 1);
    table.replaceChildren(
      h('thead', null, h('tr', null, headCell(null, 'Lap'), headCell(null, 'Time (s)'), headCell(null, 'Gap (s)'), headCell(null, 'Lap time'),
        headCell(null, 'Min speed (' + speedUnit() + ')', { class: 'extra-col' }), headCell(null, 'Exit speed (' + speedUnit() + ')', { class: 'extra-col' }), h('th', { scope: 'col', class: 'use-head', text: 'On the traces' }))),
      h('tbody', null, ...rows.map(({ l, time, m }) => {
        const why = l.selected ? null : whyUnticked(l), at = list.indexOf(l.id), a = view.a === l.id, b = view.b === l.id, extra = !a && !b && at >= 0 && taken(l.id);
        return h('tr', null,
          h('th', { scope: 'row' }, h('span', { class: 'through-name', text: l.name }), why && h('span', { class: 'unticked', title: why + (l.flags.length ? ' · flags: ' + l.flags.join(', ') : ''), text: why })),
          h('td', { class: 'through-time', text: time.toFixed(3) }), h('td', { class: 'through-gap', text: signed(time - best, 3) }),
          h('td', { class: 'through-lap', text: lapTime(l.time) + place(l) }),
          h('td', { class: 'extra-col through-min', 'data-label': 'Min ', text: speed(m && m.min_speed_kmh) }), h('td', { class: 'extra-col through-exit', 'data-label': 'Exit ', text: speed(m && m.exit_speed_kmh) }),
          h('td', { class: 'through-use' },
            use(l, 'a', 'A', 'Use ' + l.name + ' as lap A', a, false), use(l, 'b', 'B', 'Use ' + l.name + ' as lap B', b, false),
            use(l, '+', extra ? LETTERS[at + 2] : '+', 'Add ' + l.name + ' to the traces', extra, !extra && (a || b || full))));
      })));
    $('through-note').textContent = rows.some((x) => !x.l.selected) ? 'Unticked laps are here because they were clean through this stretch. Using one here doesn’t tick it. One that went wrong soon after may have been carrying too much speed.' : '';
    if (focused) { const again = [...table.querySelectorAll('[data-use]')].find((e) => e.getAttribute('data-use') === focused); if (again) again.focus({ preventScroll: true }); }
  }
  /* on the Corners tab: an unticked clean lap that was quicker than every ticked one */
  function renderQuicker() {
    const box = $('corner-unticked');
    /* laps are prepared only for what is on show */
    const z = /^(seg:|range)/.test(view.zoom) ? view.zoom : 'turn:' + view.turn, st = tab === 'corners' ? stretchAt(z) : null;
    const other = st && passes(st).find((x) => !x.l.selected);
    const quicker = other && model.byTime.every((l) => { const time = passOf(l, st).time; return !Number.isFinite(time) || other.time < time - 0.0005; });
    keepGo(box, () => box.replaceChildren(...(quicker ? [goButton('quicker', other.l.name, () => goTo('compare', z, view.range)), ', unticked, was quicker here: ' + other.time.toFixed(3) + ' s.'] : [])));
  }

  const COLORS = ['var(--s0)', 'var(--s1)', 'var(--c2)', 'var(--c3)', 'var(--c4)'];
  /* laps beyond A and B are dashed, so they can be told apart without colour; each keeps its letter while it stays */
  const DASH = [null, null, '8 3', '2 2', '9 3 2 3'], LETTERS = 'ABCDE';
  const slots = () => (prefs.extras && prefs.extras[prefs.group]) || [null, null, null];
  /* guests: whether one is being admitted. With any, who is in the model can change, so all of it is built again */
  function setSlots(list, guests) {
    keepSlots(list);
    if (guests || model.guests.length) render(); else drawTraces();
  }
  function keepSlots(list) {
    prefs.extras = Object.assign({}, prefs.extras, { [prefs.group]: list });
    savePrefs();
  }
  /* the laps on the traces as {l, k}: A, B, then whichever extras are on offer and not already A or B */
  function compared() {
    const out = [view.a, view.b].map((id, k) => ({ l: lapById(id), k }));
    slots().forEach((id, j) => { const l = id && id !== view.a && id !== view.b && lapById(id); if (l) out.push({ l, k: j + 2 }); });
    return out;
  }
  /* extras that no longer exist are forgotten; unticked ones only wait */
  function pruneSlots() {
    const have = new Set(model.laps.concat(model.partials).map((l) => l.id)), now = slots();
    if (now.some((id) => id && !have.has(id))) { prefs.extras = Object.assign({}, prefs.extras, { [prefs.group]: now.map((id) => (have.has(id) ? id : null)) }); savePrefs(); }
  }
  function addSlot(id) {
    const list = slots().slice(), free = list.findIndex((x) => !x || !model.pool.some((l) => l.id === x));
    if (free >= 0 && id) { list[free] = id; setSlots(list); }
  }
  const taken = (id) => !!id && model.pool.some((l) => l.id === id);
  /* the quickest laps not on the traces, as many as there is room for: of the list of those quickest through the stretch
   * zoomed to, while there is one, else of the ticked laps */
  function quickestLeft(from = through ? through.rows.map((x) => x.l) : model.byTime || [], list = slots()) {
    const on = new Set([view.a, view.b, ...list.filter(taken)]);
    return from.filter((l) => !on.has(l.id)).slice(0, list.filter((id) => !taken(id)).length);
  }
  function addQuickest() {
    const add = quickestLeft(), guests = add.some((l) => !l.selected);
    add.forEach(admit);
    setSlots(slots().map((id) => (taken(id) ? id : add.length ? add.shift().id : null)), guests);
  }
  /* the extras become what Clear and then Add 3 quickest here would give at this zoom. Worked out afresh, as the traces and
   * their list may be hidden and out of date. True if who is a guest changes, so that all of the model has to be built again */
  function quickestHere(z) {
    const st = stretchAt(z), all = st ? passes(st) : [];
    if (!all.length) return false;
    const add = quickestLeft(all.slice(0, LISTED).map((x) => x.l), [null, null, null]);
    const on = new Set([view.a, view.b, ...add.map((l) => l.id)]);
    const guests = add.some((l) => !l.selected && !l.guest) || model.guests.some((l) => !on.has(l.id));
    add.forEach(admit);
    keepSlots([0, 1, 2].map((j) => (add[j] ? add[j].id : null)));
    return guests;
  }
  function renderExtras() {
    const list = slots(), onTraces = new Set([view.a, view.b, ...list]);
    const options = model.pool.map((l) => (l.partial ? partialOption : lapOption)(l)).filter((o) => !onTraces.has(o[0]));
    const full = list.every(taken);
    fillSelect($('add-lap'), [['', full ? 'Five laps shown' : 'Choose a lap…'], ...options], '');
    $('add-lap').disabled = full || !options.length;
    const add = quickestLeft().length;
    $('quickest').textContent = 'Add ' + (add || 3) + ' quickest' + (through ? ' here' : '');
    $('quickest').title = through ? 'Adds the quickest in the list below not already on the traces, up to three' : 'Adds the quickest ticked laps not already on the traces, up to three';
    $('quickest').disabled = !add;
    const chips = list.map((id, j) => {
      const l = id && model.pool.find((x) => x.id === id);
      if (!l) return null;
      const k = j + 2, same = id === view.a ? ' (same as lap A)' : id === view.b ? ' (same as lap B)' : '';
      return h('li', { class: 'chip' }, lineKey(k), h('b', { text: LETTERS[k] }), h('span', { text: l.name + (l.guest ? ' · unticked' : '') + same }),
        h('button', { type: 'button', 'data-slot': j, 'aria-label': 'Remove lap ' + LETTERS[k] + ', ' + l.name, text: '×', onclick: () => { const next = slots().slice(); next[j] = null; setSlots(next); $('add-lap').focus(); } }));
    }).filter(Boolean);
    $('lap-chips').replaceChildren(...chips);
    $('clear-laps').disabled = !chips.length;
  }
  /* a short sample of a lap's line */
  function lineKey(k) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    el.setAttribute('class', 'line-key'); el.setAttribute('width', 22); el.setAttribute('height', 8); el.setAttribute('aria-hidden', 'true');
    line.setAttribute('x1', 0); line.setAttribute('x2', 22); line.setAttribute('y1', 4); line.setAttribute('y2', 4);
    line.style.stroke = COLORS[k]; if (DASH[k]) line.style.strokeDasharray = DASH[k];
    el.append(line);
    return el;
  }
  const gearText = (v) => (Number.isNaN(v) ? '—' : v < 0 ? 'R' : v === 0 ? 'N' : String(v));
  /* readout with a row per lap: columns [heading, value(set, i)] that the panels shown ask for. per: also each lap's gap and line */
  function lapColumns(sets, per, chosen) {
    const cols = [], P = sets[0].l.prep;
    const grid = (key, dp, scale) => (s, i) => num(s.l.prep.grid[key] ? s.l.prep.grid[key][i] * (scale || 1) : null, dp);
    if (per) cols.push(['Δ s', (s, i) => (s.k ? (Number.isNaN(s.delta(i)) ? '—' : signed(s.delta(i), 2)) : '')]);
    cols.push([speedUnit() === 'mph' ? 'mph' : 'km/h', grid('speed', 0, speedFactor())], ['Thr', grid('thr', 0)], ['Brk', grid('brk', 0)]);
    if (chosen('gear') && P.grid.gearStep) cols.push(['Gear', (s, i) => (s.l.prep.grid.gearStep ? gearText(s.l.prep.grid.gearStep[i]) : '—')]);
    if (chosen('steer') && P.grid.steer) cols.push(['Str°', grid('steer', 0)]);
    const g = (key, dp) => (s, i) => num(s.g && s.g[key] ? s.g[key][i] : null, dp);
    if (chosen('g') && sets.some((s) => s.g)) cols.push(['Lat', g('lat', 1)], ['Lon', g('lon', 1)]);
    if (chosen('grip') && sets.some((s) => s.g && s.g.use)) cols.push(['Grip', g('use', 0)]);
    if (per && chosen('line') && sets[0].off) cols.push(['Line', (s, i) => (s.k ? (!s.off || Number.isNaN(s.off[i]) ? '—' : signed(s.off[i], 1)) : '')]);
    return cols;
  }
  /* the shift that puts each set's positions in lap A's frame and its line offset from A; null where that can't be known */
  function placeSets(sets) {
    const A0 = sets[0].l;
    for (const s of sets) {
      s.shift = !A0.session.hasLatLon || !s.l.session.hasLatLon ? null : s.k ? A.originShift(s.l.session, A0.session) : { x: 0, y: 0 };
      s.off = s.shift ? A.lineOffset(A0.prep, s.l.prep, s.shift) : null;
    }
  }



  /* ---------- map colouring ---------- */
  const mix = (a, pct, b) => 'color-mix(in srgb, var(' + a + ') ' + Math.round(pct) + '%, var(' + b + '))';
  const swatch = (color, cls) => { const i = h('i', { class: cls }); i.style.background = color; return i; };
  const item = (color, text, cls) => h('span', null, swatch(color, cls), text);
  /* a colour key for every grid point, the keys in drawing order, and the legend; null draws the plain map */
  function mapPaint(a, b, legend) {
    const mode = prefs.mapColor;
    if (mode === 'time') {
      if (a.id === b.id) { legend.append(h('span', { text: 'A and B are the same lap, so there is no time difference to colour.' })); return null; }
      const rate = A.gainRate(a.prep, b.prep);
      const sorted = Array.from(rate, Math.abs).filter(Number.isFinite).sort((x, y) => x - y);
      /* the floor keeps two near-identical laps from lighting up */
      const max = Math.max(0.1, sorted[Math.floor(0.95 * (sorted.length - 1))] || 0);
      /* levels -4..4; positive: A gaining */
      const level = Array.from(rate, (v) => Math.max(-4, Math.min(4, Math.round(v / max * 4))));
      const color = (n) => (n ? mix(n > 0 ? '--s0' : '--s1', Math.abs(n) * 25, '--axis') : 'var(--axis)');
      const ramp = h('span', { class: 'ramp', 'aria-hidden': 'true' }, ...[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((n) => swatch(color(n))));
      legend.append(h('span', { class: 'scale' }, 'B gaining', ramp, 'A gaining'), h('span', { text: 'Full colour at ' + max.toFixed(2) + ' s per 100 m or more.' }));
      return { key: (i) => (Number.isNaN(rate[i]) ? 'none' : level[i]), order: [0, -1, 1, -2, 2, -3, 3, -4, 4], color };
    }
    const lap = mode.endsWith('A') ? a : b, g = lap.prep.grid, which = mode.endsWith('A') ? 'A' : 'B';
    if (mode.startsWith('speed')) {
      const [lo, hi] = d3.extent(g.speed), span = hi - lo || 1, kv = speedFactor();
      const color = (n) => mix('--seq1', n * 12.5, '--seq0');
      legend.append(h('span', { text: 'Lap ' + which + ' speed:' }), h('span', { class: 'scale' }, String(Math.round(lo * kv)),
        h('span', { class: 'ramp', 'aria-hidden': 'true' }, ...d3.range(9).map((n) => swatch(color(n)))), Math.round(hi * kv) + ' ' + speedUnit()));
      return { key: (i) => (Number.isNaN(g.speed[i]) ? 'none' : Math.round((g.speed[i] - lo) / span * 8)), order: d3.range(9), color };
    }
    if (mode.startsWith('pedals')) {
      const color = (k) => ({ brake: 'var(--bad)', thr: 'var(--ok)', mid: 'var(--axis)' }[k]);
      legend.append(h('span', { text: 'Lap ' + which + ':' }), item(color('brake'), 'brake over 5% (thicker)', 'brake'), item(color('thr'), 'throttle 95% or more'), item(color('mid'), 'neither'));
      return { key: (i) => (Number.isNaN(g.brk[i]) ? 'none' : g.brk[i] > 5 ? 'brake' : g.thr[i] >= 95 ? 'thr' : 'mid'), order: ['mid', 'thr', 'brake'], color };
    }
    return null;
  }

  /* ---------- track edges: from every lap of this track, whatever the car, ticked or not ---------- */
  let dataRev = 0, edgeKey = '', edgeData = null;
  function trackEdges() {
    const ref = [model.ref, ...model.selected].find((l) => l.session.hasLatLon);
    if (!ref) return null;
    const key = [ref.id, model.L, dataRev].join('|');
    if (key === edgeKey) return edgeData;
    edgeKey = key;
    const tk = trackKey(model.first), sources = [];
    for (const s of sessions.values()) {
      const shift = trackKey(s) === tk && s.hasLatLon && A.originShift(s, ref.session);
      if (shift) for (const l of [...s.laps, ...(s.partials || [])]) sources.push({ s: l.s, n0: l.n0, n1: l.n1, shift });
    }
    const E = A.trackEdges(ref.prep, sources);
    return (edgeData = { E, session: ref.session, frame: E && A.lineFrame(ref.prep) });
  }
  /* the two edges as points in a session's coordinates; null if there is nothing to draw there */
  function edgePoints(edges, session) {
    const back = edges && edges.E && A.originShift(session, edges.session);
    if (!back) return null;
    const f = edges.frame;
    return [edges.E.left, edges.E.right].map((v) => [0, 1].map((axis) => v.map((o, i) => {
      const j = i % f.n;
      return (axis ? f.y[j] + o * f.ny[j] - back.y : f.x[j] + o * f.nx[j] - back.x);
    })));
  }
  /* why there are no edges to draw, else nothing */
  function edgeGap(edges) {
    if (!edges || !edges.E) return 'No track edges: ' + (model.list.some(stale) ? 'some of these sessions were imported by an older version of the app. Import the files again to see them.'
      : 'these recordings don’t hold the surface under the car.');
    return edges.E.coverage.left || edges.E.coverage.right ? '' : 'No track edges yet: no lap has touched a painted line or kerb.';
  }
  function edgeHelp(edges) {
    return (edges.E.coverage.left || edges.E.coverage.right ? ' The plain bands are track edges; a gap means no lap has touched the edge there.' : '')
      + ' To fill gaps, drive one slow lap with the middle of the car over the left white line and one over the right, and import it.';
  }

  /* ---------- the enlarged map ---------- */
  function enlarge(from) {
    videos.pause();
    const all = compared(), A0 = all[0].l, B0 = all[1].l, P = A0.prep, Q = B0.prep, r = model.result, L = model.L;
    placeSets(all);
    if (!all[1].shift) return;
    const sets = all.filter((s) => s.shift), extra = sets.length > 2;
    const offset = sets[1].off, edges = trackEdges(), kv = speedFactor();
    const laps = sets.map(({ l, k, shift }) => ({ color: COLORS[k], dash: DASH[k], letter: LETTERS[k], main: k < 2, x: l.prep.grid.x.map((v) => v + shift.x), y: l.prep.grid.y.map((v) => v + shift.y),
      brakes: k > 1 ? [] : A.brakeOnsets(l.prep, l.session.fs, l.partial ? l.lap.from : 0, l.partial ? l.lap.to : L).map((d) => Math.round(d)) }));
    /* each lap's distance from the edges, measured square to the line the edges were built on */
    const sides = sets.map(({ l }, j) => {
      const q = laps[j], to = edges && edges.E && A.originShift(A0.session, edges.session);
      return (i) => {
        const p = to && !Number.isNaN(q.x[i]) && A.locate(edges.frame, q.x[i] + to.x, q.y[i] + to.y, i);
        if (!p) return [null, null];
        const n = Math.round(p[0]) % edges.frame.n;
        return [edges.E.left[n] - p[1], p[1] - edges.E.right[n]];
      };
    });
    for (const s of sets) {
      const R = s.l.prep;
      let j = 0;
      while (j < P.D.length - 1 && Number.isNaN(R.grid.t[j] - P.grid.t[j])) j++;
      const from = [A0, s.l].every((l) => !l.partial || l.lap.from === 0) || !model.bare ? 0 : R.grid.t[j] - P.grid.t[j];
      const counted = model.bare || [A0, s.l].every((l) => !l.partial || l.lap.from === 0);
      s.delta = (i) => (counted ? R.grid.t[i] - P.grid.t[i] - from : NaN);
      s.g = gripOf(s.l).lap;
      s.slip = showing('slip') ? slipsOf(s.l.lap) : null;
    }
    const marked = sets.slice(0, 2).some((s) => s.slip);
    laps.forEach((q, j) => {
      q.slips = j > 1 ? [] : (sets[j].slip || []).map((e) => ({ from: e.from, to: e.to, at: e.at, kind: e.kind.replace(' ', '-'), letter: SLIPS[e.kind][0], color: SLIPS[e.kind][1], title: LETTERS[sets[j].k] + ': ' + slipText(e) }));
    });
    const fromLine = [A0, B0].every((l) => !l.partial || l.lap.from === 0);
    /* with no complete lap anywhere the gap starts, as on the traces, at the first metre both cover */
    let k0 = 0;
    while (k0 < P.D.length - 1 && Number.isNaN(Q.grid.t[k0] - P.grid.t[k0])) k0++;
    const since = !fromLine && model.bare ? k0 : null, base = since === null ? 0 : Q.grid.t[k0] - P.grid.t[k0];
    /* 2 m either side: the slider moves a metre at a time and events can be shorter */
    const read = (i) => Object.assign(readAt(i), { events: slipsAt(sets.slice(0, 2), P.D[i], 2) });
    const readAt = (i) => {
      if (extra) {
        const cols = lapColumns(sets, true, () => true);
        if (edges && edges.E) cols.push(['L m', (s, n) => num(sides[sets.indexOf(s)](n)[0], 1)], ['R m', (s, n) => num(sides[sets.indexOf(s)](n)[1], 1)]);
        return { head: Math.round(P.D[i]) + ' m' + (since === null ? '' : ' · gaps from ' + Math.round(P.D[since]) + ' m'), header: ['', ...cols.map((c) => c[0])],
          rows: sets.map((s) => [LETTERS[s.k], ...cols.map((c) => c[1](s, i))]), keys: sets.map((s) => [COLORS[s.k], !!DASH[s.k]]) };
      }
      const both = [P, Q], cell = (key, dp, scale) => both.map((p) => num(p.grid[key][i] * scale, dp));
      const gear = () => both.map((p) => { const v = p.grid.gearStep[i]; return Number.isNaN(v) ? '—' : v < 0 ? 'R' : v === 0 ? 'N' : String(v); });
      const rows = [[speedUnit(), ...cell('speed', 1, kv)], ['Throttle %', ...cell('thr', 0, 1)], ['Brake %', ...cell('brk', 0, 1)]];
      if (P.grid.gearStep && Q.grid.gearStep) rows.push(['Gear', ...gear()]);
      if (P.grid.steer && Q.grid.steer) rows.push(['Steer °', ...cell('steer', 0, 1)]);
      rows.push(...gRows(sets.map((s) => s.g), i, true, true).map(([name, cells]) => [name, ...cells]));
      const e = sides.map((f) => f(i));
      if (edges && edges.E) rows.push(['Left edge m', ...e.map((v) => num(v[0], 1))], ['Right edge m', ...e.map((v) => num(v[1], 1))]);
      const delta = Q.grid.t[i] - P.grid.t[i] - base;
      return { head: Math.round(P.D[i]) + ' m · delta ' + ((fromLine || since !== null) && !Number.isNaN(delta) ? signed(delta, 2) + ' s' + (since === null ? '' : ' from ' + Math.round(P.D[since]) + ' m') : '—') + ' · line B − A ' + (Number.isNaN(offset[i]) ? '—' : signed(offset[i], 1) + ' m'), rows };
    };
    const [x0, x1] = zoomRange();
    const corners = (r ? r.turns : []).map((t) => ({ label: t.label, dir: t.dir, at: Math.round(((t.apexLap % L) + L) % L),
      range: [Math.max(0, Math.min(t.bw ? t.bw[0] : t.win[0], t.win[0])), Math.min(L, Math.max(t.exit, t.win[1]))] })).sort((a, b) => a.at - b.at);
    let mid = view.at !== null && view.at >= x0 && view.at <= x1 ? view.at : Math.round((x0 + x1) / 2);
    /* the whole lap starts at the line, or where the data does */
    if (view.zoom === 'all' && view.at === null) mid = Math.max(0, laps[0].x.findIndex((v, i) => !Number.isNaN(v) || !Number.isNaN(laps[1].x[i])));
    window.MapView.show({ laps, slipLegend: marked ? slipLegend(sets.slice(0, 2).every((s) => noUnder(s.l))) : null, edges: edgePoints(edges, A0.session), corners, n: P.D.length, range: [x0, x1], at: mid, names: sets.map((s) => s.l.name), read,
      done: (i) => {
        if (i !== null) view.at = i;
        drawTraces();
        const opener = $('traces').querySelector('.map-enlarge[data-from="' + from + '"]');
        if (opener) opener.focus({ preventScroll: true });
      } });
  }
  const enlargeButton = (from) => h('button', { type: 'button', class: 'map-enlarge', 'data-from': from, text: 'Enlarge', 'aria-label': 'Enlarge the racing lines', onclick: () => enlarge(from) });

  /* ---------- the two racing lines over the zoomed range, equal scale both ways, north up ---------- */
  function drawLineMap(box, sets, edges, i0, i1, W, maxH) {
    const ids = d3.range(i0, i1 + 1), extra = sets.length > 2;
    const laps = sets.map(({ l, k, shift: s }) => {
      const q = { l, k, x: (i) => l.prep.grid.x[i] + s.x, y: (i) => l.prep.grid.y[i] + s.y };
      /* the part of the range this lap covers */
      const has = ids.filter((i) => !Number.isNaN(q.x(i)));
      q.lo = has[0]; q.hi = has[has.length - 1];
      return q;
    });
    if (laps.every((q) => q.lo === undefined)) return null;
    const ex = d3.extent(laps.flatMap((q) => d3.extent(ids, q.x))), ey = d3.extent(laps.flatMap((q) => d3.extent(ids, q.y)));
    /* edges near the lines get room too */
    for (const [x, y] of edges || []) {
      for (const i of ids) {
        if (!laps.some((q) => Math.hypot(x[i] - q.x(i), y[i] - q.y(i)) <= 15)) continue;
        ex[0] = Math.min(ex[0], x[i]); ex[1] = Math.max(ex[1], x[i]); ey[0] = Math.min(ey[0], y[i]); ey[1] = Math.max(ey[1], y[i]);
      }
    }
    const k = Math.min((W - 30) / (ex[1] - ex[0] || 1), (maxH - 56) / (ey[1] - ey[0] || 1));
    /* only as tall as the shape needs */
    const H = Math.round(Math.max(110, (ey[1] - ey[0]) * k + 56));
    const mx = (v) => W / 2 + (v - (ex[0] + ex[1]) / 2) * k, my = (v) => (H - 24) / 2 - (v - (ey[0] + ey[1]) / 2) * k;
    const svg = box.append('svg').attr('class', 'sf-svg sf-line').attr('width', W).attr('height', H).attr('role', 'img')
      .attr('aria-label', 'Racing lines of ' + listed(sets.map((s) => 'lap ' + LETTERS[s.k] + ', ' + s.l.name)) + ', over the zoomed part, north up');
    /* screen position and unit direction of travel at a distance the lap covers */
    const at = (q, d) => {
      const i = Math.max(q.lo, Math.min(q.hi - 1, Math.floor(d))), j = Math.min(q.hi, i + 1), f = Math.max(0, Math.min(1, d - i));
      const u = Math.max(q.lo, i - 3), v = Math.min(q.hi, i + 4), tx = q.x(v) - q.x(u), ty = q.y(u) - q.y(v), n = Math.hypot(tx, ty) || 1;
      return { x: mx(q.x(i) + (q.x(j) - q.x(i)) * f), y: my(q.y(i) + (q.y(j) - q.y(i)) * f), tx: tx / n, ty: ty / n };
    };
    /* made now, so that the bands for locks and slides lie under the edges as well as the lines */
    const bands = svg.append('g');
    for (const [x, y] of edges || []) svg.append('path').attr('class', 'edge').attr('d', d3.line().defined((i) => !Number.isNaN(x[i])).x((i) => mx(x[i])).y((i) => my(y[i]))(ids));
    svg.on('click', () => enlarge('line'));
    /* what locked, spun or slid on A and B: a band under each lap's own line, so the line keeps its colour */
    const slips = laps.filter((q) => q.k < 2 && q.lo !== undefined).flatMap((q) => (q.l.slip || []).map((e) => ({ q, e,
      a: Math.max(q.lo, Math.floor(e.from)), b: Math.min(q.hi, Math.max(Math.ceil(e.to), Math.floor(e.from) + 1)) })).filter((v) => v.a < v.b));
    for (const { q, e, a, b } of slips.slice().sort((u, v) => A.SLIP_KINDS.indexOf(v.e.kind) - A.SLIP_KINDS.indexOf(u.e.kind))) {
      bands.append('path').attr('class', 'slip-run ' + e.kind.replace(' ', '-')).attr('d', d3.line().defined((i) => !Number.isNaN(q.x(i))).x((i) => mx(q.x(i))).y((i) => my(q.y(i)))(d3.range(a, b + 1)))
        .style('stroke', SLIPS[e.kind][1]).append('title').text(LETTERS[q.k] + ': ' + slipText(e));
    }
    for (const q of laps.filter((q) => q.k > 1).concat(laps.filter((q) => q.k < 2))) {
      svg.append('path').attr('class', extra ? 'lap-line ' + (q.k < 2 ? 'main' : 'extra') : 'lap-line').attr('d', d3.line().defined((i) => !Number.isNaN(q.x(i))).x((i) => mx(q.x(i))).y((i) => my(q.y(i)))(ids))
        .style('stroke', COLORS[q.k]).style('stroke-dasharray', DASH[q.k]);
      /* a tick to one side where the brakes went on: A left of travel, B right */
      for (const d of q.lo === undefined || q.k > 1 ? [] : A.brakeOnsets(q.l.prep, q.l.session.fs, q.lo, q.hi)) {
        const p = at(q, d), side = q.k ? -1 : 1;
        svg.append('line').attr('class', 'tick').attr('x1', p.x).attr('y1', p.y).attr('x2', p.x + side * 9 * p.ty).attr('y2', p.y - side * 9 * p.tx).style('stroke', COLORS[q.k]);
      }
    }
    /* the letters go to one side of the line, A left and B right like the brake ticks, and further out if one is there already */
    const taken = [];
    for (const { q, e } of slips) {
      if (e.at < q.lo || e.at > q.hi) continue;
      const p = at(q, e.at), side = q.k ? -1 : 1;
      let out = 13, px, py;
      do { px = p.x + side * out * p.ty; py = p.y - side * out * p.tx; out += 10; } while (out < 60 && taken.some(([u, v]) => Math.hypot(u - px, v - py) < 10));
      taken.push([px, py]);
      svg.append('text').attr('class', 'slip-letter').attr('x', px).attr('y', py + 4).attr('text-anchor', 'middle').style('fill', SLIPS[e.kind][1]).text(SLIPS[e.kind][0]);
    }
    const start = laps.find((q) => q.lo !== undefined), s = at(start, start.lo);
    svg.append('path').attr('class', 'start').style('fill', 'var(--fg)')
      .attr('d', 'M' + (s.x + 7 * s.tx) + ' ' + (s.y + 7 * s.ty) + 'L' + (s.x - 4 * s.tx - 5 * s.ty) + ' ' + (s.y - 4 * s.ty + 5 * s.tx) + 'L' + (s.x - 4 * s.tx + 5 * s.ty) + ' ' + (s.y - 4 * s.ty - 5 * s.tx) + 'Z');
    let len = 1;
    for (const v of [2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000]) if (v * k <= W * 0.35) len = v;
    svg.append('path').attr('class', 'bar').attr('d', 'M8 ' + (H - 12) + 'v6h' + len * k + 'v-6');
    svg.append('text').attr('x', 14 + len * k).attr('y', H - 5).text(len + ' m');
    const marks = laps.map((q) => svg.append('circle').attr('class', 'marker').attr('r', 4.5).style('fill', COLORS[q.k]).style('display', 'none'));
    return {
      /* j: where lap B is, when that isn't level with A */
      show: (i, j = i) => laps.forEach((q, n) => {
        const at = q.k === 1 ? j : i;
        if (Number.isNaN(q.x(at))) marks[n].style('display', 'none'); else marks[n].attr('cx', mx(q.x(at))).attr('cy', my(q.y(at))).style('display', null);
      }),
      hide: () => marks.forEach((m) => m.style('display', 'none'))
    };
  }

  let hideCross = null, touched = false;
  /* the list of the quickest through the stretch zoomed to */
  let through = null;
  /* whether a chart is out of date because it was hidden, and the width it was last drawn to */
  let tracesDirty = false, fuelDirty = false, tracesWidth = 0, fuelWidth = 0;
  /* a held reading stays on screen as the page scrolls. One listener for good; each drawing of the traces says where its box goes */
  let placeHeld = null, dropHeld = null, heldFrame = 0;
  const follow = () => { if (!placeHeld) return; cancelAnimationFrame(heldFrame); heldFrame = requestAnimationFrame(() => { if (placeHeld) placeHeld(); }); };
  function drawTraces() {
    const el = $('traces');
    if (!model || !(model.result || model.bare)) return;
    tracesDirty = $('panel-compare').hidden;
    if (tracesDirty) return;
    const A0 = lapById(view.a), B0 = lapById(view.b);
    const turnFocus = el.contains(document.activeElement) && document.activeElement.getAttribute('data-go');
    const sets = compared(), extra = sets.length > 2;
    /* extras first, so that A and B are drawn on top */
    const drawn = sets.slice(2).concat(sets.slice(0, 2));
    staleNote(sets.map((s) => [LETTERS[s.k], s.l]));
    through = quickThrough();
    renderExtras();
    renderThrough();
    const P = A0.prep, Q = B0.prep, d = P.D, L = model.L, r = model.result, corners = r ? r.turns : [];
    const [x0, x1] = zoomRange();
    let i0 = Math.max(0, Math.floor(x0)); const i1 = Math.min(d.length - 1, x1 >= L ? d.length - 1 : Math.floor(x1));
    if (i0 >= i1) i0 = Math.max(0, i1 - 1);
    const zoomed = view.zoom !== 'all';
    /* a lock holds one place on one track and car */
    if (view.locked && (view.lockGroup !== prefs.group || view.at === null || view.at < i0 || view.at > i1)) view.locked = false;
    placeHeld = null;

    tracesWidth = el.clientWidth;
    const full = tracesWidth || 320;
    const wide = full >= 760;
    const mapW = wide ? 250 : full, mapH = wide ? 250 : 170;
    const W = wide ? Math.floor(full - mapW - 12) : full;
    const step = Math.max(1, Math.floor((i1 - i0) / (W * 1.5)));
    const idx = [];
    for (let i = i0; i < i1; i += step) idx.push(i);
    idx.push(i1);
    /* the gap starts from zero at the left edge, or at the first metre in view that both laps cover */
    let k0 = i0;
    while (k0 < i1 && Number.isNaN(Q.grid.t[k0] - P.grid.t[k0])) k0++;
    const lineStart = [A0, B0].every((l) => !l.partial || l.lap.from === 0);
    const base = zoomed || !lineStart ? Q.grid.t[k0] - P.grid.t[k0] || 0 : 0;
    const since = k0 > i0 || (!lineStart && !zoomed) ? ', from ' + Math.round(d[k0]) + ' m' : zoomed ? ', from left edge' : '';
    const delta = (i) => Q.grid.t[i] - P.grid.t[i] - base;
    /* every other lap against A, each from where it can first be counted */
    for (const s of sets) {
      const R = s.l.prep;
      let j = i0;
      while (j < i1 && Number.isNaN(R.grid.t[j] - P.grid.t[j])) j++;
      const from = zoomed || ![A0, s.l].every((l) => !l.partial || l.lap.from === 0) ? R.grid.t[j] - P.grid.t[j] || 0 : 0;
      s.delta = (i) => R.grid.t[i] - P.grid.t[i] - from;
      s.g = gripOf(s.l).lap;
    }
    for (const s of sets) {
      s.slip = s.l.slip = showing('slip') ? slipsOf(s.l.lap) : null;
      s.unsure = s.slip ? noUnder(s.l) : null;
    }
    const slipOn = sets.some((s) => s.slip);
    const unmarked = showing('slip') ? sets.filter((s) => !s.slip).map((s) => 'Lap ' + LETTERS[s.k] + ': ' + noSlip(s.l)) : [];
    /* laps that share a reason share a sentence */
    const doubts = [...new Set(sets.map((s) => s.unsure).filter(Boolean))].map((reason) => {
      const who = sets.filter((s) => s.unsure === reason).map((s) => LETTERS[s.k]);
      return 'Understeer on lap ' + listed(who) + ' is unknown: ' + reason + '.';
    });
    $('slip-why').textContent = unmarked.concat(doubts).join(' ');
    placeSets(sets);
    const kv = speedFactor();
    el.replaceChildren();

    /* track map, from the reference lap */
    const ref = model.ref.prep;
    let X = ref.grid.x, Y = ref.grid.y;
    if (!model.ref.session.hasLatLon && !model.ref.partial) {
      /* dead-reckoned path: spread the closing error round the lap */
      const n = X.length - 1, ex = X[n] - X[0], ey = Y[n] - Y[0];
      X = X.map((v, i) => v - ex * i / n); Y = Y.map((v, i) => v - ey * i / n);
    }
    const ext = d3.extent(X), eyt = d3.extent(Y);
    const k = Math.min((mapW - 28) / (ext[1] - ext[0] || 1), (mapH - 34) / (eyt[1] - eyt[0] || 1));
    const mx = (v) => mapW / 2 + (v - (ext[0] + ext[1]) / 2) * k;
    const my = (v) => mapH / 2 - (v - (eyt[0] + eyt[1]) / 2) * k;
    const column = d3.select(el).append('div').attr('class', 'sf-mapcol').style('width', mapW + 'px');
    const map = column.append('svg').attr('class', 'sf-svg sf-map').attr('width', mapW).attr('height', mapH).attr('role', 'img')
      .attr('aria-label', 'Track map' + (model.ref.session.hasLatLon ? ', north up' : '') + (zoomed ? ', with the zoomed part highlighted' : ''));
    /* an incomplete lap as the map leaves gaps: nothing is drawn or closed across them */
    const known = (i) => !Number.isNaN(X[i]);
    const path = (ids) => d3.line().defined(known).x((i) => mx(X[i])).y((i) => my(Y[i]))(ids);
    const every = d3.range(0, d.length, 4); every.push(d.length - 1);
    const legend = h('div', { class: 'legend' });
    const paint = mapPaint(A0, B0, legend);
    if (!paint) map.append('path').attr('d', path(every)).attr('class', 'map-track');
    /* under colour the highlight is a wide outline, so it doesn't hide it */
    if (zoomed) map.append('path').attr('d', path(idx)).attr('class', paint ? 'map-zoom under' : 'map-zoom');
    if (paint) {
      /* one path per colour, each run of points that share it being one piece */
      const parts = new Map(), at = (i) => mx(X[i]).toFixed(1) + ' ' + my(Y[i]).toFixed(1);
      let last = null;
      for (let i = 0; i < d.length - 1; i += 2) {
        const j = Math.min(d.length - 1, i + 2), key = paint.key(Math.min(d.length - 1, i + 1));
        if (!known(i) || !known(j)) { last = null; continue; }
        parts.set(key, (parts.get(key) || '') + (key === last ? '' : 'M' + at(i)) + 'L' + at(j));
        last = key;
      }
      /* ground a lap didn't cover: a thin neutral line */
      if (parts.has('none')) {
        map.append('path').attr('class', 'map-paint none').attr('d', parts.get('none')).style('stroke', 'var(--axis)');
        legend.append(h('span', null, swatch('var(--axis)', 'none'), 'thin: not covered'));
      }
      for (const key of paint.order) if (parts.has(key)) map.append('path').attr('class', 'map-paint' + (key === 'brake' ? ' brake' : '')).attr('d', parts.get(key)).style('stroke', paint.color(key));
    }
    if (known(0)) {
      map.append('circle').attr('cx', mx(X[0])).attr('cy', my(Y[0])).attr('r', 3).style('fill', 'var(--fg)');
      const sfRight = mx(X[0]) < mapW - 34;
      map.append('text').attr('x', mx(X[0]) + (sfRight ? 7 : -7)).attr('y', my(Y[0]) + 16).attr('text-anchor', sfRight ? 'start' : 'end').text('S/F');
    }
    const dot = map.append('circle').attr('r', 6).attr('class', 'map-dot').style('display', 'none');
    /* lap B's own place, while both play from the start by time */
    const dotB = map.append('circle').attr('r', 4).attr('class', 'map-dot-b').style('fill', COLORS[1]).style('display', 'none');
    if (legend.childNodes.length) column.node().append(legend);

    /* racing lines: GPS positions only, in lap A's frame */
    let shift = null, why = '';
    if (!A0.session.hasLatLon || !B0.session.hasLatLon) why = 'The recording has no GPS position, so the racing lines can’t be compared.';
    else if (!(shift = A.originShift(B0.session, A0.session))) why = 'Import these sessions again to compare lines across sessions: they were imported before the app kept their position.';
    const offset = shift && sets[1].off;
    const edges = shift && zoomed ? trackEdges() : null;
    const lines = shift && zoomed ? drawLineMap(column, sets.filter((s) => s.shift), edgePoints(edges, A0.session), i0, i1, mapW, wide ? mapW : 240) : null;
    if (lines && slipOn) column.node().append(h('div', { class: 'slip-legend' }, ...slipLegend(sets.slice(0, 2).every((s) => s.unsure))));
    if (shift) column.node().append(enlargeButton(lines ? 'line' : 'overview'));
    /* say so when the zoomed or whole lap holds ground one of the incomplete laps never covered */
    const none = [P, Q].map((p) => idx.every((i) => Number.isNaN(p.grid.t[i])));
    const gap = none[0] && none[1] ? 'Neither lap has any data in this range. ' : none[0] ? 'Lap A has no data in this range. ' : none[1] ? 'Lap B has no data in this range. '
      : idx.every((i) => Number.isNaN(Q.grid.t[i] - P.grid.t[i])) ? 'The two laps don’t cover any of the same ground here. '
        : [A0, B0].some((l) => l.partial) ? 'Gaps are ground an incomplete lap didn’t cover. ' : '';
    const unmatched = extra && shift && sets.some((s) => !s.shift) ? 'A lap without a position that can be matched to A’s has no line here. ' : '';
    $('line-note').textContent = (gap + unmatched + (why || (zoomed ? edgeGap(edges) : ''))).trim();
    /* how to read the map and the gear trace: under the G-G diagram, closed unless opened */
    $('how-map').textContent = (extra ? 'The coloured map compares A and B only. ' : '') + (why ? '' : zoomed ? 'Second map: the racing lines. The arrow marks the start; a short tick is where a lap’s brakes went on (A to the left of travel, B to the right).' + (extra ? ' Other laps are dashed, without ticks.' : '') + (edges && edges.E ? edgeHelp(edges) : '')
      : (r ? 'Zoom to a corner or segment' : 'Drag across a trace to zoom in') + ' to compare the racing lines' + (r ? '.' : ', or press Enlarge.'));

    /* stacked panels */
    const laps = sets.map((s) => s.l), gs = sets.map((s) => s.g);
    const narrow = full < 560;
    const m = { l: 38, r: 8 };
    const x = d3.scaleLinear([x0, x1], [m.l, W - m.r]);
    const holder = d3.select(el).append('div').style('position', 'relative').style('width', W + 'px');
    const svg = holder.append('svg').attr('class', 'sf-svg sf-plot').attr('width', W).attr('role', 'group').attr('tabindex', 0)
      .attr('aria-label', 'Time delta, speed, throttle, brake' + (showing('gear') && P.grid.gearStep && Q.grid.gearStep ? ', gear' : '') + (showing('steer') ? ', steering' : '') + (showing('g') && gs.some(Boolean) ? ', g-forces' : '')
        + (showing('grip') && gs.some((g) => g && g.shown) ? ', grip used' : '') + (slipOn ? ', locks and slides' : '') + (showing('line') && offset ? ' and line offset' : '') + ' over distance for ' + listed(laps.map((l) => l.name)) + '. Arrow keys move the crosshair, L or Enter locks it, Escape lets go, plus and minus zoom, 0 resets.');
    svg.append('defs').append('clipPath').attr('id', 'clip').append('rect').attr('x', m.l).attr('y', 0).attr('width', W - m.l - m.r).attr('height', 2000);

    /* turn numbers, each a button that zooms to its corner, in as many rows as needed */
    const turns = corners.filter((u) => u.apexLap >= x0 && u.apexLap <= x1).sort((a, b) => a.apexLap - b.apexLap);
    const short = turns.length > 8, ROW = 24;
    const ends = [];
    const placed = turns.map((u) => {
      const label = short ? u.label.replace(/^[TC](?=\d+$)/, '') : u.label;
      const w = Math.max(24, label.length * 7 + 10), c = Math.max(w / 2, Math.min(W - w / 2, x(u.apexLap)));
      let row = 0; while (ends[row] !== undefined && c - w / 2 < ends[row]) row++;
      ends[row] = c + w / 2;
      return { u, label, c, w, row };
    });
    const head = ends.length ? ends.length * ROW + 2 : 6;
    if (short) svg.append('text').attr('x', 0).attr('y', 16).text(model.profile ? 'Turn' : 'C');
    for (const p of placed) {
      const go = (ev) => { ev.preventDefault(); ev.stopPropagation(); selectCorner(p.u.name); };
      const g = svg.append('g').attr('class', 'turn-go').attr('role', 'button').attr('tabindex', 0).attr('aria-label', 'Zoom to ' + p.u.label).attr('data-go', 'turn:' + p.u.name)
        .on('click', go).on('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') go(ev); });
      g.append('rect').attr('x', p.c - p.w / 2).attr('y', p.row * ROW).attr('width', p.w).attr('height', ROW).attr('rx', 4);
      g.append('text').attr('x', p.c).attr('y', p.row * ROW + 16).attr('text-anchor', 'middle').text(p.label);
    }

    const pad = (e, f) => { if (e[0] === undefined) return [0, 1]; const p = (e[1] - e[0]) * f || 1; return [e[0] - p, e[1] + p]; };
    const vals = (p, key, scale) => idx.map((i) => p.grid[key][i] * scale);
    const dvals = idx.map(delta);
    const dext = d3.extent([0, ...dvals]);
    if (dext[1] - dext[0] < 0.1) { dext[0] -= 0.05; dext[1] += 0.05; }
    const hasSteer = !!(P.grid.steer && Q.grid.steer);
    /* a series per lap: [values, colour, where they are if not on idx, set] */
    const per = (get, from) => drawn.filter((s) => !from || s.k >= from).map((s) => [get(s), COLORS[s.k], undefined, s]);
    if (extra) {
      const all = sets.slice(1).flatMap((s) => idx.map(s.delta));
      const e = d3.extent([0, ...all]);
      dext[0] = Math.min(dext[0], e[0]); dext[1] = Math.max(dext[1], e[1]);
    }
    const panels = [
      { title: extra ? 'Delta to A (s), up = slower than A' + since : 'Delta B − A (s), up = B losing' + since, h: 100, dom: pad(dext, 0.08), zero: true, ticks: 4,
        series: extra ? per((s) => idx.map(s.delta), 1) : [[dvals, 'var(--fg)']] },
      { title: 'Speed (' + speedUnit() + ')', h: 130, key: 'speed', scale: kv, ticks: 4 },
      { title: 'Throttle (%)', h: 66, dom: [0, 104], ticks: 2, key: 'thr', scale: 1 },
      { title: 'Brake (%)', h: 66, dom: [0, 104], ticks: 2, key: 'brk', scale: 1 }
    ];
    if (slipOn) panels.push({ title: 'Locks and slides', slips: true });
    if (showing('gear') && P.grid.gearStep && Q.grid.gearStep) {
      /* from every metre where it changes, so a shift sits where it was made */
      const series = drawn.filter((s) => s.l.prep.grid.gearStep).map((s) => {
        const g = s.l.prep.grid.gearStep, at = d3.range(i0, i1 + 1).filter((i) => i === i0 || i === i1 || g[i] !== g[i - 1] || g[i] !== g[i + 1]);
        return [at.map((i) => g[i]), COLORS[s.k], at, s];
      });
      const [lo, hi] = d3.extent(series.flatMap((v) => v[0]));
      const low = lo === undefined ? 1 : lo, high = hi === undefined ? 1 : hi;
      const marks = laps.slice(0, 2).flatMap((l, j) => shiftsOf(l.lap).filter((v) => v.m >= x0 && v.m <= x1 && A.classifyShift(v, corneringLimit()) === 'turning-braking').map((v) => ({ m: v.m, to: v.to, j })));
      if (marks.length) $('how-map').textContent += ' A dot on the gear trace marks a downshift made while turning and braking.';
      panels.push({ title: 'Gear', h: 66, dom: [low - 0.3, high + 0.3], tickValues: d3.range(low, high + 1), format: (v) => (v < 0 ? 'R' : v === 0 ? 'N' : String(v)), series, step: true, marks });
    }
    if (showing('steer') && hasSteer) panels.push({ title: 'Steering (°), + = left', h: 90, zero: true, ticks: 3, key: 'steer', scale: 1 });
    const gSeries = (key) => per((s) => (s.g && s.g[key] ? idx.map((i) => s.g[key][i]) : []));
    const top1 = (series, least) => Math.max(least, d3.max(series.flatMap((v) => v[0]), Math.abs) || 0) * 1.08;
    if (showing('g') && gs.some(Boolean)) {
      const lat = gSeries('lat'), lon = gSeries('lon'), a = top1(lat, 1), b = top1(lon, 1);
      panels.push({ def: 'g', title: 'Lateral G, + = left', h: 90, zero: true, ticks: 3, dom: [-a, a], series: lat });
      panels.push({ def: 'g', title: 'Longitudinal G, + = speeding up', h: 90, zero: true, ticks: 3, dom: [-b, b], series: lon });
    }
    if (showing('grip') && gs.some((g) => g && g.shown)) {
      const series = gSeries('shown');
      panels.push({ def: 'grip-used', title: 'Grip used (%)', h: 80, ticks: 3, dom: [0, top1(series, 105)], limit: 100, series });
    }
    if (showing('line') && offset) {
      const series = extra ? per((s) => (s.off ? idx.map((i) => s.off[i]) : []), 1) : [[idx.map((i) => offset[i]), 'var(--fg)']], max = top1(series, 1);
      panels.push({ def: 'line', title: extra ? 'Line against A (m), + = further left' : 'Line B − A (m), + = B further left', h: 80, dom: [-max, max], zero: true, ticks: 3, series });
    }
    let top = head;
    for (const p of panels) {
      if (p.slips) { top = drawSlips(svg, sets, { top, x, m, W, turns }); continue; }
      const series = p.series || per((s) => (s.l.prep.grid[p.key] ? vals(s.l.prep, p.key, p.scale) : []));
      if (!p.dom) {
        const all = series.flatMap((v) => v[0]);
        if (p.key === 'speed') p.dom = pad(d3.extent(all), 0.06);
        else { const max = Math.max(10, d3.max(all, Math.abs) || 0) * 1.08; p.dom = [-max, max]; }
      }
      const title = svg.append('text').attr('class', 'sf-ptitle').attr('x', 0).attr('y', top + 12).text(p.title);
      if (p.def) svgTerm(title, p.def);
      const y = d3.scaleLinear(p.dom, [top + 20 + p.h, top + 20]);
      for (const v of p.tickValues || y.ticks(p.ticks)) {
        svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(v)).attr('y2', y(v)).attr('class', 'grid');
        svg.append('text').attr('x', m.l - 5).attr('y', y(v) + 4).attr('text-anchor', 'end').text(p.format ? p.format(v) : +v.toFixed(2));
      }
      for (const u of turns) svg.append('line').attr('x1', x(u.apexLap)).attr('x2', x(u.apexLap)).attr('y1', top + 20).attr('y2', top + 20 + p.h).attr('class', 'apex');
      if (p.zero) svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0)).attr('y2', y(0)).attr('class', 'zero');
      if (p.limit) svg.append('line').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(p.limit)).attr('y2', y(p.limit)).attr('class', 'limit');
      for (const [v, color, at, s] of series) {
        const line = d3.line().defined((q) => !Number.isNaN(q)).x((q, j) => x(d[(at || idx)[j]])).y((q) => y(q));
        if (p.step) line.curve(d3.curveStepAfter);
        const path = svg.append('path').attr('class', p.step ? 'series gear' : 'series').attr('clip-path', 'url(#clip)').attr('d', line(v)).style('stroke', color);
        if (extra && s) path.classed(s.k < 2 ? 'main' : 'extra', true).attr('data-lap', LETTERS[s.k]).style('stroke-dasharray', DASH[s.k]);
      }
      for (const s of p.marks || []) svg.append('circle').attr('class', 'shift-mark').attr('cx', x(s.m)).attr('cy', y(s.to)).attr('r', 4).style('fill', COLORS[s.j]);
      top += 20 + p.h + 10;
    }
    for (const v of x.ticks(Math.max(3, Math.floor((W - m.l) / 70)))) {
      const px = x(v);
      svg.append('text').attr('x', px).attr('y', top + 6).attr('text-anchor', px > W - 24 ? 'end' : 'middle').text(v);
    }
    svg.append('text').attr('x', W - m.r).attr('y', top + 22).attr('text-anchor', 'end').text('Distance (m)');
    const H = top + 28;
    svg.attr('height', H);

    /* shared crosshair, tooltip and drag-to-zoom */
    let gg = null;
    const brush = svg.append('rect').attr('class', 'brush').attr('y', head).attr('height', top - 8 - head).style('display', 'none');
    const crossB = svg.append('line').attr('y1', head).attr('y2', top - 8).attr('class', 'cross-b').style('stroke', COLORS[1]).style('display', 'none');
    const cross = svg.append('line').attr('y1', head).attr('y2', top - 8).attr('class', 'cross').style('display', 'none');
    const pin = svg.append('path').attr('class', 'cross-pin').style('display', 'none');
    /* narrow screens: a strip of one height that stays above the traces; otherwise a box beside the crosshair */
    const rowsPerLap = narrow || extra;
    const tip = holder.insert('div', narrow ? 'svg' : null).attr('class', narrow ? 'sf-tip sf-strip' : 'sf-tip');
    /* until then the strip's room holds only the hint, and stays where it is in the page */
    /* the reading goes in `body`; the button beside it is one node for good, so it keeps the focus */
    let body = null;
    const lockButton = h('button', { type: 'button', class: 'lock-button', 'aria-pressed': 'false', text: 'Lock', onclick: () => { setLock(!view.locked); if (!view.locked && !narrow && !touched) hide(); } });
    const idle = () => { if (narrow) tip.classed('idle', true).text('Touch a trace to read the laps'); else tip.style('display', 'none'); };
    if (narrow) tip.style('height', (sets.length + 2 + (slipOn ? sets.length : 0)) * 16 + 10 + 'px');
    idle();
    let current = null, tipY = head + 180;
    const hide = () => { current = null; view.at = null; setLock(false); cross.style('display', 'none'); idle(); dot.style('display', 'none'); if (lines) lines.hide(); if (gg) gg.hide(); };
    /* lap B's place and the place of A that goes with it, while they differ */
    let other = null;
    const showLines = (i) => lines.show(i, other && other.a === i ? other.b : i);
    /* where the box of the reading goes. Wide: beside the crosshair and inside the part of the plot in the window; held, inside the
     * part of the whole card in the window, moving aside for the G-G diagram below. Narrow: held, at the top of the window */
    const spacer = h('div', { class: 'sf-spacer' });
    if (narrow) holder.node().insertBefore(spacer, tip.node());
    /* back to its own place, with none of the marks of being held */
    const unplace = () => {
      const node = tip.node();
      spacer.style.display = 'none';
      node.classList.remove('held', 'pinned');
      if (narrow) node.style.top = node.style.left = node.style.width = '';
      node.style.visibility = '';
    };
    const place = () => {
      const node = tip.node(), card = $('traces-card').getBoundingClientRect(), box = holder.node().getBoundingClientRect(), vh = window.innerHeight;
      if (narrow) {
        unplace();
        if (!view.locked) return;
        node.classList.add('held');
        /* its own place is the top of the plot's column. It stays there while that is in the window, or the card starts below the
         * top; otherwise it is pinned, for as long as the card is, and a space of its size keeps everything else where it was */
        const th = node.offsetHeight;
        /* nor is it pinned over the videos above */
        if (box.top >= stick && (box.top + th <= vh || card.top > stick || videos.open())) return;
        spacer.style.height = th + 'px'; spacer.style.display = 'block';
        node.classList.add('pinned');
        node.style.left = box.left + 'px'; node.style.width = box.width + 'px';
        const least = parseFloat(getComputedStyle(node).top) || 0, last = card.bottom - th;
        if (last < least) node.style.top = last + 'px';
        if (card.bottom <= stick || card.top >= vh) node.style.visibility = 'hidden';
        return;
      }
      node.classList.toggle('held', view.locked);
      node.style.visibility = '';
      const w = node.offsetWidth, th = node.offsetHeight, px = x(d[current]);
      let left = px + 14;
      if (left + w > W) left = px - 14 - w;
      left = Math.max(0, Math.min(W - w, left));
      let y = tipY - th - 24;
      if (y < 0) y = tipY + 28;
      const from = view.locked ? card.top : box.top, to = view.locked ? card.bottom : box.top + H;
      const low = Math.max(stick, from, view.locked && !videos.open() ? -Infinity : box.top) - box.top, high = Math.min(vh, to) - box.top - th;
      if (view.locked && (card.bottom <= stick || card.top >= vh || high < low)) node.style.visibility = 'hidden';
      y = Math.max(low, Math.min(Math.max(low, high), y));
      if (view.locked && y + th > H) left = W - w;
      tip.style('left', left + 'px').style('top', y + 'px');
    };
    function setLock(on) {
      if (on && current === null) return;
      view.locked = on;
      view.lockGroup = prefs.group;
      lockButton.textContent = on ? 'Unlock' : 'Lock';
      lockButton.setAttribute('aria-pressed', String(on));
      cross.classed('locked', on);
      if (on) { const px = x(d[current]); pin.attr('d', 'M' + (px - 6) + ' ' + (head - 9) + 'h12l-6 9z'); }
      pin.style('display', on ? null : 'none');
      if (current !== null) { lockButton.hidden = !(narrow || on || touched); place(); } else unplace();
      videos.locked();
    }
    /* the crosshair and the marks that go with it, without the reading */
    const mark = (i) => {
      current = i; view.at = i;
      const px = x(d[i]);
      cross.attr('x1', px).attr('x2', px).style('display', null);
      if (known(i)) dot.attr('cx', mx(X[i])).attr('cy', my(Y[i])).style('display', null); else dot.style('display', 'none');
      if (lines) showLines(i);
      if (gg) gg.show(i);
    };
    const show = (i, py) => {
      i = Math.max(i0, Math.min(i1, i));
      mark(i);
      tip.classed('idle', false).style('display', null);
      if (!body || body.parentNode !== tip.node()) { tip.text(''); body = h('div'); tip.node().append(body, lockButton); }
      body.textContent = '';
      const say = d3.select(body);
      const lineText = offset && showing('line') ? 'Line B − A ' + (Number.isNaN(offset[i]) ? '—' : signed(offset[i], 1) + ' m') : '';
      say.append('div').attr('class', 'sf-first').text(Math.round(d[i]) + ' m' + (extra ? '' : ' · delta ' + (Number.isNaN(delta(i)) ? '—' : signed(delta(i), 2) + ' s') + (narrow && lineText ? ' · ' + (W < 340 ? lineText.replace(' B − A', '') : lineText) : '')));
      const table = say.append('table');
      const line = (cells, tag) => { const tr = table.append('tr'); cells.forEach((c, j) => tr.append(j === 0 ? 'th' : tag).text(c)); return tr; };
      const events = slipsAt(sets, d[i], Math.max(1, 2 * (x1 - x0) / (W - m.l - m.r)));
      if (rowsPerLap) {
        const cols = lapColumns(sets, extra, showing);
        line(['', ...cols.map((c) => c[0])], 'th');
        for (const s of sets) line([LETTERS[s.k], ...cols.map((c) => c[1](s, i))], 'td').attr('title', s.l.name).select('th').style('border-left', '4px ' + (DASH[s.k] ? 'dashed ' : 'solid ') + COLORS[s.k]);
      } else {
        const hr = line(['', A0.name, B0.name], 'th');
        hr.selectAll('th').filter((c, j) => j > 0).style('border-bottom', (c, j) => '2px solid ' + COLORS[j]);
        for (const [name, key, dp, scale] of [[speedUnit(), 'speed', 1, kv], ['Throttle %', 'thr', 0, 1], ['Brake %', 'brk', 0, 1], ['Steer °', 'steer', 0, 1], ['Gear', 'gearStep', 0, 1]]) {
          if (!P.grid[key] || !Q.grid[key] || (key === 'steer' && !showing('steer')) || (key === 'gearStep' && !showing('gear'))) continue;
          line([name, ...[P, Q].map((q) => (key === 'gearStep' ? gearText(q.grid[key][i]) : num(q.grid[key][i] * scale, dp)))], 'td');
        }
        for (const [name, cells] of gRows(gs, i, showing('g'), showing('grip'))) line([name, ...cells], 'td');
        if (lineText) say.append('div').text(lineText);
      }
      for (const text of events) say.append('div').attr('class', 'slip-now').text(text);
      tipY = py;
      setLock(view.locked);
    };
    const nearest = (px) => Math.max(0, Math.min(d.length - 1, Math.round(x.invert(Math.max(m.l, Math.min(W - m.r, px))))));
    /* on a phone, lifting a finger, scrolling or tapping elsewhere keeps the reading; a swipe that scrolls the page puts back the one before it */
    let drag = null, before = null;
    const leave = () => { if (!view.locked && !(narrow && touched) && !videos.playing()) hide(); };
    const move = (ev) => {
      const [px, py] = d3.pointer(ev, svg.node());
      /* a finger that has gone sideways was reading, not scrolling (a cancelled touch carries no position of its own) */
      if (before && Math.abs(ev.clientX - before.x) >= 10) before = null;
      if (drag !== null && Math.abs(px - drag) > 6) {
        const a = Math.max(m.l, Math.min(drag, px)), b = Math.min(W - m.r, Math.max(drag, px));
        brush.attr('x', a).attr('width', Math.max(0, b - a)).style('display', null);
      }
      if (!view.locked && !videos.playing()) show(nearest(px), py);
    };
    const zoomTo = (a, b) => {
      a = Math.max(0, Math.round(a)); b = Math.min(L, Math.round(b));
      if (b - a >= 30) { setZoom('range', [a, b]); return true; }
      return false;
    };
    /* a click without a drag holds the reading there, or lets go of it; the second of a double click puts back what the first found */
    /* pressed: a drag that zoomed leaves its click to the plot drawn in its place, which saw no press */
    let dragged = false, pressed = false, found = null;
    svg.on('click', (ev) => {
      if (touched || inTerm(ev) || dragged || !pressed) return;
      pressed = false;
      const [px, py] = d3.pointer(ev, svg.node());
      /* while the videos play, a click only takes them there */
      if (videos.playing()) { show(nearest(px), py); return videos.seek(current); }
      if (ev.detail < 2) {
        found = { locked: view.locked, at: current };
        if (view.locked) { setLock(false); show(nearest(px), py); } else { show(nearest(px), py); setLock(true); }
        videos.seek(current);
      } else if (found) {
        setLock(false);
        show(found.locked ? found.at : nearest(px), py);
        setLock(found.locked);
      }
    });
    svg.on('pointerdown', (ev) => {
      if (inTerm(ev)) return;
      dragged = false;
      pressed = ev.pointerType !== 'touch' && ev.button === 0;
      touched = ev.pointerType === 'touch';
      before = touched && current !== null ? { i: current, x: ev.clientX } : null;
      move(ev);
      if (ev.pointerType !== 'touch' && ev.button === 0) { drag = d3.pointer(ev, svg.node())[0]; svg.node().setPointerCapture(ev.pointerId); }
    }).on('pointermove', (ev) => { if (!inTerm(ev) || drag !== null) move(ev); })
      .on('pointerup', (ev) => {
        if (drag === null) {
          /* a finger that read the traces without scrolling the page takes the videos where it left off */
          if (ev.pointerType === 'touch' && videos.open() && !view.locked && !inTerm(ev)) {
            const [px, py] = d3.pointer(ev, svg.node());
            show(nearest(px), py); videos.seek(current);
          }
          return;
        }
        const px = d3.pointer(ev, svg.node())[0], a = drag;
        drag = null; brush.style('display', 'none');
        dragged = Math.abs(px - a) > 6;
        if (dragged) zoomTo(x.invert(Math.max(m.l, Math.min(a, px))), x.invert(Math.min(W - m.r, Math.max(a, px))));
      })
      /* not the second click of a pair whose first went to a turn number, which drew this plot anew */
      .on('dblclick', (ev) => { if (!inTerm(ev) && (touched || found) && view.zoom !== 'all') setZoom('all'); })
      .on('pointerleave', (ev) => { if (ev.pointerType === 'mouse' && drag === null) leave(); })
      .on('pointercancel', (ev) => {
        drag = null; brush.style('display', 'none');
        if (view.locked) return;
        if (!(narrow && ev.pointerType === 'touch')) return hide();
        if (before) show(before.i, head + 180);
      })
      .on('blur', () => leave())
      .on('keydown', (ev) => {
        if (inTerm(ev)) return;
        touched = false;
        if (ev.key === 'l' || ev.key === 'L' || ev.key === 'Enter') { ev.preventDefault(); return setLock(!view.locked); }
        if (ev.key === 'Escape') { drag = null; brush.style('display', 'none'); return hide(); }
        if (ev.key === '0') return setZoom('all');
        if (ev.key === '+' || ev.key === '=' || ev.key === '-') {
          ev.preventDefault();
          const f = ev.key === '-' ? 2 : 0.5, c = current === null ? (x0 + x1) / 2 : d[current], half = (x1 - x0) * f / 2;
          if (half * 2 >= L) return setZoom('all');
          const a = Math.max(0, Math.min(L - 2 * half, c - half));
          if (zoomTo(a, a + 2 * half)) $('traces').querySelector('.sf-plot').focus({ preventScroll: true });
          return;
        }
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const by = (ev.shiftKey ? 10 : 1) * step * (ev.key === 'ArrowLeft' ? -1 : 1);
        show(current === null ? i0 : current + by, head + 120);
        videos.seek(current);
      });
    hideCross = leave;
    dropHeld = hide;
    gg = drawGG(sets, i0, i1, (i) => { if (!view.locked && !videos.playing()) show(i, head + 180); });
    if (view.at !== null && view.at >= i0 && view.at <= i1) show(view.at, head + 180);
    placeHeld = () => { if (view.locked && current !== null && tip.node().isConnected) place(); };
    placeHeld();
    let readAt = 0;
    videos.draw({ laps: [A0, B0], range: [x0, x1], group: prefs.group, held: () => (view.locked ? view.at : null), trace: {
      /* the reading is rebuilt at most twenty times a second while playing */
      move(i, now) {
        i = Math.max(i0, Math.min(i1, i));
        const t = performance.now();
        if (!now && current !== null && t - readAt < 50) return mark(i);
        readAt = t;
        show(i, tipY);
      },
      /* on a phone the reading stays by itself, and locking it would stop a tap moving it */
      hold() {
        if (current === null || view.locked) return;
        if (narrow && matchMedia('(pointer: coarse)').matches) { touched = true; show(current, tipY); } else setLock(true);
      },
      release() { if (view.locked) setLock(false); },
      other(b, a) {
        other = b === null ? null : { a, b: Math.max(i0, Math.min(i1, b)) };
        crossB.style('display', other ? null : 'none');
        if (other) crossB.attr('x1', x(d[other.b])).attr('x2', x(d[other.b]));
        if (other && known(other.b)) dotB.attr('cx', mx(X[other.b])).attr('cy', my(Y[other.b])).style('display', null); else dotB.style('display', 'none');
        if (lines && current !== null) showLines(current);
      }
    } });
    if (turnFocus) { const again = [...el.querySelectorAll('[data-go]')].find((e) => e.getAttribute('data-go') === turnFocus); if (again) again.focus({ preventScroll: true }); }
  }

  /* a lane per lap, a row per kind in it: a bar over the distance of each event, never too thin to see. Returns where it ends */
  function drawSlips(svg, sets, { top, x, m, W, turns }) {
    const ROW = 9, LANE = ROW * A.SLIP_KINDS.length;
    svgTerm(svg.append('text').attr('class', 'sf-ptitle').attr('x', 0).attr('y', top + 12).text('Locks and slides'), 'events');
    let kx = 0, ky = top + 27;
    for (const kind of A.SLIP_KINDS) {
      const g = svg.append('g').attr('class', 'slip-key');
      g.append('rect').attr('y', -8).attr('width', 8).attr('height', 8).style('fill', SLIPS[kind][1]);
      const label = g.append('text').attr('x', 11).text(SLIPS[kind][0] + ' ' + SLIPS[kind][2].toLowerCase());
      const w = 11 + label.node().getComputedTextLength();
      if (kx && kx + w > W) { kx = 0; ky += 15; }
      g.attr('transform', 'translate(' + kx + ' ' + ky + ')');
      /* rows of keys are close: each takes its own row to hit and no more */
      d3.select(svgTerm(label, SLIP_DEFS[kind])).select('.term-hit').attr('x', 0).attr('y', -11).attr('width', w + 8).attr('height', 15);
      kx += w + 14;
    }
    let y = ky + 8;
    for (const s of sets) {
      const lane = svg.append('g').attr('class', 'slip-lane').attr('data-lap', LETTERS[s.k]);
      lane.append('rect').attr('class', 'slip-bg').attr('x', m.l).attr('y', y).attr('width', W - m.l - m.r).attr('height', LANE);
      for (const u of turns) lane.append('line').attr('x1', x(u.apexLap)).attr('x2', x(u.apexLap)).attr('y1', y).attr('y2', y + LANE).attr('class', 'apex');
      lane.append('text').attr('class', 'slip-lap').attr('x', 0).attr('y', y + LANE / 2 + 4).text(LETTERS[s.k]);
      lane.append('line').attr('x1', 0).attr('x2', 10).attr('y1', y + LANE / 2 + 8).attr('y2', y + LANE / 2 + 8).style('stroke', COLORS[s.k]).style('stroke-width', '3px').style('stroke-dasharray', DASH[s.k]);
      A.SLIP_KINDS.forEach((kind, k) => lane.append('text').attr('class', 'slip-row').attr('x', m.l - 5).attr('y', y + k * ROW + 8).attr('text-anchor', 'end').text(SLIPS[kind][0]));
      if (!s.slip) lane.append('text').attr('x', (m.l + W - m.r) / 2).attr('y', y + LANE / 2 + 4).attr('text-anchor', 'middle').text('no data');
      if (s.unsure) lane.append('text').attr('class', 'slip-row slip-unsure').attr('x', (m.l + W - m.r) / 2).attr('y', y + A.SLIP_KINDS.indexOf('understeer') * ROW + 8).attr('text-anchor', 'middle').text('unknown');
      const bars = lane.append('g').attr('clip-path', 'url(#clip)');
      for (const e of s.slip || []) {
        const a = x(e.from), k = A.SLIP_KINDS.indexOf(e.kind);
        bars.append('rect').attr('class', 'slip-bar ' + e.kind.replace(' ', '-')).attr('x', a).attr('width', Math.max(3, x(e.to) - a)).attr('y', y + k * ROW + 1).attr('height', ROW - 2)
          .style('fill', SLIPS[e.kind][1]).append('title').text(slipText(e));
      }
      y += LANE + 4;
    }
    return y + 6;
  }

  /* readout rows [name, [a value per lap]] */
  function gRows(gs, i, g, grip) {
    const rows = [];
    const cell = (key, dp) => gs.map((q) => num(q && q[key] ? q[key][i] : null, dp));
    if (g && gs.some(Boolean)) rows.push(['Lat G', cell('lat', 2)], ['Long G', cell('lon', 2)]);
    if (grip && gs.some((q) => q && q.use)) rows.push(['Grip used %', cell('use', 0)]);
    return rows;
  }

  /* lateral against longitudinal g over the zoomed stretch, with a marker that follows the traces' crosshair */
  function drawGG(sets, i0, i1, point) {
    const laps = sets.map((s) => s.l), gs = sets.map((s) => s.g), extra = sets.length > 2;
    const box = $('gg'), limits = gripLimits(), on = showing('g') || showing('grip');
    const why = sets.map((s, j) => (gs[j] ? '' : 'Lap ' + LETTERS[s.k] + ': ' + noG(s.l))).filter(Boolean);
    $('g-note').textContent = !on ? '' : why.concat(gs.some(Boolean) && !limits ? 'There is no grip figure yet: it needs complete laps with G-force data.' : []).join(' ');
    $('how-g').textContent = !on || !gs.some(Boolean) ? '' : 'G-forces are the car’s own readings, smoothed over 0.15 s.'
      + (limits ? ' Grip used is measured against the most this car has shown on this track, not the tyre’s limit; its trace has gaps where the car was barely braking or cornering.' : '');
    $('gg-wrap').hidden = !showing('g') || !gs.some(Boolean);
    box.replaceChildren();
    if ($('gg-wrap').hidden) return null;
    const S = Math.max(240, Math.min(380, box.clientWidth || 340)), pad = 14;
    let max = 1;
    for (const g of gs) if (g) for (let i = i0; i <= i1; i++) max = Math.max(max, Math.abs(g.lat[i]) || 0, Math.abs(g.lon[i]) || 0);
    /* the limit is drawn at the speed typical of where these laps brake or corner */
    const speeds = [];
    laps.slice(0, 2).forEach((l, j) => { const g = gs[j]; if (g) for (let i = i0; i <= i1; i++) if (g.kind[i]) speeds.push(l.prep.grid.speed[i]); });
    const at = limits && speeds.length ? d3.median(speeds) : null;
    if (at !== null) max = Math.max(max, A.limitAt(limits.lat, at), A.limitAt(limits.brake, at));
    const R = Math.ceil(max * 2.1) / 2;
    /* cornering left is drawn to the left, braking downwards */
    const x = d3.scaleLinear([R, -R], [pad, S - pad]), y = d3.scaleLinear([-R, R], [S - pad, pad]);
    const svg = d3.select(box).append('svg').attr('class', 'sf-svg sf-gg').attr('width', S).attr('height', S).attr('role', 'img')
      .attr('aria-label', 'G-G diagram: lateral against longitudinal g of ' + laps.map((l) => l.name).join(' and ') + '. The figures follow in a table.');
    for (let r = 0.5; r <= R; r += 0.5) svg.append('circle').attr('class', r % 1 ? 'grid minor' : 'grid').attr('cx', x(0)).attr('cy', y(0)).attr('r', x(0) - x(r));
    svg.append('line').attr('class', 'zero').attr('x1', pad).attr('x2', S - pad).attr('y1', y(0)).attr('y2', y(0));
    svg.append('line').attr('class', 'zero').attr('y1', pad).attr('y2', S - pad).attr('x1', x(0)).attr('x2', x(0));
    for (let r = 1; r <= R; r++) svg.append('text').attr('x', x(0) + 3).attr('y', y(-r) - 3).text(r + ' g');
    svg.append('text').attr('x', 0).attr('y', y(0) - 5).text('Left');
    svg.append('text').attr('x', S).attr('y', y(0) - 5).attr('text-anchor', 'end').text('Right');
    svg.append('text').attr('x', x(0) + 4).attr('y', 11).text('Speeding up');
    svg.append('text').attr('x', x(0) + 4).attr('y', S - 2).text('Braking');
    /* A and B as dots on top; the others as thin dashed paths */
    for (const s of sets.slice(2).concat(sets.slice(0, 2))) {
      const g = s.g;
      if (!g) continue;
      const main = s.k < 2;
      let path = '', on = false;
      for (let i = i0; i <= i1; i++) {
        if (Number.isNaN(g.lat[i])) { on = false; continue; }
        path += (main || !on ? 'M' : 'L') + x(g.lat[i]).toFixed(1) + ' ' + y(g.lon[i]).toFixed(1) + (main ? 'h0' : '');
        on = true;
      }
      svg.append('path').attr('class', main ? 'gg-dots' : 'gg-path').attr('d', path).style('stroke', COLORS[s.k]).style('stroke-dasharray', DASH[s.k]);
    }
    if (at !== null) {
      const a = A.limitAt(limits.lat, at), b = A.limitAt(limits.brake, at);
      const pts = d3.range(0, 61).map((k) => [a * Math.cos(Math.PI * k / 60), -b * Math.sin(Math.PI * k / 60)]);
      svg.append('path').attr('class', 'gg-limit').attr('d', d3.line().x((p) => x(p[0])).y((p) => y(p[1]))([[a, 0.5], ...pts, [-a, 0.5]]));
    }
    const marks = sets.map((s) => {
      const m = svg.append('g').attr('class', 'gg-at').style('display', 'none');
      m.append('circle').attr('class', 'marker').attr('r', 5).style('fill', COLORS[s.k]);
      if (extra) m.append('text').attr('x', 7).attr('y', -5).text(LETTERS[s.k]);
      return m;
    });
    const nearest = (ev) => {
      const [px, py] = d3.pointer(ev, svg.node());
      let best = null, near = 24;
      for (const g of gs) if (g) for (let i = i0; i <= i1; i++) { const d = Math.hypot(x(g.lat[i]) - px, y(g.lon[i]) - py); if (d < near) { near = d; best = i; } }
      if (best !== null) point(best);
    };
    svg.on('pointerdown', nearest).on('pointermove', nearest);
    box.append(h('p', { class: 'note gg-key' }, 'One dot per metre of ' + (view.zoom === 'all' ? 'the lap' : 'the zoomed stretch') + (extra ? ' (other laps are dashed lines).' : '.'),
      ...(at === null ? [] : [' Dashed outline: the ', term('grip-limit', 'grip limit'), ' at ' + Math.round(at * speedFactor()) + ' ' + speedUnit() + ', with no top as the engine limits speeding up.'])));
    const sums = gs.slice(0, 2).map((g) => g && A.gripSummary(g, i0, i1));
    const row = (name, key, dp, def) => h('tr', null, h('th', { scope: 'row' }, term(def, name)), ...sums.map((s) => h('td', { text: num(s ? s[key] : null, dp) })));
    const table = h('table', { class: 'data gg-table' }, h('thead', null, h('tr', null, h('th', { scope: 'col', text: '' }), ...['A', 'B'].map((n, j) => h('th', { scope: 'col', title: laps[j].name }, h('span', { class: 'key key' + j }), 'Lap ' + n)))),
      h('tbody', null, row('Peak lateral left, g', 'left', 2), row('Peak lateral right, g', 'right', 2), row('Peak braking, g', 'braking', 2),
        ...(limits ? [row('Grip used braking, %', 'whileBraking', 0, 'grip-used'), row('Braking and turning, %', 'whileBoth', 0), row('Turning, %', 'whileTurning', 0)] : [])));
    box.append(table);
    return {
      show: (i) => gs.forEach((g, j) => { if (g && !Number.isNaN(g.lat[i])) marks[j].attr('transform', 'translate(' + x(g.lat[i]) + ' ' + y(g.lon[i]) + ')').style('display', null); else marks[j].style('display', 'none'); }),
      hide: () => marks.forEach((c) => c.style('display', 'none'))
    };
  }

  /* green for time gained, red for time lost, strongest from half a second */
  const tint = (v) => 'color-mix(in srgb, var(' + (v < 0 ? '--ok' : '--bad') + ') ' + Math.round(Math.min(Math.abs(v) / 0.5, 1) * 32) + '%, transparent)';
  function renderSegments() {
    const r = model.result, table = $('segments-table');
    const used = model.list.filter((s) => model.selected.some((l) => l.session === s));
    const cols = used.flatMap((s) => model.selected.filter((l) => l.session === s));
    const top = h('tr', null, h('th', { rowspan: 2, text: 'Segment', scope: 'col' }),
      h('th', { rowspan: 2, text: 'Available gain (s)' }), h('th', { rowspan: 2, text: 'Best lap' }), h('th', { rowspan: 2, text: 'Reference time (s)' }),
      ...used.map((s) => h('th', { colspan: cols.filter((l) => l.session === s).length, scope: 'colgroup', class: 'group-head' }, h('span', { text: (s.type || 'Session') + ', ' + model.names.get(s.id) }))));
    const second = h('tr', null, ...cols.map((l) => h('th', { text: l.short, title: l.name })));
    let starred = false;
    const most = Math.max(...r.bests.map((x) => x.gain));
    const rows = r.segments.map((s, i) => {
      const best = model.selected.find((l) => l.id === r.bests[i].id);
      const dirty = best.incidents.some((x) => x.d >= s.start && x.d < s.end);
      starred = starred || dirty;
      return h('tr', null, h('th', { scope: 'row', title: Math.round(s.start) + '–' + Math.round(s.end) + ' m' }, goButton('seg:' + i, s.shown, () => goTo('compare', 'seg:' + i))),
        h('td', { class: most >= 0.005 && r.bests[i].gain === most ? 'most' : null, text: num(r.bests[i].gain, 2) }),
        h('td', { text: best.name + (dirty ? ' *' : '') }), h('td', { text: num(r.perLap[r.refId].segments[i].time, 3) }),
        ...cols.map((l) => {
          const v = r.perLap[l.id].segments[i].delta;
          const td = h('td', { text: signed(v, 2) });
          if (Math.abs(v) >= 0.005) td.style.backgroundColor = tint(v);
          return td;
        }));
    });
    keepGo(table, () => table.replaceChildren(h('thead', null, top, second), h('tbody', null, ...rows)));
    let note = 'Lap columns are seconds against the reference lap, ' + model.ref.name + '. Negative (tinted as good) is faster, positive is slower.';
    if (starred) note += ' * that lap had an incident inside this segment.';
    if (conditionsDiffer()) note += ' The compared sessions ran in clearly different track temperature or wind, so small gaps between them may not be driving.';
    $('segments-note').textContent = note;
    $('segments-detected').hidden = model.profile;
    renameRows($('rename-segments-body'), r.segments.map((s) => ({ at: s.start, auto: s.label, shown: s.shown, hint: Math.round(s.start) + '–' + Math.round(s.end) + ' m' })), 'segments');
  }

  function renameRows(box, items, kind) {
    /* re-rendering replaces the inputs, so put keyboard focus back where it was */
    const focused = box.contains(document.activeElement) && document.activeElement.getAttribute('data-auto');
    box.replaceChildren(...items.map((it) => {
      const input = h('input', { type: 'text', maxlength: 40, value: it.shown, 'aria-label': 'Name for ' + it.auto + ' (' + it.hint + ')', 'data-rename': kind, 'data-auto': it.auto });
      input.onchange = () => {
        const names = prefs.names[model.trackKey] || (prefs.names[model.trackKey] = { corners: [], segments: [] });
        const tol = kind === 'corners' ? 40 : 60;
        names[kind] = names[kind].filter((x) => Math.abs(x.at - it.at) >= tol);
        const v = input.value.trim();
        if (v && v !== it.auto) names[kind].push({ at: it.at, name: v });
        savePrefs();
        setTimeout(render, 0);
      };
      return h('label', { class: 'rename-row' }, h('span', { class: 'muted', text: it.auto + ' · ' + it.hint }), input);
    }));
    if (focused) { const again = [...box.querySelectorAll('input')].find((e) => e.getAttribute('data-auto') === focused); if (again) again.focus(); }
  }

  /* [metric, heading, is a speed, decimals] */
  const CORNER_COLS = [['board', 'Brake board (m)', false, 0], ['brake_onset_m', 'Brake point (m)'], ['peak_brake_pct', 'Peak brake (%)'], ['brake_release_m', 'Brake release (m)'], ['turn_in_m', 'Turn-in (m)'],
    ['entry_speed_kmh', 'Entry speed', true], ['min_speed_kmh', 'Min speed', true], ['throttle_pickup_m', 'Throttle pickup (m)'], ['full_throttle_m', 'Full throttle (m)'], ['exit_speed_kmh', 'Exit speed', true],
    ['grip', 'Grip used (%)', false, 0], ['peak_lat_g', 'Peak lateral g', false, 2]];
  const cornerHead = ([, name, sp]) => (sp ? name + ' (' + speedUnit() + ')' : name);
  const CORNER_DEFS = { board: 'board', brake_onset_m: 'brake-point', brake_release_m: 'release', turn_in_m: 'turn-in', entry_speed_kmh: 'entry', throttle_pickup_m: 'pickup', full_throttle_m: 'full', grip: 'grip-used', peak_lat_g: 'peak', corner_s: 'corner-time' };
  function cornerCell(l, t, [key, , sp, dp]) {
    const m = metricsOf(l).turns[t.name];
    if (!m) return '—';
    const g = key === 'grip' || key === 'peak_lat_g' ? cornerGripOf(l, t) : null;
    const v = key === 'board' ? A.brakeBoard(t, m, model.L) : g ? g[key] : m[key];
    return num(v === null ? null : v * (sp ? speedFactor() : 1), dp === undefined ? 1 : dp);
  }

  const cornerTime = (l, t) => metricsOf(l).times[t.name];
  /* one figure of a section, — for what only a corner has */
  function figure(m, [key, , sp, dp]) {
    const v = m && m[key] !== undefined ? m[key] : null;
    return num(v === null ? null : v * (sp ? speedFactor() : 1), dp === undefined ? 1 : dp);
  }

  /* the two laps of the traces side by side: every segment and corner, with the zoomed part highlighted */
  function renderPair() {
    const r = model.result, a = lapById(view.a), b = lapById(view.b), sec = section();
    const figures = sec && [a, b].map((l) => sectionOf(l, sec));
    /* with incomplete laps only there is nothing else to set side by side */
    const both = !!(figures && figures[0] && figures[1]);
    $('pair-title').textContent = (r ? 'Segment times' : 'Section time') + ', lap A against lap B';
    if (!r) {
      $('pair-segments-wrap').hidden = !both;
      $('pair-corners-wrap').hidden = true;
      if (!both) return;
    }
    const [x0, x1] = zoomRange(), [kind, key] = view.zoom.split(':'), zoomed = view.zoom !== 'all';
    const zoomTurn = kind === 'turn' ? r.turns.find((t) => t.name === key) : null;
    const segOn = (s, i) => zoomed && (kind === 'seg' ? i === +key : zoomTurn ? zoomTurn.apexLap >= s.start && zoomTurn.apexLap < s.end : s.start < x1 && s.end > x0);
    const turnOn = (t) => zoomed && (zoomTurn ? t === zoomTurn : t.apexLap >= x0 && t.apexLap < x1);
    const lapHead = (l, i, text) => h('th', { scope: 'col', title: l.name + (l.partial ? ', incomplete. ' + metres(l) : '') }, h('span', { class: 'key key' + i }), text);
    const gap = (v) => {
      if (v === null) return h('td', { text: '—' });
      const td = h('td', { text: signed(v, 3) });
      if (Math.abs(v) >= 0.0005) td.style.backgroundColor = tint(v);
      return td;
    };
    /* null where an incomplete lap didn't cover the ground; it has no whole-lap time either */
    const segments = r ? r.segments : [], parts = new Map([a, b].map((l) => [l, r ? metricsOf(l).segments : []]));
    const time = (l, i) => (parts.get(l)[i] ? parts.get(l)[i].time : null);
    const total = (l) => (l.partial ? null : r.segments.reduce((sum, s, i) => sum + time(l, i), 0));
    const minus = (q, p) => (q === null || p === null ? null : q - p);
    const own = (j) => (figures[j] ? figures[j].time : null);
    const sectionRow = (...cells) => h('tr', { class: 'sf-ref section-row' }, h('th', { scope: 'row', text: 'Section', title: stretch(sec) }), ...cells);
    keepGo($('pair-segments'), () => $('pair-segments').replaceChildren(
      h('thead', null, h('tr', null, h('th', { text: 'Segment', scope: 'col' }), lapHead(a, 0, 'A: ' + a.name + ' (s)'), lapHead(b, 1, 'B: ' + b.name + ' (s)'), headCell('gap', 'B − A (s)'))),
      h('tbody', null, sec && sectionRow(h('td', { text: num(own(0), 3) }), h('td', { text: num(own(1), 3) }), gap(minus(own(1), own(0)))),
        ...segments.map((s, i) => h('tr', { class: segOn(s, i) ? 'sf-ref' : null }, h('th', { scope: 'row' }, goButton('seg:' + i, s.shown, () => toTraces('seg:' + i))),
          h('td', { text: num(time(a, i), 3) }), h('td', { text: num(time(b, i), 3) }), gap(minus(time(b, i), time(a, i))))),
        r && h('tr', { class: 'total' }, h('th', { scope: 'row', text: 'Whole lap' }), h('td', { text: num(total(a), 3) }), h('td', { text: num(total(b), 3) }), gap(minus(total(b), total(a)))))));
    if (!r) return;

    $('pair-corners-wrap').hidden = !r.turns.length;
    /* the two laps of one figure */
    const two = (key, first, second) => [h('td', { class: classes('pair-a', pairClass(key)), text: first }), h('td', { class: pairClass(key), text: second })];
    keepGo($('pair-corners'), () => $('pair-corners').replaceChildren(
      h('thead', null,
        h('tr', null, h('th', { rowspan: 2, text: model.profile ? 'Turn' : 'Detected corner', scope: 'col' }), headCell('corner-time', 'Corner time (s)', { colspan: 3, scope: 'colgroup', class: 'pair-a' }),
          ...CORNER_COLS.map((c) => headCell(CORNER_DEFS[c[0]], cornerHead(c), { colspan: 2, scope: 'colgroup', class: classes('pair-a', pairClass(c[0])) }))),
        h('tr', null, lapHead(a, 0, 'A'), lapHead(b, 1, 'B'), h('th', { scope: 'col', text: 'B − A' }), ...CORNER_COLS.flatMap((c) => [lapHead(a, 0, 'A'), lapHead(b, 1, 'B')].map((th) => {
          if (pairClass(c[0])) th.className = pairClass(c[0]);
          return th;
        })))),
      h('tbody', null, sec && sectionRow(h('td', { class: 'pair-a', text: num(own(0), 3) }), h('td', { text: num(own(1), 3) }), gap(minus(own(1), own(0))),
        ...CORNER_COLS.flatMap((c) => two(c[0], figure(figures[0], c), figure(figures[1], c)))),
      ...r.turns.map((t) => h('tr', { class: turnOn(t) ? 'sf-ref' : null }, h('th', { scope: 'row' }, goButton('turn:' + t.name, t.label, () => toTraces('turn:' + t.name))),
        h('td', { class: 'pair-a', text: num(cornerTime(a, t), 3) }), h('td', { text: num(cornerTime(b, t), 3) }), gap(minus(cornerTime(b, t), cornerTime(a, t))),
        ...CORNER_COLS.flatMap((c) => two(c[0], cornerCell(a, t, c), cornerCell(b, t, c))))))));
  }

  /* one sentence on where lap A or B leaves most grip unused against the quickest through this corner, if it is much */
  const PHASE = { straight: 'braking before turn-in', trail: 'braking into the turn', mid: 'off the brakes and not yet back on the throttle' };
  function shortfall(t, quickest) {
    if (!quickest) return '';
    const info = (l) => { const g = cornerGripOf(l, t); return g && g.use ? { P: l.prep, m: metricsOf(l).turns[t.name], use: g.use, time: cornerTime(l, t) } : null; };
    const best = info(quickest);
    if (!best) return '';
    let worst = null;
    for (const l of new Set([lapById(view.a), lapById(view.b)])) {
      const mine = !l.guest && l.id !== quickest.id && cornerTime(l, t) !== null && info(l), s = mine && A.gripShortfall(t, best, mine);
      if (s && (!worst || s.best - s.lap > worst.s.best - worst.s.lap)) worst = { l, s };
    }
    if (!worst) return '';
    const { l, s } = worst, at = (v) => Math.round(((v % model.L) + model.L) % model.L);
    return l.name + ' uses less grip than the quickest through ' + t.label + ', ' + quickest.name + ', while ' + PHASE[s.phase] + ' (' + at(s.from) + '–' + at(s.to) + ' m): '
      + Math.round(s.lap) + '% of the limit against ' + Math.round(s.best) + '%.';
  }

  /* the first five rows as sorted, and laps A, B and the reference wherever they come; the rest on request */
  function fewRows(order) {
    const keep = new Set([...order.slice(0, 5), lapById(view.a), lapById(view.b), model.ref]);
    const few = order.filter((l) => keep.has(l));
    $('corner-rows').hidden = few.length === order.length;
    $('corner-rows').textContent = prefs.allRows ? 'Show fewer' : 'Show all ' + order.length + ' laps';
    return prefs.allRows ? order : few;
  }
  /* which columns a narrow screen leaves out until asked */
  const MAIN_COLS = ['brake_onset_m', 'min_speed_kmh', 'exit_speed_kmh'];
  const colClass = (key) => (MAIN_COLS.includes(key) ? null : 'extra-col');
  /* two laps side by side take two columns each: the brake point only where it fits */
  const pairClass = (key) => (key === 'brake_onset_m' ? 'fits-col' : colClass(key));
  const classes = (...names) => names.filter(Boolean).join(' ') || null;
  function showColumns() {
    $('loaded').classList.toggle('all-cols', !!prefs.moreCols);
    for (const b of document.querySelectorAll('.more-cols')) b.textContent = prefs.moreCols ? 'Fewer columns' : 'More columns';
  }

  function renderCorners() {
    const r = model.result;
    const word = model.profile ? 'Turn' : 'Detected corner', picked = section();
    /* while zoomed to a segment or a section it takes the place of the selected corner, which is kept for afterwards */
    const seg = view.zoom.startsWith('seg:') ? r.segments[+view.zoom.slice(4)] : null, sec = picked || (seg && [seg.start, seg.end]) || null;
    $('turn-label').textContent = word + (picked ? ', segment or section' : ' or segment');
    $('corners-title').textContent = seg ? 'Segment ' + seg.shown : picked ? 'Picked section' : 'Corner by corner';
    const choices = r.turns.map((t) => [t.name, t.label, 'Corners']).concat(r.segments.map((s, i) => ['seg:' + i, s.shown, 'Segments']));
    if (picked) choices.push(['section', 'Section ' + stretch(picked), 'Picked on the traces']);
    fillSelect($('turn'), choices, picked ? 'section' : seg ? view.zoom : view.turn);
    $('corners-detected').hidden = model.profile;
    const t = sec ? null : r.turns.find((x) => x.name === view.turn);
    $('nocorners').hidden = !!t || !!sec;
    $('turn-show').hidden = !t && !sec;
    $('rename-corners').hidden = !!sec;
    const table = $('corners-table');
    renderSlips(t, sec, seg);
    renderDownshifts(t, sec, seg);
    renderQuicker();
    $('corner-sort').hidden = !t && !sec;
    $('corner-best').textContent = '';
    $('corner-typical').textContent = '';
    $('corner-grip').textContent = '';
    $('corner-tools').hidden = !t && !sec;
    if (!t && !sec) { table.replaceChildren(); return; }
    const byCorner = prefs.cornerSort !== 'lap';
    $('sort-corner').checked = byCorner; $('sort-lap').checked = !byCorner;
    $('sort-corner-text').textContent = seg ? 'Segment time' : sec ? 'Section time' : 'Corner time';
    if (sec) return renderSectionTable(sec, byCorner, seg);
    /* quickest first through the corner; laps without a time go last, and equal times keep lap-time order */
    const ranked = model.byTime.filter((l) => cornerTime(l, t) !== null).sort((a, b) => cornerTime(a, t) - cornerTime(b, t));
    const best = ranked.length ? cornerTime(ranked[0], t) : null;
    const order = byCorner ? ranked.concat(model.byTime.filter((l) => cornerTime(l, t) === null)) : model.byTime;
    if (ranked.length) $('corner-best').textContent = 'Quickest through ' + t.label + ': ' + ranked[0].name + ', ' + best.toFixed(3) + ' s'
      + (ranked.length > 1 ? ', ' + (cornerTime(ranked[1], t) - best).toFixed(3) + ' s ahead of the next.' : '.');
    const head = h('tr', null, headCell(null, 'Lap'), headCell('corner-time', 'Corner time (s)'), headCell(null, 'Gap to best (s)', { class: 'extra-col' }), headCell(null, 'Lap time (s)', { class: 'extra-col' }),
      ...CORNER_COLS.map((c) => headCell(CORNER_DEFS[c[0]], cornerHead(c), { class: colClass(c[0]) })));
    const rows = fewRows(order).map((l) => {
      const v = cornerTime(l, t), fastest = v !== null && v - best < 0.0005;
      return h('tr', { class: l.id === r.refId ? 'sf-ref' : null }, h('th', { scope: 'row', text: l.name }),
        h('td', { class: fastest ? 'quickest' : null }, num(v, 3), fastest ? h('span', { class: 'best-mark', text: 'best' }) : null),
        h('td', { class: 'extra-col', text: v === null ? '—' : signed(v - best, 3) }), h('td', { class: 'extra-col', text: l.time.toFixed(3) }),
        ...CORNER_COLS.map((c) => h('td', { class: colClass(c[0]), text: cornerCell(l, t, c) })));
    });
    table.replaceChildren(h('thead', null, head), h('tbody', null, ...rows));
    $('corner-grip').textContent = shortfall(t, ranked[0]);
    $('corners-note').textContent = 'Rows are sorted by ' + (byCorner ? 'corner time' : 'lap time') + '; the reference lap, ' + model.ref.name + ', is highlighted. '
      + (t.gate ? 'Corner time runs from ' + Math.round(((t.gate[0] % model.L) + model.L) % model.L) + ' m to ' + Math.round(((t.gate[1] % model.L) + model.L) % model.L) + ' m, the same for every lap. ' : '')
      + 'Entry speed is at ' + Math.round(((t.entry % model.L) + model.L) % model.L) + ' m, where the bend begins on the reference lap. Brake board counts metres left to '
      + (t.board.from === 'turn_in' ? 'the reference lap’s turn-in' : 'the start of the bend') + ' at ' + Math.round(t.board.m) + ' m. The other distances are from the start/finish line. — means the event didn’t occur or couldn’t be detected.';
    renameRows($('rename-corners-body'), r.turns.map((u) => ({ at: u.apexLap, auto: u.name, shown: u.label, hint: 'apex ' + u.apexLap + ' m' })), 'corners');
  }

  /* the ticked laps through the section: the same things as for a corner */
  const SECTION_COLS = [['brake_onset_m', 'Brake point (m)'], ['peak_brake_pct', 'Peak brake (%)'], ['brake_release_m', 'Brake release (m)'], ['entry_speed_kmh', 'Entry speed', true],
    ['min_speed_kmh', 'Min speed', true], ['exit_speed_kmh', 'Exit speed', true], ['throttle_pickup_m', 'Throttle pickup (m)'], ['full_throttle_m', 'Full throttle (m)'],
    ['braking_s', 'Braking (s)', false, 2], ['coasting_s', 'Coasting (s)', false, 2], ['grip', 'Grip used (%)', false, 0], ['peak_lat_g', 'Peak lateral g', false, 2]];
  function renderSectionTable(sec, byTime, seg) {
    const word = seg ? 'segment' : 'section', Word = seg ? 'Segment' : 'Section';
    const r = model.result, laps = model.byTime, of = new Map(laps.map((l) => [l, sectionOf(l, sec)]));
    const time = (l) => of.get(l).time;
    const ranked = laps.slice().sort((a, b) => time(a) - time(b)), best = time(ranked[0]);
    $('corner-best').textContent = 'Quickest through this ' + word + ': ' + ranked[0].name + ', ' + best.toFixed(3) + ' s'
      + (ranked.length > 1 ? ', ' + (time(ranked[1]) - best).toFixed(3) + ' s ahead of the next.' : '.');
    const times = laps.map(time);
    if (times.length >= 3) $('corner-typical').textContent = 'Typical ' + A.median(times).toFixed(2) + ' s, spread ' + A.sampleSd(times).toFixed(2) + ' s over ' + times.length + ' laps.';
    /* no definitions on entry and exit speed: theirs are a corner's */
    const defs = { brake_onset_m: 'brake-point', brake_release_m: 'release', throttle_pickup_m: 'pickup', full_throttle_m: 'full', grip: 'grip-used', peak_lat_g: 'peak' };
    const head = h('tr', null, headCell(null, 'Lap'), headCell(seg ? null : 'section', Word + ' time (s)'), headCell(null, 'Gap to best (s)', { class: 'extra-col' }), headCell(null, 'Lap time (s)', { class: 'extra-col' }),
      ...SECTION_COLS.map((c) => headCell(defs[c[0]] || null, cornerHead(c), { class: colClass(c[0]) })));
    const rows = fewRows(byTime ? ranked : laps).map((l) => {
      const v = time(l), fastest = v - best < 0.0005;
      return h('tr', { class: l.id === r.refId ? 'sf-ref' : null }, h('th', { scope: 'row', text: l.name }),
        h('td', { class: fastest ? 'quickest' : null }, num(v, 3), fastest ? h('span', { class: 'best-mark', text: 'best' }) : null),
        h('td', { class: 'extra-col', text: signed(v - best, 3) }), h('td', { class: 'extra-col', text: l.time.toFixed(3) }),
        ...SECTION_COLS.map((c) => h('td', { class: colClass(c[0]), text: figure(of.get(l), c) })));
    });
    $('corners-table').replaceChildren(h('thead', null, head), h('tbody', null, ...rows));
    $('corners-note').textContent = 'Rows are sorted by ' + (byTime ? word + ' time' : 'lap time') + '; the reference lap, ' + model.ref.name + ', is highlighted. The ' + word + ' runs from '
      + Math.round(sec[0]) + ' m to ' + Math.round(sec[1]) + ' m; entry speed is at its start, exit speed at its end. Brake point, peak brake and release are those of the heaviest braking that starts in the ' + word + ', '
      + 'by pressure over time; release is blank if it comes after the end. Throttle pickup and full throttle are looked for after that braking, or after the slowest point. Distances are from the start/finish line. — means the event didn’t occur or couldn’t be detected.';
  }

  /* ---------- locks and slides by corner, on every complete lap: many a lap with a lock isn't ticked ---------- */
  function renderSlips(t, sec, seg) {
    $('slips').hidden = !t && !sec;
    if (!t && !sec) return;
    const r = model.result, L = model.L;
    const laps = model.laps.slice().sort((a, b) => model.list.indexOf(a.session) - model.list.indexOf(b.session) || a.lap.num - b.lap.num)
      .map((l) => ({ l, events: slipsOf(l.lap), unsure: noUnder(l) }));
    const have = laps.filter((x) => x.events).map((x) => Object.assign(x, { corners: A.slipCorners(x.events, r.turns, L) }));
    const lack = laps.filter((x) => !x.events), old = lack.filter((x) => stale(x.l.session)).length;
    const over = A.slipOverview(have.map((x) => x.corners), r.turns), any = over.some(Boolean);
    const count = (n) => n + ' lap' + (n === 1 ? '' : 's'), secs = (v) => (v < 9.95 ? v.toFixed(1) : String(Math.round(v))) + ' s';
    const rest = [];
    if (old) rest.push(have.length ? 'Import again to see locks and slides on ' + count(old) + '.' : 'Import these sessions again to see locks and slides: they were imported by an older version of the app.');
    if (lack.length > old) rest.push(have.length ? count(lack.length - old) + ' without wheel speed data ' + (lack.length - old === 1 ? 'is' : 'are') + ' left out.' : 'These recordings don’t hold the wheel speeds and velocity needed to find locks and slides.');
    /* understeer can be unknown on laps that have everything else */
    const judged = have.filter((x) => !x.unsure).length, unjudged = have.filter((x) => x.unsure);
    if (have.length && !judged) rest.push('Understeer is unknown: ' + unjudged[0].unsure + '.');
    else if (unjudged.length) rest.push('Understeer is unknown on ' + count(unjudged.length) + ': ' + unjudged[0].unsure + '.');
    if (have.length && !any) rest.unshift('No wheel locked or spun, and the car didn’t slide' + (judged ? ' or understeer' : '') + ', past these thresholds on ' + (have.length === 1 ? 'the lap' : 'the ' + have.length + ' laps') + ' checked.');
    $('slip-summary').textContent = rest.join(' ');

    const lead = A.slipLead(over, r.turns, have.length);
    $('slip-lead').textContent = !lead ? '' : 'The front wheels locked most at ' + r.turns[lead.turn].label + ': on ' + lead.laps + ' of ' + count(have.length) + ', ' + lead.wheel + ' the most, ' + secs(lead.seconds) + ' in all.'
      + (lead.inside ? ' That is the inside front there, which carries the least load, so this usually means still braking hard while turning in.' : '');

    const under = A.understeerLead(over);
    $('under-lead').textContent = !under ? '' : 'Understeer lasted longest at ' + r.turns[under.turn].label + ': on ' + under.laps + ' of ' + count(judged) + ', ' + secs(under.seconds) + ' in all. It is usually from entering too fast or adding steering after the front has let go; slower in, or less steering, often turns the car better.';

    const head = (first) => h('thead', null, h('tr', null, h('th', { scope: 'col', text: first }), ...A.SLIP_KINDS.map((k) => h('th', { scope: 'col' }, slipKey(k, SLIPS[k][2])))));
    const focused = document.activeElement && document.activeElement.getAttribute('data-slip-turn');
    /* each lap's events in the section, added up as a corner's are; and over the laps */
    const here = sec && new Map(have.map((x) => [x.l, A.sectionSlips(x.events, sec[0], sec[1])]));
    const picked = sec && A.slipOverview([...here.values()].map((c) => [c]), [null])[0];
    const cells = (o) => A.SLIP_KINDS.map((k) => {
      const c = o[k], of = k === 'understeer' ? judged : have.length;
      if (!c) return h('td', { text: of ? '—' : 'unknown' });
      return h('td', null, c.laps + ' of ' + of, h('span', { class: 'muted small slip-sub', text: (c.wheel ? c.wheel + ', ' : '') + secs(c.seconds) }));
    });
    $('slip-over-scroll').hidden = !any && !picked;
    $('slip-over').replaceChildren(head(model.profile ? 'Turn' : 'Corner'), h('tbody', null,
      sec && h('tr', { class: 'sf-ref section-row' }, h('th', { scope: 'row', text: seg ? 'Segment' : 'Section', title: stretch(sec) }), ...cells(picked || {})),
      ...r.turns.map((u, i) => over[i] && h('tr', { class: u === t ? 'sf-ref' : null },
        h('th', { scope: 'row' }, h('button', { type: 'button', class: 'slip-turn', 'data-slip-turn': u.name, 'aria-current': u === t ? 'true' : null, text: u.label, onclick: () => selectCorner(u.name) })),
        ...cells(over[i]))).filter(Boolean)));
    if (focused) { const again = [...$('slip-over').querySelectorAll('button')].find((e) => e.getAttribute('data-slip-turn') === focused); if (again) again.focus({ preventScroll: true }); }

    const turn = r.turns.indexOf(t);
    /* a lap's events at this corner, or in the section; null where it has no wheel speeds */
    const at = (x) => (x.corners ? (sec ? here.get(x.l) : x.corners[turn]) || {} : null);
    const hit = (x) => !!at(x) && A.SLIP_KINDS.some((k) => at(x)[k]);
    /* the laps with something to say: an event, or something not known */
    const shown = laps.filter((x) => hit(x) || !x.corners || x.unsure), withAny = laps.filter(hit).length, clear = laps.length - shown.length;
    $('slip-title').textContent = (seg ? seg.shown : sec ? 'Section ' + stretch(sec) : t.label) + ', lap by lap · ' + withAny + ' of ' + count(laps.length) + ' with any';
    $('slip-details').hidden = !withAny;
    $('slip-none').textContent = clear ? count(clear) + ' had none.' : '';
    $('slip-none').hidden = !clear;
    $('slip-laps').replaceChildren(head('Lap'), h('tbody', null, ...shown.map((x) => [x, at(x)]).map(([{ l, unsure }, events]) => h('tr', { class: l.id === r.refId ? 'sf-ref' : null }, h('th', { scope: 'row', text: l.name }),
      ...(!events ? [h('td', { colspan: A.SLIP_KINDS.length, class: 'slip-none', text: stale(l.session) ? 'Import again' : 'No wheel speed data' })] : A.SLIP_KINDS.map((k) => {
        const c = events[k];
        if (k === 'understeer') return h('td', { title: unsure ? 'Unknown: ' + unsure : null, text: unsure ? 'unknown' : !c ? '—' : secs(c.seconds) + ' +' + Math.round((c.worst - 1) * 100) + '%' });
        return h('td', { text: !c ? '—' : secs(c.seconds) + (c.wheel ? ' ' + c.wheel : (c.worst >= 90 ? ', spun ' : ', ') + Math.round(c.worst) + '°') });
      }))))));
  }

  /* ---------- downshifts into one corner, on every lap of the track and car ---------- */
  function renderDownshifts(t, sec, seg) {
    const table = $('shift-table');
    $('shifts').hidden = !t && !sec;
    table.replaceChildren();
    if (!t && !sec) return;
    const r = model.result, L = model.L, turn = r.turns.indexOf(t), top = corneringLimit();
    $('shift-title').replaceChildren(term('downshift', 'Downshifts'), ', ' + (seg ? 'segment ' + seg.shown : sec ? 'section ' + stretch(sec) : t.label));
    $('all-shifts').checked = prefs.allShifts;
    const exit = sec ? sec[1] : ((t.exit % L) + L) % L;
    const where = seg ? 'in this segment' : sec ? 'in this section' : 'before this corner';
    const all = model.laps.concat(model.partials);
    const order = (a, b) => model.list.indexOf(a.session) - model.list.indexOf(b.session) || a.lap.num - b.lap.num || (a.lap.from || 0) - (b.lap.from || 0);
    /* an incomplete lap belongs here if it shifted here or drove the whole corner, or section */
    const [from, to] = sec || [Math.min(t.win[0], t.bw ? t.bw[0] : t.win[0]), Math.max(t.exit, t.win[1])];
    const here = (v) => (sec ? v.m >= sec[0] && v.m < sec[1] : A.cornerAfter(v.m, r.turns, L) === turn);
    const geared = all.filter((l) => l.lap.s.gear);
    const listed = geared.sort(order).map((l) => ({ l, shifts: shiftsOf(l.lap).filter(here) }))
      .filter(({ l, shifts }) => !l.partial || shifts.length || (l.lap.from <= Math.max(0, from) && l.lap.to >= Math.min(L, to)));
    const flagged = (v) => A.classifyShift(v, top) === 'turning-braking';
    /* a lap without g readings can't be checked, so it is never counted as clean */
    const checked = top === null ? [] : listed.filter((x) => A.gForces(x.l.lap));
    const risky = checked.filter((x) => x.shifts.some(flagged));
    const unread = listed.filter((x) => !A.gForces(x.l.lap));
    const old = unread.filter((x) => stale(x.l.session)).length, never = unread.length - old, laps = (n) => n + ' lap' + (n === 1 ? '' : 's');
    const note = $('shift-note'), summary = $('shift-summary');
    const any = listed.some((x) => x.shifts.length);
    $('shift-details').hidden = !any;
    const without = all.length - geared.length;
    note.textContent = !geared.length ? '' : (without ? without + (without === 1 ? ' lap without gear data is' : ' laps without gear data are') + ' left out. ' : '')
      + (any ? 'Every lap of this track and car, ticked or not, with ' + (prefs.allShifts ? 'all its downshifts' : 'its first flagged downshift, or its last if none is flagged') + '.'
        + (top === null ? '' : ' Turning means at least ' + (A.TURNING_SHARE * top).toFixed(2) + ' g, half of the ' + top.toFixed(2) + ' g these laps reach.') : '');
    /* what couldn't be checked, and what would help */
    const rest = [];
    if (old) rest.push('Import again to check ' + laps(old) + '.');
    if (never) rest.push('This recording has no G-force data' + (never < listed.length ? ', so ' + laps(never) + (never === 1 ? ' isn’t' : ' aren’t') + ' checked.' : '.'));
    if (!checked.length && !unread.length) rest.push('Turning can’t be checked without a complete lap with G-force data.');
    const count = checked.length ? [risky.length + ' of ' + checked.length + (checked.length < listed.length ? ' lap' + (checked.length === 1 ? '' : 's') + ' with G-force data' : ' listed lap' + (checked.length === 1 ? '' : 's'))
      + ' downshifted while turning and braking ' + where + '.'] : [];
    summary.textContent = !geared.length ? 'These recordings have no gear data.' : !any ? 'No lap downshifts ' + where + '.' + (note.textContent ? ' ' + note.textContent : '') : count.concat(rest).join(' ');
    if (!any) return;

    /* did the lap record an incident between the shift and 150 m past the exit, which may be on the next lap */
    const incident = (l, v) => {
      const end = v.m + ((((exit - v.m) % L) + L) % L) + 150;
      const next = end > L && all.find((x) => x.session === l.session && x.lap.num === l.lap.num + 1);
      return l.incidents.some((x) => x.d >= v.m && x.d <= end) || !!(next && next.incidents.some((x) => x.d <= end - L));
    };
    /* a board counts down to one corner's turn-in, so a section has none */
    const board = (x) => (sec ? [] : [x]);
    const kv = speedFactor(), heads = ['Lap', 'Shift', 'Point (m)', ...board('Board (m)'), 'Speed (' + speedUnit() + ')', 'Steering (°)', 'Cornering (g)', 'Brake (%)', 'While turning', 'Incident', 'Flags'];
    const hidden = (i) => (/^(Board|Steering|Cornering|Brake|Incident)/.test(heads[i]) ? 'extra-col' : null);
    const body = [];
    let session = null;
    for (const { l, shifts } of listed) {
      if (l.session !== session) {
        session = l.session;
        body.push(h('tr', { class: 'session-row' }, h('th', { scope: 'colgroup', colspan: heads.length }, h('span', { text: (session.type || 'Session') + ', ' + model.names.get(session.id) }))));
      }
      const rows = shifts.length ? (prefs.allShifts ? shifts : [shifts.find(flagged) || shifts[shifts.length - 1]]) : [null];
      const flags = [...(l.partial ? ['incomplete'] : l.flags), ...(!l.partial && !l.selected ? ['unticked'] : [])];
      rows.forEach((v, i) => {
        const kind = v && A.classifyShift(v, top);
        const cells = !v ? Array.from({ length: heads.length - 2 }, () => h('td', { text: '—' })) : [
          v.from + '→' + v.to, num(v.m, 0), ...board(sec ? null : num(A.brakeBoard(t, { brake_onset_m: v.m }, L), 0)), num(v.speed * kv, 0), num(v.steer === null ? null : Math.round(v.steer) || 0, 0), num(v.g, 2), num(v.brake, 0),
          kind === 'turning-braking' ? 'Turning + braking' : kind === 'turning' ? 'Turning' : '—', incident(l, v) ? 'yes' : '—'].map((text) => h('td', { text }));
        cells.forEach((td, j) => { if (hidden(j + 1)) td.className = hidden(j + 1); });
        if (kind === 'turning-braking') cells[heads.indexOf('While turning') - 1].className = 'risk';
        body.push(h('tr', null, i ? null : h('th', { scope: 'row', rowspan: rows.length > 1 ? rows.length : null, text: l.short, title: l.name }), ...cells,
          i ? null : h('td', { class: 'flags', rowspan: rows.length > 1 ? rows.length : null }, ...flags.map((x) => h('span', { class: 'flag flag-' + x, text: x })))));
      });
    }
    const defs = [null, null, null, ...board('board'), null, null, 'shift-g', null, 'shift-risk', 'shift-incident', 'flags'];
    table.replaceChildren(h('thead', null, h('tr', null, ...heads.map((text, i) => headCell(defs[i], text, { class: hidden(i) })))), h('tbody', null, ...body));
  }

  /* ---------- consistency ---------- */
  const CONSIST_COLS = [['corner_s', 'Corner time', false, 's', 3], ['board', 'Brake point', false], ['turn_in_m', 'Turn-in', false], ['entry_speed_kmh', 'Entry speed', true], ['min_speed_kmh', 'Min speed', true], ['throttle_pickup_m', 'Throttle pickup', false], ['exit_speed_kmh', 'Exit speed', true]];
  /* the brake point is a board's distance here */
  const consistClass = (key) => (key === 'corner_s' || key === 'board' ? null : colClass(key));
  function renderConsistency() {
    const r = model.result;
    const used = model.list.map((s) => ({ s, laps: model.selected.filter((l) => l.session === s) })).filter((u) => u.laps.length);
    /* mixing sessions mixes conditions, so start with the one that has the most laps */
    const most = used.reduce((a, b) => (b.laps.length >= a.laps.length ? b : a));
    if (view.consist !== null && view.consist !== 'all' && !used.some((u) => u.s.id === view.consist)) view.consist = null;
    const pick = view.consist === null ? most.s.id : view.consist;
    const count = (n) => n + (n === 1 ? ' lap' : ' laps');
    fillSelect($('consist-laps'), [['all', 'All ticked laps (' + model.selected.length + ')'], ...used.map((u) => [u.s.id, (u.s.type || 'Session') + ', ' + model.names.get(u.s.id) + ' (' + count(u.laps.length) + ')'])], pick);
    const laps = pick === 'all' ? model.selected : used.find((u) => u.s.id === pick).laps;
    const few = laps.length < 3;
    $('consist-few').hidden = !few;
    $('consist-body').hidden = few;
    if (few) { $('consist-segments').replaceChildren(); $('consist-corners').replaceChildren(); $('consist-lead').textContent = ''; return; }
    const c = A.consistency(r, laps.map((l) => l.id), model.L);

    let worst = 0;
    c.segments.forEach((s, i) => { if (s.loss > c.segments[worst].loss) worst = i; });
    $('consist-lead').textContent = c.segments[worst].loss < 0.005 ? 'Every segment’s typical time matches its best.'
      : 'The largest typical loss is in ' + r.segments[worst].shown + ': ' + c.segments[worst].loss.toFixed(2) + ' s between the typical pass and the best.';
    const scale = Math.max(0.2, c.segments[worst].loss);
    const sum = (k) => c.segments.reduce((a, s) => a + s[k], 0);
    keepGo($('consist-segments'), () => $('consist-segments').replaceChildren(
      h('thead', null, h('tr', null, headCell(null, 'Segment'), headCell(null, 'Best (s)'), headCell('typical', 'Typical (s)'), headCell('typical', 'Typical loss (s)'), headCell('spread', 'Spread ± (s)'))),
      h('tbody', null, ...c.segments.map((s, i) => {
        const loss = h('td', { text: s.loss.toFixed(2) });
        if (s.loss >= 0.005) loss.style.backgroundColor = 'color-mix(in srgb, var(--bad) ' + Math.round(s.loss / scale * 32) + '%, transparent)';
        return h('tr', null, h('th', { scope: 'row' }, goButton('seg:' + i, r.segments[i].shown, () => goTo('compare', 'seg:' + i))), h('td', { text: s.best.toFixed(3) }), h('td', { text: s.median.toFixed(3) }), loss, h('td', { text: num(s.sd, 3) }));
      }),
      h('tr', { class: 'total' }, h('th', { scope: 'row', text: 'Total' }), h('td', { text: sum('best').toFixed(3) }), h('td', { text: sum('median').toFixed(3) }), h('td', { text: sum('loss').toFixed(2) }), h('td')))));

    $('consist-corners-wrap').hidden = !r.turns.length;
    keepGo($('consist-corners'), () => $('consist-corners').replaceChildren(
      h('thead', null, h('tr', null, h('th', { scope: 'col', text: model.profile ? 'Turn' : 'Detected corner' }), ...CONSIST_COLS.map(([key, name, sp, unit]) => headCell(key === 'board' ? 'brake-point' : CORNER_DEFS[key], name + ' ± (' + (sp ? speedUnit() : unit || 'm') + ')', { class: consistClass(key) })))),
      h('tbody', null, ...r.turns.map((t, i) => h('tr', null, h('th', { scope: 'row' }, goButton('turn:' + t.name, t.label, () => goTo('corners', 'turn:' + t.name))), ...CONSIST_COLS.map(([key, , sp, , dp]) => {
        const v = c.corners[i][key], part = v.n < laps.length;
        return h('td', { class: consistClass(key), text: num(v.sd === null ? null : v.sd * (sp ? speedFactor() : 1), dp || 1) + (part ? ' *' : ''), title: part ? 'Found on ' + v.n + ' of ' + laps.length + ' laps' : null });
      }))))));
  }

  /* ---------- fuel and stints: every complete lap of one session, whatever is ticked ---------- */
  let fuel = null, hideFuel = null;
  function renderFuel() {
    const list = model.list.filter((s) => s.laps.length);
    if (!list.length) return;
    if (view.fuel !== null && !list.some((s) => s.id === view.fuel)) view.fuel = null;
    /* as a guest isn't one of the laps compared, the reference lap stands in for it */
    const onA = model.result && model.pool.find((l) => l.id === view.a), lapA = onA && onA.guest ? model.ref : onA;
    const s = list.find((x) => x.id === view.fuel) || (lapA && list.includes(lapA.session) && lapA.session) || list[list.length - 1];
    fillSelect($('fuel-session'), list.map((x) => [x.id, (x.type || 'Session') + ', ' + model.names.get(x.id)]), s.id);
    const laps = model.laps.filter((l) => l.session === s);
    const stints = A.stints(s.laps), use = A.fuelUse(s.laps);
    const pace = new Set(stints.flatMap((t) => t.pace));
    const times = (pace.size ? [...pace] : s.laps.filter((l) => !l.flags.pit && !l.flags.stop && !l.flags.reset && !l.flags.invalid)).map((l) => l.official);
    fuel = { s, laps, stints, use, pace, lapTime: A.median(times) };
    $('fuel-none').hidden = !!use;
    const keys = (g) => ranges(g.map((l) => l.num));
    $('stint-table').replaceChildren(
      h('thead', null, h('tr', null, headCell('stint', 'Stint'), headCell(null, 'Laps'), headCell(null, 'Fuel at start (L)'), headCell(null, 'Fuel per lap (L)'), headCell('typical', 'Typical lap'), headCell('trend', 'Trend (s/lap)'))),
      h('tbody', null, ...stints.map((t, i) => h('tr', null, h('th', { scope: 'row', text: String(i + 1) }), h('td', { text: keys(t.laps) }),
        h('td', { text: num(t.fuelStart, 1) }), h('td', { text: num(t.perLap, 2) }), h('td', { text: t.typical === null ? '—' : lapTime(t.typical) }),
        h('td', { text: t.trend === null ? '—' : signed(t.trend, 3) })))));
    for (const [id, key] of [['race-length', 'raceLength'], ['race-unit', 'raceUnit'], ['race-spare', 'spareLaps']]) if (document.activeElement !== $(id)) $(id).value = prefs[key];
    renderRace();
    drawFuel();
  }

  function renderRace() {
    const out = $('race-out'), { use, lapTime: typical } = fuel;
    const length = prefs.raceLength.trim() === '' ? NaN : Number(prefs.raceLength);
    const spare = prefs.spareLaps.trim() === '' ? NaN : Number(prefs.spareLaps);
    const timed = prefs.raceUnit === 'minutes';
    const say = (text) => { out.textContent = text; };
    if (!use) return say('This session records no fuel use, so no fuel figure can be given.');
    /* a number box holding something that isn't a number reads as empty */
    if (!(length > 0)) return say('Enter a race length above zero.');
    if (!(spare >= 0)) return say('Enter spare laps: zero or more.');
    const plan = (perLap) => A.fuelPlan({ laps: timed ? undefined : length, minutes: timed ? length : undefined, lapTime: typical, perLap, margin: spare });
    const mean = plan(use.mean), high = plan(use.max);
    if (!mean) return say('No usable lap time in this session, so enter the race length in laps.');
    say('Fuel needed: ' + mean.litres.toFixed(1) + ' L at average use (' + use.mean.toFixed(2) + ' L a lap), ' + high.litres.toFixed(1) + ' L at the highest use of a lap (' + use.max.toFixed(2) + ' L). '
      + 'Assumes ' + mean.laps + ' race lap' + (mean.laps === 1 ? '' : 's') + (timed ? ' at ' + lapTime(typical) + ' a lap, finishing the lap in progress when time runs out,' : (typical === null ? '' : ' at about ' + lapTime(typical) + ' a lap,'))
      + ' plus ' + spare + ' spare. The app doesn’t know the car’s tank size, so check that this fits.');
  }

  function drawFuel() {
    const el = $('fuel-chart');
    if (!fuel) return;
    fuelDirty = !el.clientWidth;
    if (fuelDirty) return;
    fuelWidth = el.clientWidth;
    const { laps, stints, use, pace } = fuel, W = fuelWidth, m = { l: 52, r: 10 };
    el.replaceChildren();
    const x = d3.scaleLinear(d3.extent(laps, (l) => l.lap.num), [m.l + 8, W - m.r - 8]);
    if (x.domain()[0] === x.domain()[1]) x.domain([x.domain()[0] - 1, x.domain()[0] + 1]);
    const svg = d3.select(el).append('svg').attr('class', 'sf-svg sf-fuel').attr('width', W).attr('role', 'group').attr('tabindex', 0)
      .attr('aria-label', 'Lap time' + (use ? ' and fuel used' : '') + ' by lap number. Arrow keys step through the laps.');
    const good = (l) => !l.flags.pit && !l.flags.stop && !l.flags.reset && l.cond.fuelUsed > 0.001;
    const clock10 = (v) => { const t = Math.round(v * 10); return Math.floor(t / 600) + ':' + ((t % 600) / 10).toFixed(1).padStart(4, '0'); };
    const panels = [{ def: 'pace', title: 'Lap time', h: 120, get: (l) => l.official, fit: (l) => pace.has(l), full: (l) => pace.has(l), format: clock10, least: 0.5 }];
    if (use) panels.push({ title: 'Fuel used (L)', h: 80, get: (l) => (l.cond.fuelUsed > 0.001 ? l.cond.fuelUsed : null), fit: good, full: (l) => pace.has(l), format: (v) => v.toFixed(2), least: 0.1 });
    let top = 0;
    for (const p of panels) {
      const fit = laps.map((l) => l.lap).filter(p.fit);
      /* fit the laps that are on the pace, so one slow lap doesn't flatten the rest; others stop at the edge */
      let [lo, hi] = d3.extent((fit.length ? fit : laps.map((l) => l.lap)).map(p.get).filter((v) => v !== null));
      const pad = Math.max((hi - lo) * 0.15, p.least / 2);
      lo -= pad; hi += pad;
      const y = d3.scaleLinear([lo, hi], [top + 24 + p.h, top + 24]);
      const title = svg.append('text').attr('class', 'sf-ptitle').attr('x', 0).attr('y', top + 12).text(p.title);
      if (p.def) svgTerm(title, p.def);
      for (const v of y.ticks(4)) {
        svg.append('line').attr('class', 'grid').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(v)).attr('y2', y(v));
        svg.append('text').attr('x', m.l - 5).attr('y', y(v) + 4).attr('text-anchor', 'end').text(p.format(v));
      }
      const py = (v) => y(Math.max(lo, Math.min(hi, v)));
      for (const t of stints) {
        const line = t.laps.filter((l) => p.fit(l) && p.get(l) !== null);
        if (line.length > 1) svg.append('path').attr('class', 'stint').attr('d', d3.line().x((l) => x(l.num)).y((l) => py(p.get(l)))(line));
      }
      for (const { lap } of laps) {
        const v = p.get(lap);
        if (v === null) continue;
        const px = x(lap.num), at = py(v);
        if (v > hi || v < lo) svg.append('path').attr('class', 'pt hollow off').attr('d', 'M' + px + ' ' + (at + (v > hi ? -6 : 6)) + 'l5 ' + (v > hi ? 9 : -9) + 'h-10z');
        else svg.append('circle').attr('class', 'pt' + (p.full(lap) ? '' : ' hollow')).attr('cx', px).attr('cy', at).attr('r', 4);
      }
      top += 24 + p.h + 8;
    }
    const step = Math.max(1, Math.ceil((x.domain()[1] - x.domain()[0]) / Math.max(2, Math.floor((W - m.l) / 40))));
    for (let v = x.domain()[0]; v <= x.domain()[1]; v += step) svg.append('text').attr('x', x(v)).attr('y', top + 6).attr('text-anchor', 'middle').text(v);
    svg.append('text').attr('x', W - m.r).attr('y', top + 22).attr('text-anchor', 'end').text('Lap');
    const H = top + 28;
    svg.attr('height', H);

    const cross = svg.append('line').attr('class', 'cross').attr('y1', 20).attr('y2', top - 6).style('display', 'none');
    const tip = d3.select(el).append('div').attr('class', 'sf-fuel-tip').style('display', 'none');
    let current = null;
    const hide = () => { current = null; cross.style('display', 'none'); tip.style('display', 'none'); };
    const show = (i) => {
      current = Math.max(0, Math.min(laps.length - 1, i));
      const l = laps[current], lap = l.lap, px = x(lap.num), c = lap.cond;
      cross.attr('x1', px).attr('x2', px).style('display', null);
      tip.style('display', null).text('');
      for (const text of ['Lap ' + lap.key + ' · ' + lapTime(lap.official), 'Fuel used ' + (c.fuelUsed === null ? 'not recorded' : c.fuelUsed.toFixed(2) + ' L'),
        'Fuel at start ' + (c.fuelStart === null ? 'not recorded' : c.fuelStart.toFixed(1) + ' L'), 'Flags: ' + (l.flags.join(', ') || 'none')]) tip.append('div').text(text);
      const w = tip.node().offsetWidth;
      tip.style('left', Math.max(0, Math.min(W - w, px + 12 + w > W ? px - 12 - w : px + 12)) + 'px').style('top', '24px');
    };
    const move = (ev) => {
      const px = d3.pointer(ev, svg.node())[0];
      show(d3.minIndex(laps, (l) => Math.abs(x(l.lap.num) - px)));
    };
    const read = (ev) => { if (!inTerm(ev)) move(ev); };
    svg.on('pointerdown', read).on('pointermove', read).on('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hide(); }).on('blur', hide)
      .on('focus', (ev) => { if (current === null && !inTerm(ev)) show(0); })
      .on('keydown', (ev) => {
        if (inTerm(ev)) return;
        const to = { ArrowLeft: (current || 0) - 1, ArrowRight: current === null ? 0 : current + 1, Home: 0, End: laps.length - 1 }[ev.key];
        if (ev.key === 'Escape') return hide();
        if (to === undefined) return;
        ev.preventDefault();
        show(to);
      });
    hideFuel = hide;
  }

  function renderDefinitions() {
    const used = model.list.filter((s) => model.bare || model.selected.some((l) => l.session === s));
    $('def-conditions').textContent = used.map((s) => model.names.get(s.id) + ': ' + (condText(sessionCond(s, model.selected), false, s.rubber ? 'rubber ' + s.rubber : '') || 'conditions not recorded') + '.').join(' ');
    const inc = model.selected.filter((l) => l.incidents.length).map((l) => l.name + ' has an incident at ' + l.incidents.map((x) => Math.round(x.d) + ' m').join(', ') + '.');
    const notes = [];
    if (used.some((s) => s.laps.some((l) => l.timeSource === 'crossing'))) notes.push('A lap time marked ~ was measured from the line crossings because the sim recorded no time for it.');
    if (used.some((s) => s.laps.some((l) => l.flags.invalid))) notes.push('For a lap flagged invalid, iRacing gave no time because it did not accept the lap.');
    notes.push(...inc);
    $('def-laps').textContent = notes.join(' ');
    $('def-corners').textContent = model.bare ? '' : model.profile
      ? 'Turn numbers and segments come from the built-in ' + model.profile + ' table, placed by distance round the lap.'
      : 'Corners were detected from the ticked laps’ yaw rate and speed, taking the middle value at each metre, so the reference lap doesn’t change them but ticking other laps can. Their numbers are this app’s, not the circuit’s official ones. Segment boundaries sit on flat-out, off-brake stretches before braking zones.';
  }

  /* ---------- import ---------- */
  let worker = null, workerBroken = false, jobSeq = 0, chain = Promise.resolve();
  function makeWorker() {
    const blob = new Blob(['fzstd-src', 'unpack-src', 'ibt-src'].map((id) => $(id).textContent + ';\n'), { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    return new Worker(url);
  }
  const readInPage = (file, on) => IBT.importAll(file, file.name, on);
  /* on() hears about each recording in the file as it comes: see IBT.importAll */
  function readFile(file, on) {
    if (!workerBroken && !worker) { try { worker = makeWorker(); } catch (e) { workerBroken = true; } }
    if (workerBroken) return readInPage(file, on);
    return new Promise((ok, no) => {
      const job = ++jobSeq;
      let heard = false;
      worker.onmessage = (ev) => {
        if (ev.data.job !== job) return;
        heard = true;
        if (ev.data.type === 'done') ok();
        else if (ev.data.type === 'error') no(new IBT.IbtError(ev.data.message));
        else on(ev.data);
      };
      worker.onerror = (ev) => {
        ev.preventDefault();
        worker.terminate(); worker = null;
        /* a worker that never answered cannot run here at all: read in the page instead */
        if (!heard) { workerBroken = true; readInPage(file, on).then(ok, no); } else no(new Error('the file reader stopped'));
      };
      worker.postMessage({ job, file, name: file.name });
    });
  }

  /* a line in the import list */
  function jobRow(name) {
    const bar = h('progress', { max: 1, value: 0, 'aria-label': 'Reading ' + name });
    const label = h('span', { class: 'job-name', text: name }), msg = h('span', { class: 'job-msg', text: 'Waiting' });
    const el = h('div', { class: 'job' }, label, bar, msg);
    return {
      el,
      rename(n) { label.textContent = n; bar.setAttribute('aria-label', 'Reading ' + n); },
      progress(f) { bar.value = f; },
      reading() { msg.textContent = 'Reading'; },
      /* marked done only when its batch ends, by which time the page shows what it is going to */
      ok(text) { msg.textContent = text; el.dataset.read = '1'; bar.value = 1; },
      fail(text) { msg.textContent = text; el.classList.add('failed'); bar.hidden = true; }
    };
  }
  /* A batch is everything from one choice or drop of files, and whatever is added while it is read. Its rows show progress;
   * when it ends, those that went well fold into one line. What failed or has something to say stays until dismissed */
  let batch = null, summary = null;
  function importFiles(files) {
    if (!files.length) return;
    if (!batch) {
      dropSummary();
      batch = { left: 0, before: model ? prefs.group : null, first: false, moved: false, got: [] };
    }
    for (const file of files) {
      const row = jobRow(file.name);
      $('jobs').append(row.el);
      batch.left++;
      chain = chain.then(() => importOne(file, row)).then(() => { if (!--batch.left) finishBatch(); });
    }
    tidyJobs();
  }
  function finishBatch() {
    const { got, before, moved } = batch;
    batch = null;
    for (const g of got) {
      g.row.el.classList.add('done');
      if (g.warned) g.row.el.classList.add('warned'); else g.row.el.hidden = true;
    }
    const now = groups(), shown = got.filter((g) => sessions.has(g.s.id));
    /* which track and car to show: the batch's own if it is all one; else the one from before; else the newest's */
    if (!moved && shown.length) {
      const keys = new Set(shown.map((g) => groupKey(g.s)));
      const newest = shown.reduce((a, b) => (b.s.start >= a.s.start ? b : a));
      const s = keys.size === 1 ? shown[0].s : before && now.has(before) ? now.get(before)[0] : newest.s;
      if (setGroup(s)) savePrefs();
    }
    const good = got.filter((g) => !g.warned);
    if (good.length) {
      const laps = good.reduce((n, g) => n + g.s.laps.length, 0);
      $('batch-text').textContent = 'Imported ' + good.length + ' recording' + (good.length === 1 ? '' : 's') + ', ' + (laps || 'no') + ' complete lap' + (laps === 1 ? '' : 's') + '.';
      summary = { keys: [...new Set(got.map((g) => groupKey(g.s)))] };
      $('batch').hidden = false;
      summaryTimer.start(SUMMARY_MS);
    }
    render();
    tidyJobs();
  }
  /* the other tracks and cars the batch brought, each a way there */
  function renderBatch() {
    if (!summary || !model) return;
    const box = $('batch-groups'), other = summary.keys.filter((k) => k !== prefs.group && model.groups.has(k));
    const focused = box.contains(document.activeElement);
    const key = focused && document.activeElement.getAttribute('data-group');
    box.replaceChildren(...other.slice(0, 4).map((k) => h('button', { type: 'button', 'data-group': k, text: groupName(model.groups.get(k)[0]), onclick: () => showGroup(groups().get(k)[0]) })),
      other.length > 4 ? h('span', { class: 'muted', text: 'and ' + (other.length - 4) + ' more' }) : '');
    if (focused) ([...box.querySelectorAll('button')].find((b) => b.getAttribute('data-group') === key) || $('batch-dismiss')).focus({ preventScroll: true });
  }
  function dropSummary() {
    if (!summary) return;
    summaryTimer.stop();
    summary = null;
    $('batch').hidden = true;
    $('batch-text').textContent = '';
    $('batch-groups').replaceChildren();
    tidyJobs();
  }
  function tidyJobs() {
    $('clear-jobs').parentNode.hidden = !$('jobs').querySelector('.job.failed, .job.warned');
    /* rows that folded into the summary stay, hidden, as the record of what was imported */
    $('jobs-card').hidden = !summary && !$('jobs').querySelector('.job:not([hidden])');
  }
  const failure = (e) => (e && e.name === 'IbtError' ? e.message : 'Could not read this file (' + ((e && e.message) || e) + ').');
  async function addSession(s, row) {
    try {
      const stored = sessions.get(s.id), again = !!stored;
      if (again && !A.replaces(stored, s)) {
        const had = stored.laps.length, now = s.laps.length;
        row.fail('Not imported: a fuller copy of this recording is already here ' + (now < had
          ? '(' + had + ' complete lap' + (had === 1 ? '' : 's') + ', this file has ' + (now || 'none') + ').'
          : '(it covers more of the recording than this file).') + (stale(stored)
          ? ' The stored copy is from an older version of the app: to update it, import the whole file, ' + stored.fileName + '.' : ''));
        return;
      }
      sessions.set(s.id, s);
      dataRev++;
      if (removed && removed.s.id === s.id) clearUndo();
      /* with nothing on show before, the first to arrive is shown, and stays while the rest come in */
      if (!batch.before && !batch.first && !batch.moved) { batch.first = true; setGroup(s); }
      await store.putSession(s);
      await savePrefs();
      render();
      const laps = s.laps.length ? s.laps.length + ' complete lap' + (s.laps.length === 1 ? '' : 's') : 'No complete laps, ' + s.partials.length + ' incomplete';
      row.ok((again ? 'Already imported: replaced. ' : 'Imported. ') + laps + '. ' + s.warnings.join(' '));
      batch.got.push({ row, s, warned: s.warnings.length > 0 });
    } catch (e) {
      row.fail(failure(e));
    }
  }
  /* one row per recording found in the file; the first takes the file's own row */
  async function importOne(file, first) {
    const rows = [first];
    let row = first, stored = Promise.resolve();
    try {
      first.reading();
      await readFile(file, (m) => {
        if (m.type === 'item') {
          if (m.i) { const next = jobRow(m.name); row.el.after(next.el); row = rows[m.i] = next; next.reading(); }
          row.rename(m.name);
        } else if (m.type === 'progress') rows[m.i].progress(m.f);
        else if (m.type === 'fail') rows[m.i].fail(m.message);
        else { const at = rows[m.i]; stored = stored.then(() => addSession(m.session, at)); }
      });
      await stored;
    } catch (e) {
      await stored;
      /* a fault in the archive itself: on the recording being read, or on a line of its own */
      if (row.el.matches('[data-read], .failed')) { const next = jobRow(file.name); row.el.after(next.el); row = next; }
      row.fail(failure(e));
    }
  }

  /* ---------- wiring ---------- */
  function wire() {
    const input = $('file');
    for (const b of document.querySelectorAll('.import')) b.onclick = () => input.click();
    /* iOS greys out files whose extension it doesn't know, .ibt and .zst among them: let anything be picked there */
    if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) input.removeAttribute('accept');
    input.onchange = () => { importFiles([...input.files]); input.value = ''; };
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; $('drop').hidden = false; });
    window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; $('drop').hidden = true; } });
    window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('drop').hidden = true; importFiles([...e.dataTransfer.files]); });
    $('clear-jobs').onclick = () => { for (const r of [...$('jobs').children]) if (r.matches('.warned, .failed')) r.remove(); tidyJobs(); };

    $('group').onchange = (e) => showGroup(groups().get(e.target.value)[0]);
    for (const by of ['track', 'car']) $('nav-by-' + by).onchange = () => { prefs.navBy = by; savePrefs(); renderNav(); };
    /* choosing a lap pins it as the reference; "Same as lap A" unpins */
    $('ref').onchange = (e) => {
      if (e.target.value) prefs.refs[prefs.group] = e.target.value; else delete prefs.refs[prefs.group];
      if (!view.locked) view.at = null;
      savePrefs(); render();
    };
    $('settings-button').onclick = () => openSettings($('settings').hidden);
    /* a click elsewhere closes it; the focus goes back to its button unless the click put it somewhere */
    document.addEventListener('click', (e) => {
      if ($('settings').hidden || e.target.closest('#settings, #settings-button, .pop')) return;
      const lost = document.activeElement === document.body || $('settings').contains(document.activeElement);
      openSettings(false, lost);
    }, true);
    wideNav.addEventListener('change', () => { $('nav').open = wideNav.matches; placeNav(); });
    for (const b of document.querySelectorAll('.more-cols')) b.onclick = () => { prefs.moreCols = !prefs.moreCols; savePrefs(); showColumns(); };
    $('corner-rows').onclick = () => { prefs.allRows = !prefs.allRows; savePrefs(); renderCorners(); };
    /* by the click, as for the list of laps */
    for (const [id, key] of [['slip-details', 'slipOpen'], ['shift-details', 'shiftOpen']]) $(id).querySelector('summary').onclick = () => { prefs[key] = !$(id).open; savePrefs(); };
    for (const u of ['kmh', 'mph']) $('unit-' + u).onchange = () => { prefs.unit = u; savePrefs(); render(); };
    const laps = (which) => (e) => {
      view[which] = e.target.value; view.pickedA = view.pickedB = true;
      saveView();
      /* the reference follows lap A, so everything measured against it is worked out afresh */
      /* and a guest leaves the model with the traces */
      if ((which === 'a' && model.result && !model.pinned) || model.guests.length) return render();
      drawTraces(); renderFuel();
      renderPair(); if (model.result) renderCorners();
    };
    $('lapA').onchange = laps('a');
    $('lapB').onchange = laps('b');
    $('incidents').onchange = (e) => { prefs.incidents = e.target.checked; savePrefs(); render(); };
    $('zoom').onchange = (e) => (e.target.value === 'custom' ? setZoom('range', customRange()) : setZoom(e.target.value, view.range));
    $('reset-zoom').onclick = () => setZoom('all');
    /* the section is only listed while it is chosen already */
    $('turn').onchange = (e) => {
      const v = e.target.value;
      if (v.startsWith('seg:')) setZoom(v); else if (v !== 'section') selectCorner(v);
    };
    $('turn-show').onclick = () => (section() || view.zoom.startsWith('seg:') ? goTo('compare', view.zoom, view.range) : goTo('compare', 'turn:' + view.turn));
    $('through').querySelector('summary').onclick = () => { prefs.throughOpen = !$('through').open; savePrefs(); };
    wireStrip();
    for (const name of TABS) $('tab-' + name).onclick = () => chooseTab(name);
    document.querySelector('[role=tablist]').onkeydown = (e) => {
      const open = offered(), i = open.indexOf(tab);
      const next = { ArrowLeft: open[(i + open.length - 1) % open.length], ArrowRight: open[(i + 1) % open.length], Home: open[0], End: open[open.length - 1] }[e.key];
      if (!next) return;
      e.preventDefault();
      chooseTab(next);
      $('tab-' + next).focus({ preventScroll: true });
    };
    $('sessions-card').ontoggle = fillLaps;
    $('tick-defaults').onclick = tickDefaults;
    /* by the click, as the toggle event also fires when the page opens the list */
    $('sessions-card').querySelector('summary').onclick = () => { prefs.lapsOpen = !$('sessions-card').open; savePrefs(); };
    $('usage-incidents').onclick = () => { prefs.incidents = !prefs.incidents; savePrefs(); render(); };
    $('undo').onclick = undoRemove;
    $('toast-dismiss').onclick = clearUndo;
    toastTimer = lingering($('toast-box'), clearUndo);
    const away = () => {
      const had = $('batch').contains(document.activeElement);
      dropSummary();
      if (had) { $('title').setAttribute('tabindex', '-1'); $('title').focus({ preventScroll: true }); }
    };
    summaryTimer = lingering($('batch'), away);
    $('batch-dismiss').onclick = away;
    const stuck = () => { setStick(); follow(); };
    new ResizeObserver(stuck).observe($('bar'));
    window.addEventListener('resize', stuck, { passive: true });
    for (const [id, value] of [['sort-corner', 'corner'], ['sort-lap', 'lap']]) $(id).onchange = () => { prefs.cornerSort = value; savePrefs(); renderCorners(); };
    $('how').ontoggle = () => { if (!!prefs.howOpen !== $('how').open) { prefs.howOpen = $('how').open; savePrefs(); } };
    for (const key of SHOW) $('show-' + key).onchange = (e) => { prefs.show = Object.assign({}, prefs.show, { [key]: e.target.checked }); savePrefs(); drawTraces(); };
    $('add-lap').onchange = (e) => addSlot(e.target.value);
    $('quickest').onclick = addQuickest;
    $('clear-laps').onclick = () => setSlots([null, null, null]);
    $('all-shifts').onchange = (e) => { prefs.allShifts = e.target.checked; savePrefs(); renderCorners(); };
    $('mapColor').onchange = (e) => { prefs.mapColor = e.target.value; savePrefs(); drawTraces(); };
    $('consist-laps').onchange = (e) => { view.consist = e.target.value; renderConsistency(); };
    $('fuel-session').onchange = (e) => { view.fuel = e.target.value; renderFuel(); };
    const race = (id, key, type) => { $(id)[type] = (e) => { prefs[key] = e.target.value; savePrefs(); renderRace(); }; };
    race('race-length', 'raceLength', 'oninput'); race('race-spare', 'spareLaps', 'oninput'); race('race-unit', 'raceUnit', 'onchange');

    let armed = null;
    $('stale-import').onclick = () => input.click();
    $('stale-show').onclick = showStale;
    $('stale-dismiss').onclick = () => {
      prefs.staleDismissed = [...sessions.values()].filter(stale).length + '/' + IBT.DATA_VERSION;
      savePrefs(); renderStale();
      $('title').setAttribute('tabindex', '-1'); $('title').focus({ preventScroll: true });
    };
    $('remove-all').onclick = async (e) => {
      const b = e.target, label = 'Remove all sessions';
      if (!armed) { b.textContent = 'Click again to remove all'; armed = setTimeout(() => { armed = null; b.textContent = label; }, 4000); return; }
      clearTimeout(armed); armed = null; b.textContent = label;
      openSettings(false);
      clearUndo();
      dropSummary();
      peek.clear();
      prefs.videos = [];
      videos.forget(null, null);
      sessions.clear(); dataRev++; edgeData = null; prefs.overrides = {}; prefs.refs = {}; prefs.extras = {}; prefs.views = {}; prefs.guests = {}; prefs.group = null; prefs.navClosed = {}; resetView();
      /* before storage is waited for: nothing may be drawn meanwhile from laps that are gone */
      $('jobs').replaceChildren(); tidyJobs();
      render();
      $('title').setAttribute('tabindex', '-1'); $('title').focus({ preventScroll: true });
      await store.clearSessions(); await savePrefs();
    };

    /* Escape lets go of a held reading wherever the focus is, on its own button say; an open definition or map takes it first */
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (!$('settings').hidden) openSettings(false, true);
      else if (view.locked && dropHeld && !$('mapview').open) dropHeld();
    });
    document.addEventListener('pointerdown', (ev) => {
      const inside = (sel) => ev.target.closest && ev.target.closest(sel);
      if (hideCross && !inside('.sf-plot, .sf-tip, .pop, #videos')) hideCross();
      if (hideFuel && !inside('.sf-fuel')) hideFuel();
    });
    window.addEventListener('scroll', follow, { passive: true });
    window.addEventListener('resize', follow, { passive: true });
    /* and when something above it opens or closes */
    new ResizeObserver(follow).observe(document.body);
    /* a hidden chart has no width, and one shown again at the width it was drawn to is left as it is */
    let frame = 0;
    new ResizeObserver(() => {
      const w = $('traces').clientWidth;
      if (!w || w === tracesWidth) return;
      tracesWidth = w;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(drawTraces);
    }).observe($('traces'));
    new ResizeObserver(() => {
      const w = $('fuel-chart').clientWidth;
      if (!w || w === fuelWidth) return;
      fuelWidth = w;
      requestAnimationFrame(drawFuel);
    }).observe($('fuel-chart'));
  }

  function openSettings(on, back) {
    $('settings').hidden = !on;
    $('settings-button').setAttribute('aria-expanded', String(on));
    if (on) $('settings').focus({ preventScroll: true });
    else if (back) $('settings-button').focus({ preventScroll: true });
  }

  async function start() {
    store = await window.Store.open(() => { $('storage-warn').hidden = false; });
    Object.assign(prefs, (await store.prefs()) || {});
    $('how').open = !!prefs.howOpen;
    $('slip-details').open = !!prefs.slipOpen;
    $('shift-details').open = !!prefs.shiftOpen;
    for (const s of await store.sessions()) sessions.set(s.id, s);
    videos = window.LapVideo({ h, prefs, save: savePrefs, stale });
    wire();
    restoreView();
    $('nav').open = wideNav.matches;
    placeNav();
    render();
    document.body.dataset.ready = '1';
  }
  start();
})();

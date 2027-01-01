/* The racing lines and track edges full screen, with pan and zoom. Names from files go in with textContent only. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MAX_SCALE = 60;
  let open = null;

  /* cfg: laps [{color, dash, letter, main, x, y, brakes, slips: [{from, to, at, kind, letter, color, title}]}], slipLegend (nodes) or null, edges [[x, y], [x, y]] or null, corners [{label, dir, at, range}], n grid points,
   * range and at to start with, read(i) -> {head, events: [text], rows: [[label, a, b]]} or, a row per lap, {head, header, rows, keys: [[colour, dashed]]}, names, done(i or null) */
  function show(cfg) {
    const dlg = $('mapview'), box = $('mv-map'), slider = $('mv-at'), corner = $('mv-corner');
    const meta = document.querySelector('meta[name=viewport]'), was = meta.content;
    /* lets the padding below know where the notch and home bar are, without touching the page otherwise */
    meta.content = was + ',viewport-fit=cover';
    document.documentElement.classList.add('mv-open');
    dlg.showModal();

    const ids = d3.range(cfg.n), Y = (v) => -v;
    const svg = d3.select(box).append('svg').attr('class', 'sf-svg sf-big').attr('role', 'img')
      .attr('aria-label', 'Racing lines of ' + cfg.names.join(' and ') + (cfg.edges ? ' with the measured track edges' : '') + ', north up');
    const world = svg.append('g'), over = svg.append('g');
    const line = (x, y) => d3.line().defined((i) => !Number.isNaN(x[i])).x((i) => x[i]).y((i) => Y(y[i]))(ids);
    /* made now, so that the bands for locks and slides lie under the edges as well as the lines */
    const bands = world.append('g');
    for (const [x, y] of cfg.edges || []) world.append('path').attr('class', 'edge').attr('d', line(x, y));
    const extra = cfg.laps.length > 2;
    $('mv-keys').replaceChildren(...cfg.laps.flatMap((q) => {
      const key = document.createElement('span');
      key.className = 'key';
      key.style.background = q.dash ? 'repeating-linear-gradient(90deg,' + q.color + ' 0 4px,transparent 4px 6px)' : q.color;
      return [key, q.letter + ' '];
    }));
    /* what locked, spun or slid: a band under the lap's own line, widest first */
    const widest = ['slide', 'understeer', 'spin', 'rear-lock', 'front-lock'];
    const slips = cfg.laps.flatMap((q, j) => q.slips.map((e) => ({ q, j, e }))).sort((u, v) => widest.indexOf(u.e.kind) - widest.indexOf(v.e.kind));
    for (const { q, e } of slips) {
      const a = Math.max(0, Math.min(cfg.n - 2, Math.floor(e.from))), b = Math.min(cfg.n - 1, Math.max(a + 1, Math.ceil(e.to)));
      bands.append('path').attr('class', 'slip-run ' + e.kind).style('stroke', e.color)
        .attr('d', d3.line().defined((i) => !Number.isNaN(q.x[i])).x((i) => q.x[i]).y((i) => Y(q.y[i]))(d3.range(a, b + 1))).append('title').text(e.title);
    }
    for (const q of cfg.laps.slice(2).concat(cfg.laps.slice(0, 2))) {
      world.append('path').attr('class', extra ? 'lap-line ' + (q.main ? 'main' : 'extra') : 'lap-line').attr('d', line(q.x, q.y)).style('stroke', q.color).style('stroke-dasharray', q.dash);
    }

    /* unit direction of travel on screen at grid point i */
    const dir = (q, i) => {
      let a = Math.max(0, i - 3), b = Math.min(cfg.n - 1, i + 3);
      if (Number.isNaN(q.x[a])) a = i;
      if (Number.isNaN(q.x[b])) b = i;
      const tx = q.x[b] - q.x[a], ty = q.y[a] - q.y[b], n = Math.hypot(tx, ty) || 1;
      return [tx / n, ty / n];
    };
    const has = (q, i) => !Number.isNaN(q.x[i]);
    /* things that keep their size on screen: where they are in the world, redrawn on every move */
    const fixed = [];
    const pin = (el, x, y, place, first) => fixed[first ? 'unshift' : 'push']({ el, x, y: Y(y), place });
    cfg.laps.forEach((q, j) => {
      for (const i of q.brakes) {
        const [tx, ty] = dir(q, i), side = j ? -1 : 1, el = over.append('line').attr('class', 'tick').style('stroke', q.color);
        pin(el, q.x[i], q.y[i], (px, py) => el.attr('x1', px).attr('y1', py).attr('x2', px + side * 11 * ty).attr('y2', py - side * 11 * tx));
      }
    });
    /* their letters, A left of travel and B right, further out where one is there already */
    let taken = [];
    for (const { q, j, e } of slips) {
      const i = Math.max(0, Math.min(cfg.n - 1, Math.round(e.at)));
      if (!has(q, i)) continue;
      const [tx, ty] = dir(q, i), side = j ? -1 : 1, el = over.append('text').attr('class', 'slip-letter').attr('text-anchor', 'middle').style('fill', e.color).text(e.letter);
      pin(el, q.x[i], q.y[i], (px, py) => {
        let out = 14, x, y;
        do { x = px + side * out * ty; y = py - side * out * tx; out += 11; } while (out < 70 && (taken.some(([u, v]) => Math.hypot(u - x, v - y) < 11) || names.some(([u, v, r]) => Math.abs(u - x) < r + 7 && Math.abs(v - y) < 13)));
        taken.push([x, y]);
        el.attr('x', x).attr('y', y + 4);
      });
    }
    $('mv-slips').replaceChildren(...(cfg.slipLegend || []));
    $('mv-slips').hidden = !cfg.slipLegend;
    const first = cfg.laps.find((q) => has(q, 0));
    if (first) {
      const [tx, ty] = dir(first, 0), bar = over.append('line').attr('class', 'sf-line-at'), text = over.append('text').attr('text-anchor', 'middle').text('S/F');
      pin(bar, first.x[0], first.y[0], (px, py) => bar.attr('x1', px - 14 * ty).attr('y1', py + 14 * tx).attr('x2', px + 14 * ty).attr('y2', py - 14 * tx));
      pin(text, first.x[0], first.y[0], (px, py) => { const x = px - 28 * ty, y = py + 28 * tx; text.attr('x', x).attr('y', y + 4); taken.push([x, y]); });
    }
    /* a corner's name goes outside the bend, or the nearest place to that where it is clear of other names, the scale and the
     * edge, and not by another corner or part of the track. Placed before the letters, which make way for it. half: half its width; (nx, ny): outwards on screen */
    const track = cfg.laps[0], spots = d3.range(0, cfg.n, 5).filter((i) => has(track, i)).map((i) => [i, track.x[i], Y(track.y[i])]);
    const TURNS = [0, 30, -30, 60, -60, 90, -90, 150, -150, 180], OUT = [26, 20, 34, 44];
    let names = [], drawn = [], apexes = [], scaleBox = [0, 0];
    function labelPlacer(at, nx, ny, half) {
      let last = null;
      return (px, py) => {
        let best = null, least = Infinity;
        for (const deg of TURNS) for (const out of OUT) {
          const a = deg * Math.PI / 180, x = px + out * (nx * Math.cos(a) - ny * Math.sin(a)), y = py + out * (nx * Math.sin(a) + ny * Math.cos(a));
          /* gaps between the name's box and a point */
          const gap = (u, v) => Math.hypot(Math.max(0, Math.abs(u - x) - half), Math.max(0, Math.abs(v - y) - 6));
          const key = deg + '/' + out;
          /* staying put counts for something, so that names don't hop about while zooming */
          let cost = Math.abs(deg) / 12 + Math.abs(out - 26) / 3 - (key === last ? 5 : 0);
          if (x < half + 2 || x > w - half - 2 || y < 10 || y > h - 10) cost += 60;
          if (x - half < scaleBox[0] && y > scaleBox[1]) cost += 60;
          for (const [u, v, r] of names) if (Math.abs(u - x) < r + half + 3 && Math.abs(v - y) < 15) cost += 60;
          for (const [u, v] of taken) cost += 3 * Math.max(0, 8 - gap(u, v));
          for (const [i, u, v] of apexes) if (i !== at) cost += 3 * Math.max(0, out + 8 - Math.hypot(u - x, v - y));
          let own = 0, other = 0;
          for (const [i, u, v] of drawn) {
            if (Math.abs(u - x) > 40 || Math.abs(v - y) > 30) continue;
            const away = Math.abs(i - at);
            if (Math.min(away, cfg.n - away) < 50) own = Math.max(own, 6 - gap(u, v)); else other = Math.max(other, 16 - gap(u, v));
          }
          cost += 4 * own + 2 * other;
          if (cost < least) { least = cost; best = [x, y, key]; }
        }
        last = best[2];
        names.push([best[0], best[1], half]);
        return best;
      };
    }
    const corners = [];
    for (const c of cfg.corners) {
      const i = Math.max(0, Math.min(cfg.n - 1, Math.round(c.at))), q = cfg.laps.find((l) => has(l, i));
      if (!q) continue;
      corners.push([i, q.x[i], Y(q.y[i])]);
      const [tx, ty] = dir(q, i), side = c.dir === 'L' ? 1 : -1, el = over.append('text').attr('class', 'corner').attr('text-anchor', 'middle').text(c.label);
      const place = labelPlacer(i, -side * ty, side * tx, c.label.length * 4.5);
      pin(el, q.x[i], q.y[i], (px, py) => { const [x, y] = place(px, py); el.attr('x', x).attr('y', y + 4); }, true);
    }
    const marks = cfg.laps.map((q) => {
      const m = over.append('g').attr('class', 'mv-mark');
      m.append('circle').attr('class', 'marker').attr('r', 6).style('fill', q.color);
      if (extra) m.append('text').attr('x', 8).attr('y', -6).text(q.letter);
      return m;
    });
    const scale = over.append('g'), scalePath = scale.append('path').attr('class', 'bar'), scaleText = scale.append('text');

    let w = 1, h = 1, t = d3.zoomIdentity, at = null, moved = false, target = cfg.range;
    const extentOf = (a, b) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of cfg.laps) {
        for (let i = Math.max(0, Math.floor(a)); i <= Math.min(cfg.n - 1, Math.ceil(b)); i++) {
          if (!has(q, i)) continue;
          x0 = Math.min(x0, q.x[i]); x1 = Math.max(x1, q.x[i]); y0 = Math.min(y0, Y(q.y[i])); y1 = Math.max(y1, Y(q.y[i]));
        }
      }
      return x0 <= x1 ? [x0, y0, x1, y1] : null;
    };
    const all = extentOf(0, cfg.n - 1);
    const fitScale = (e) => Math.min((w - 80) / (e[2] - e[0] || 1), (h - 72) / (e[3] - e[1] || 1));
    function redraw() {
      world.attr('transform', t);
      let len = 1;
      for (const v of [2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000]) if (v * t.k <= w * 0.35) len = v;
      taken = []; names = [];
      scaleBox = [70 + len * t.k, h - 30];
      drawn = spots.map(([i, x, y]) => [i, t.applyX(x), t.applyY(y)]).filter(([, x, y]) => x > -60 && x < w + 60 && y > -60 && y < h + 60);
      apexes = corners.map(([i, x, y]) => [i, t.applyX(x), t.applyY(y)]);
      for (const f of fixed) f.place(t.applyX(f.x), t.applyY(f.y));
      scalePath.attr('d', 'M10 ' + (h - 14) + 'v6h' + len * t.k + 'v-6');
      scaleText.attr('x', 16 + len * t.k).attr('y', h - 7).text(len + ' m');
      cfg.laps.forEach((q, j) => {
        if (at === null || !has(q, at)) marks[j].style('display', 'none');
        else marks[j].style('display', null).attr('transform', 'translate(' + t.applyX(q.x[at]) + ' ' + t.applyY(Y(q.y[at])) + ')');
      });
    }
    const zoom = d3.zoom().extent(() => [[0, 0], [w, h]]).clickDistance(8).tapDistance(12)
      .on('zoom', (ev) => { t = ev.transform; redraw(); });
    svg.call(zoom);
    const centre = (k, x, y) => svg.call(zoom.transform, d3.zoomIdentity.translate(w / 2 - k * x, h / 2 - k * y).scale(k));
    function fit(range) {
      const e = extentOf(range[0], range[1]) || all;
      target = range;
      centre(Math.min(MAX_SCALE, fitScale(e)), (e[0] + e[2]) / 2, (e[1] + e[3]) / 2);
    }
    function size() {
      const nw = box.clientWidth, nh = box.clientHeight;
      if (!nw || !nh || (nw === w && nh === h)) return;
      const turned = (nw > nh) !== (w > h) || w === 1, mid = t.invert([w / 2, h / 2]);
      w = nw; h = nh;
      svg.attr('width', w).attr('height', h);
      /* never so far out, or so far to one side, that the track is lost */
      zoom.scaleExtent([fitScale(all) * 0.8, MAX_SCALE]).translateExtent([[all[0] - 60, all[1] - 60], [all[2] + 60, all[3] + 60]]);
      if (turned) fit(target); else centre(t.k, mid[0], mid[1]);
      redraw();
    }

    /* the marker: the same distance on both laps */
    const read = $('mv-read');
    function go(i, follow) {
      at = Math.max(0, Math.min(cfg.n - 1, Math.round(i)));
      slider.value = at;
      const r = cfg.read(at);
      slider.setAttribute('aria-valuetext', r.head);
      const row = (tag, cells) => { const tr = document.createElement('tr'); cells.forEach((c, j) => { const e = document.createElement(j ? tag : 'th'); e.textContent = c; tr.append(e); }); return tr; };
      const table = document.createElement('table');
      table.createTHead().append(row('th', r.header || ['', ...cfg.names]));
      table.createTBody().append(...r.rows.map((c) => row('td', c)));
      if (r.keys) {
        table.className = 'by-lap';
        [...table.tBodies[0].rows].forEach((tr, j) => { tr.cells[0].style.borderLeft = '4px ' + (r.keys[j][1] ? 'dashed ' : 'solid ') + r.keys[j][0]; tr.title = cfg.names[j]; });
      }
      const head = document.createElement('p');
      head.textContent = r.head;
      /* a fixed two lines, so the map doesn't change size as events come and go */
      const events = document.createElement('div');
      events.className = 'mv-events';
      events.append(...r.events.map((text) => { const p = document.createElement('p'); p.textContent = text; return p; }));
      read.replaceChildren(head, ...(cfg.slipLegend ? [events] : []), table);
      const q = cfg.laps.find((l) => has(l, at));
      if (follow && q) {
        const px = t.applyX(q.x[at]), py = t.applyY(Y(q.y[at]));
        if (px < w * 0.15 || px > w * 0.85 || py < h * 0.15 || py > h * 0.85) svg.call(zoom.translateTo, q.x[at], Y(q.y[at]));
      }
      redraw();
    }
    slider.min = 0; slider.max = cfg.n - 1; slider.step = 1;
    slider.oninput = () => { moved = true; go(+slider.value, true); };
    svg.on('click', (ev) => {
      const [px, py] = d3.pointer(ev, svg.node());
      let best = null, near = 30;
      for (const q of cfg.laps) {
        for (let i = 0; i < cfg.n; i++) {
          const d = Math.hypot(t.applyX(q.x[i]) - px, t.applyY(Y(q.y[i])) - py);
          if (d < near) { near = d; best = i; }
        }
      }
      if (best !== null) { moved = true; go(best, false); }
    });

    const option = (v, text) => { const o = document.createElement('option'); o.value = v; o.textContent = text; return o; };
    for (const el of [corner, $('mv-prev'), $('mv-next')]) el.hidden = !cfg.corners.length;
    corner.replaceChildren(option('', 'Whole lap'), ...cfg.corners.map((c, i) => option(i, c.label)));
    const choose = (i) => {
      corner.value = i < 0 ? '' : i;
      if (i < 0) return fit([0, cfg.n - 1]);
      const c = cfg.corners[i];
      fit(c.range);
      moved = true;
      go(c.at, false);
    };
    const step = (by) => {
      const n = cfg.corners.length;
      if (n) choose(corner.value === '' ? (by > 0 ? 0 : n - 1) : (+corner.value + by + n) % n);
    };
    corner.onchange = () => choose(corner.value === '' ? -1 : +corner.value);
    $('mv-prev').onclick = () => step(-1);
    $('mv-next').onclick = () => step(1);
    /* the buttons zoom about the marker while it is in view */
    const zoomBy = (by) => {
      const q = cfg.laps.find((l) => has(l, at)), p = q && [t.applyX(q.x[at]), t.applyY(Y(q.y[at]))];
      svg.call(zoom.scaleBy, by, p && p[0] > 0 && p[0] < w && p[1] > 0 && p[1] < h ? p : [w / 2, h / 2]);
    };
    $('mv-in').onclick = () => zoomBy(1.6);
    $('mv-out').onclick = () => zoomBy(1 / 1.6);
    $('mv-fit').onclick = () => choose(-1);
    $('mv-close').onclick = () => dlg.close();

    const watch = new ResizeObserver(size);
    watch.observe(box);
    size();
    go(cfg.at, false);

    open = () => {
      open = null;
      watch.disconnect();
      box.replaceChildren(); read.replaceChildren();
      meta.content = was;
      document.documentElement.classList.remove('mv-open');
      cfg.done(moved ? at : null);
    };
    dlg.onclose = () => open && open();
  }

  window.MapView = { show };
})();

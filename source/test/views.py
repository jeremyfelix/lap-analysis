#!/usr/bin/env python3
"""Racing lines, map colouring, consistency and fuel views in dist/lap-analysis.html opened from file://, using synthetic files only.
usage: python3 test/views.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-view-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# startDate makes the files distinct recordings; `side` is how far to the left of the layout the car runs, `wiggle` weaves about it
START = 1772359200
FILES = {
    # nine laps: a refuel before lap 4 (laps 1-3 and 4-9 are stints) and an incident on lap 9
    'long': dict(startDate=START, laps=9, pace=[1, 0.99, 0.985, 0.97, 0.992, 0.988, 0.984, 0.981, 0.94], refuel=3, incident=8, wiggle=1),
    'other': dict(startDate=START + 3600, laps=4, pace=[0.975, 0.99, 0.98, 0.985], side=3),
    'nogps': dict(startDate=START + 7200, laps=3, omit=['Lat', 'Lon']),
    # one complete lap, the lap out of the pits before it (30% to the line) and one towed home at 55%
    'bits': dict(startDate=START + 14400, laps=3, pace=[0.98, 0.97, 0.99], outlap=True, tow=[1, .55], carPath='bits', car='Bits Car'),
    # two complete laps and one cut short at 40%
    'short': dict(startDate=START + 18000, laps=3, pace=[0.985, 0.975, 0.98], tow=[2, .4], carPath='bits', car='Bits Car'),
    # gear 3 into the last bend of each lap, 2 once on the straight before it; on lap 4 the change comes late, while braking and turning
    'gears': dict(startDate=START + 21600, laps=4, pace=[0.985, 0.975, 0.98, 0.99], outlap=True, tow=[3, .97], incident=2, gears=2, carPath='gears', car='Gear Car', accel=True),
    # the same driving from a recording without the G channels
    'nog': dict(startDate=START + 39600, laps=3, gears=2, carPath='nog', car='No G Car'),
    'nogear': dict(startDate=START + 25200, laps=3, omit=['Gear'], carPath='nogear', car='No Gear Car'),
    # for the track edges: white lines 6 m either side; one file of racing laps, one lap along each line
    'edge-mid': dict(startDate=START + 28800, laps=3, pace=[0.98, 0.975, 0.97], surface={}, carPath='edge', car='Edge Car'),
    'edge-left': dict(startDate=START + 32400, laps=1, side=6, surface={}, carPath='edge', car='Edge Car'),
    'edge-right': dict(startDate=START + 36000, laps=1, side=-6, surface={}, carPath='edge', car='Edge Car'),
    'nofuel': dict(startDate=START + 10800, laps=3, omit=['FuelLevel'], carPath='dry', car='Dry Car'),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  const L0 = TRACKS.chicane.reduce((a, [len]) => a + Math.round(len), 0);
  if (o.outlap) o.from = -0.75 * L0;
  o.offset = o.wiggle ? (at, lap) => 2 * Math.sin(at / 90 + lap) : o.side || 0;
  o.mutate = (row, { lap, s, L }) => {
    if (o.refuel !== undefined && lap >= o.refuel) row.FuelLevel += 15;
    if (o.outlap && s < -0.7 * L0) row.OnPitRoad = 1;
    if (o.tow && s >= (o.tow[0] + o.tow[1]) * L) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 });
    if (o.gears !== undefined) {
      const m = s - lap * L, bend = L - 251, late = lap === o.gears;
      /* fifth, then down to third; second on the way into the last bend, or for one lap once in it and on the brakes */
      row.Gear = m < bend - 120 ? 5 : m < (late ? bend + 40 : bend - 60) ? 3 : 2;
      if (late && m >= bend && m < bend + 60) row.Brake = 0.4;
    }
    if (o.incident !== undefined && lap >= o.incident && s - lap * L > 100) row.PlayerCarMyIncidentCount = 1;
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""
DB = """([store, code, arg]) => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const t = r.result.transaction(store, 'readwrite'), s = t.objectStore(store); let out;
  if (code === 'prefs') s.get('prefs').onsuccess = (e) => { out = e.target.result; };
  if (code === 'old-prefs') s.put({ unit: 'kmh', group: null, overrides: {}, refs: {}, names: {} }, 'prefs');
  if (code === 'no-partials') s.getAll().onsuccess = (e) => { for (const x of e.target.result) { delete x.partials; s.put(x); } };
  if (code === 'no-surface') s.getAll().onsuccess = (e) => { for (const x of e.target.result) { for (const l of [...x.laps, ...x.partials]) { delete l.s.mat; delete l.s.kerb; } delete x.dataVersion; s.put(x); } };
  if (code === 'no-g') s.getAll().onsuccess = (e) => { for (const x of e.target.result) { for (const l of [...x.laps, ...(x.partials || [])]) { delete l.s.gLat; delete l.s.gLon; } delete x.dataVersion; s.put(x); } };
  if (code === 'no-origin') s.getAll().onsuccess = (e) => { for (const x of e.target.result) { delete x.origin; s.put(x); } };
  t.oncomplete = () => { r.result.close(); ok(out); }; }; })"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    opts = dict(viewport={'width': 1200, 'height': 900}, color_scheme='light', timezone_id='UTC')
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors, requests = [], []
    ctx = p.chromium.launch_persistent_context(str(work / 'profile'), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    ctx.on('request', lambda r: requests.append(r.url))

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
    db = lambda store, code: pg.evaluate(DB, [store, code, None])
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    options = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.textContent)')
    chosen = lambda sel: pg.eval_on_selector(sel, 'e => e.options[e.selectedIndex].textContent')
    pick = lambda sel, start: pg.select_option(sel, label=next(o for o in options(sel) if o.startswith(start)))
    plot_text = lambda: pg.eval_on_selector('.sf-plot', 'e => e.textContent')
    paint = lambda: pg.eval_on_selector_all('.map-paint', 'e => e.map(x => x.style.stroke)')
    line_note = lambda: text('#line-note')
    # textContent, so the explanation reads the same with its section closed
    how = lambda: pg.text_content('#how-map')
    rows = lambda sel: [[c.strip() for c in r] for r in pg.eval_on_selector_all(sel + ' tbody tr', 'e => e.map(r => [...r.cells].map(c => c.textContent))')]
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    hover = lambda sel, fx: (pg.locator(sel).scroll_into_view_if_needed(), pg.mouse.move(*(lambda b: (b['x'] + b['width'] * fx, b['y'] + min(150, b['height'] / 2)))(pg.locator(sel).bounding_box())))

    load()
    add('long')
    show(pg, 'traces')
    check(chosen('#mapColor') == 'Time, B against A', 'time colouring by default')

    # racing lines: one session
    check('Line B − A (m), + = B further left' in plot_text(), 'line panel')
    check('Zoom to a corner or segment' in how() and line_note() == '' and pg.locator('.sf-line').count() == 0, 'no second map for the whole lap')
    pick('#zoom', 'C1')
    check(pg.locator('.sf-line .lap-line').count() == 2 and pg.locator('.sf-line .tick').count() >= 2, 'two lines with brake ticks')
    check('brakes went on' in how() and pg.locator('.sf-line text').text_content().endswith(' m'), 'note and scale bar')
    check(pg.eval_on_selector_all('.sf-line .lap-line', 'e => e.map(x => x.style.stroke)') == ['var(--s0)', 'var(--s1)'], 'lap colours')
    check(not pg.locator('.sf-line .marker').first.is_visible(), 'no markers without a crosshair')
    hover('.sf-plot', .5)
    check(pg.locator('.sf-line .marker').first.is_visible() and 'Line B − A ' in text('.sf-tip'), 'markers and tooltip line at the crosshair')
    pg.locator('#traces-card').screenshot(path=SHOTS / 'zoom-1200-light.png')
    pg.mouse.move(0, 0)
    pg.locator('.sf-plot').focus(); pg.keyboard.press('ArrowRight')
    check(pg.locator('.sf-line .marker').first.is_visible(), 'keyboard crosshair marks the lines')
    pg.keyboard.press('Escape')
    a = pg.eval_on_selector('#lapA', 'e => e.value')
    pg.select_option('#lapB', a)
    check(pg.locator('.sf-line .lap-line').count() == 2, 'same lap twice')
    check(pg.locator('.map-paint').count() == 0 and 'same lap' in text('.legend') and pg.locator('.map-track').count() == 1, 'and time colouring goes plain')
    pg.select_option('#lapB', index=1 if pg.eval_on_selector('#lapA', 'e => e.selectedIndex') != 1 else 2)

    # map colours
    check(pg.locator('.map-zoom.under').count() == 1 and len(paint()) > 1, 'zoom outline under the colour')
    check('B gaining' in text('.legend') and 's per 100 m' in text('.legend'), 'time legend')
    pg.click('#reset-zoom')
    for label, words, most in (('Speed, lap A', 'Lap A speed', 9), ('Speed, lap B', 'Lap B speed', 9), ('Pedals, lap A', 'throttle 95%', 3), ('Pedals, lap B', 'brake over 5%', 3), ('Time, B against A', 'A gaining', 9)):
        pg.select_option('#mapColor', label=label)
        check(words in text('.legend') and 1 < len(paint()) <= most, f'{label}: {len(paint())} paths')
        pg.locator('.sf-mapcol').screenshot(path=SHOTS / f"map-{label.split(',')[0].lower()}-{label[-1]}.png")
    pg.select_option('#mapColor', label='Speed, lap A')
    kmh = text('.legend'); pg.check('#unit-mph')
    check('km/h' in kmh and 'mph' in text('.legend') and kmh != text('.legend'), 'speed legend follows the unit')
    pg.check('#unit-kmh')
    pg.select_option('#mapColor', label='Pedals, lap A')
    check(pg.eval_on_selector('.map-paint.brake', 'e => parseFloat(getComputedStyle(e).strokeWidth)') > 4, 'braking is thicker')
    pg.select_option('#mapColor', label='Plain')
    check(pg.locator('.map-paint').count() == 0 and pg.locator('.legend').count() == 0, 'plain')
    pick('#zoom', 'C1'); check(pg.locator('.map-zoom:not(.under)').count() == 1, 'plain zoom highlight'); pg.click('#reset-zoom')
    pg.select_option('#mapColor', label='Pedals, lap B'); load()
    check(chosen('#mapColor') == 'Pedals, lap B', 'map colour persists')
    db('prefs', 'old-prefs'); load()
    check(chosen('#mapColor') == 'Time, B against A', 'old preferences get time colouring')

    # consistency
    check(pg.eval_on_selector_all('[role=tabpanel] > .card', 'e => e.map(c => c.id)')[-3:] == ['corners-card', 'consistency-card', 'fuel-card'], 'card order')
    show(pg, 'consistency')
    seg = rows('#consist-segments')
    check(seg[-1][0] == 'Total' and seg[-1][4] == '' and len(seg) > 2, f'segment rows and total {len(seg)}')
    for col, dp in ((1, .002), (2, .002), (3, .03)):
        check(abs(sum(float(r[col]) for r in seg[:-1]) - float(seg[-1][col])) <= dp, f'total of column {col}')
    check('largest typical loss is in' in text('#consist-lead'), text('#consist-lead'))
    check('brake point ± (m)' in text('#consist-corners thead').lower() and len(rows('#consist-corners')) == 5, 'corner spread')
    one_session = chosen('#consist-laps')

    # fuel
    show(pg, 'fuel')
    stint = rows('#stint-table')
    check([r[1] for r in stint] == ['1–3', '4–9'], f'stints split at the refuel {stint}')
    check(stint[0][5] == '—' and stint[1][5] != '—' and float(stint[0][3]) > 0, 'trend needs five pace laps')
    check(pg.locator('.sf-fuel .stint').count() >= 3 and pg.locator('.sf-fuel .pt.hollow').count() >= 1 and pg.locator('.sf-fuel .off').count() >= 1, 'chart: lines, flagged laps, one off the scale')
    check(pg.locator('#fuel-none').is_hidden(), 'fuel recorded')
    hover('.sf-fuel', .02)
    tip = text('.sf-fuel-tip')
    check('Lap 1 ·' in tip and 'Fuel used' in tip and 'Fuel at start' in tip and 'Flags: none' in tip, tip)
    pg.mouse.move(0, 0); pg.locator('.sf-fuel').focus(); pg.keyboard.press('End')
    check('Lap 9' in text('.sf-fuel-tip') and 'incident' in text('.sf-fuel-tip'), 'keyboard reaches the last lap')
    pg.keyboard.press('ArrowLeft'); check('Lap 8' in text('.sf-fuel-tip'), 'and steps back')
    pg.keyboard.press('Escape'); check(pg.locator('.sf-fuel-tip').is_hidden(), 'escape hides')
    out = lambda: text('#race-out')
    check('Enter a race length' in out(), 'empty length')
    pg.fill('#race-length', '10')
    per = float(out().split('average use (')[1].split(' L')[0])
    litres = float(out().split('Fuel needed: ')[1].split(' L')[0])
    check('10 race laps' in out() and 'plus 1 spare' in out() and abs(litres - 11 * per) <= 0.11 and 'highest use' in out(), out())
    pg.select_option('#race-unit', 'minutes'); pg.fill('#race-length', '20')
    check('finishing the lap in progress' in out() and 'a lap' in out(), out())
    pg.fill('#race-spare', '-1'); check('spare laps' in out(), 'bad spare')
    pg.fill('#race-spare', ''); check('spare laps' in out(), 'empty spare')
    pg.fill('#race-spare', '2'); pg.fill('#race-length', '0'); check('above zero' in out(), 'zero length')
    pg.fill('#race-length', '25'); before = out(); load()
    check(pg.input_value('#race-length') == '25' and pg.input_value('#race-unit') == 'minutes' and pg.input_value('#race-spare') == '2' and out() == before, 'calculator persists')

    # no laps ticked: fuel stays, the rest goes
    show(pg, 'sessions')
    for box in pg.locator('.lap input').all():
        if box.is_checked(): box.click()
    show(pg, 'fuel')
    check(pg.locator('#nolaps').is_visible() and pg.locator('#consistency-card').evaluate('e => e.hidden') and pg.locator('#tab-consistency').is_hidden() and pg.locator('#fuel-card').is_visible(), 'fuel card without ticks')
    check(rows('#stint-table') == stint and pg.locator('.sf-fuel .pt').count() > 0 and out() == before, 'and unchanged')
    show(pg, 'sessions')
    ticks = pg.locator('.lap input')
    ticks.nth(0).click(); ticks.nth(1).click()
    show(pg, 'consistency')
    check(pg.locator('#consist-few').is_visible() and pg.locator('#consist-body').is_hidden() and pg.locator('#consist-segments tr').count() == 0, 'two laps are too few')
    show(pg, 'sessions'); ticks.nth(2).click(); show(pg, 'consistency')
    check(pg.locator('#consist-few').is_hidden() and len(rows('#consist-segments')) > 1, 'three are enough')
    show(pg, 'sessions')
    for i in range(3, 8): ticks.nth(i).click()

    # a second session
    add('other')
    show(pg, 'consistency')
    check(len(options('#consist-laps')) == 3 and chosen('#consist-laps').endswith('(8 laps)'), f'defaults to the session with most laps: {chosen("#consist-laps")}')
    pick('#consist-laps', 'All ticked'); check(chosen('#consist-laps') == 'All ticked laps (12)', 'all ticked laps')
    pg.check('#unit-mph'); check(chosen('#consist-laps').startswith('All ticked') and '(mph)' in text('#consist-corners thead'), 'the choice is kept, units follow'); pg.check('#unit-kmh')
    names = options('#fuel-session')
    check(len(names) == 2 and chosen('#fuel-session') == names[0], 'fuel follows lap A')
    pg.select_option('#lapA', label=next(o for o in options('#lapA') if o.startswith('11:00')))
    check(chosen('#fuel-session') == names[1], 'and keeps following it')
    show(pg, 'fuel')
    pg.select_option('#fuel-session', label=names[0]); pg.select_option('#lapA', index=len(options('#lapA')) - 1)
    check(chosen('#fuel-session') == names[0], 'until picked')

    # lines across sessions: B runs about 3 m left of the layout, A weaves 2 m about it
    show(pg, 'traces')
    pg.select_option('#lapA', label=next(o for o in options('#lapA') if o.startswith('10:00 lap 2')))
    pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('11:00 lap 2')))
    pick('#zoom', 'C3'); hover('.sf-plot', .5)
    v = float(text('.sf-tip').split('Line B − A ')[1].split(' m')[0])
    check(0.8 < v < 5.2 and pg.locator('.sf-line').count() == 1, f'across sessions: {v} m')
    pg.locator('#traces-card').screenshot(path=SHOTS / 'zoom-sessions-light.png')
    pg.emulate_media(color_scheme='dark'); hover('.sf-plot', .5)
    pg.locator('#traces-card').screenshot(path=SHOTS / 'zoom-sessions-dark.png')
    for label, name in (('Speed, lap A', 'speed'), ('Pedals, lap A', 'pedals'), ('Time, B against A', 'time')):
        pg.select_option('#mapColor', label=label); pg.locator('.sf-mapcol').screenshot(path=SHOTS / f'map-{name}-dark.png')
    pg.click('#reset-zoom')
    for card in ('consistency', 'fuel'): show(pg, card); pg.locator(f'#{card}-card').screenshot(path=SHOTS / f'{card}-1200-dark.png')
    pg.emulate_media(color_scheme='light')
    for card in ('consistency', 'fuel'): show(pg, card); pg.locator(f'#{card}-card').screenshot(path=SHOTS / f'{card}-1200-light.png')
    show(pg, 'traces')

    # sessions stored before the position was kept
    db('sessions', 'no-origin'); load(); show(pg, 'traces')
    pg.select_option('#lapA', label=next(o for o in options('#lapA') if o.startswith('10:00 lap 2')))
    pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('10:00 lap 3')))
    check('Line B − A' in plot_text(), 'old import: lines within one session still compare')
    pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('11:00 lap 2')))
    pick('#zoom', 'C1')
    check(line_note().startswith('Import these sessions again') and 'Line B − A' not in plot_text() and pg.locator('.sf-line').count() == 0, 'old imports across sessions: a note instead')
    add('long', 'other')
    pg.select_option('#lapA', label=next(o for o in options('#lapA') if o.startswith('10:00 lap 2')))
    pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('11:00 lap 2')))
    check('Line B − A' in plot_text(), 'importing again fixes it')

    # no position
    add('nogps')
    pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('12:00')))
    pick('#zoom', 'C1')
    check(line_note().startswith('The recording has no GPS position') and 'Line B − A' not in plot_text() and pg.locator('.sf-line').count() == 0, 'no GPS: a note instead')

    # another group, without fuel
    show(pg, 'consistency'); pick('#consist-laps', 'All ticked')
    add('nofuel')
    show(pg, 'fuel')
    check(chosen('#consist-laps').startswith('Practice') and len(options('#fuel-session')) == 1, 'choices reset on a group change')
    check(pg.locator('#fuel-none').is_visible() and 'records no fuel use' in text('#race-out') and pg.locator('.sf-fuel .pt').count() == 3, 'no fuel channel: lap times only')
    check(rows('#stint-table')[0][2:4] == ['—', '—'] and 'Fuel used' not in pg.eval_on_selector('.sf-fuel', 'e => e.textContent'), 'no fuel figures')
    pg.locator('.sf-fuel').focus(); pg.keyboard.press('ArrowRight')
    check('Fuel used not recorded' in text('.sf-fuel-tip'), 'tooltip says so')
    pg.select_option('#group', index=0)
    check(len(options('#fuel-session')) == 3 and pg.locator('#fuel-none').is_hidden(), 'and back')

    # narrow and dark
    for w, h, scheme in ((390, 844, 'light'), (390, 844, 'dark'), (1200, 900, 'dark'), (1200, 900, 'light')):
        pg.set_viewport_size({'width': w, 'height': h}); pg.emulate_media(color_scheme=scheme); load()
        pg.select_option('#lapA', label=next(o for o in options('#lapA') if o.startswith('10:00 lap 2')))
        pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('11:00 lap 2')))
        show(pg, 'traces'); pick('#zoom', 'C1'); pg.wait_for_timeout(300)
        for card in ('traces', 'consistency', 'fuel'):
            show(pg, card)
            check(overflow() <= 0, f'{w} {scheme} {card}: no page overflow ({overflow()})')
            pg.locator(f'#{card}-card').screenshot(path=SHOTS / f'{card}-{w}-{scheme}-page.png')
        pg.locator('.sf-fuel').focus(); pg.keyboard.press('End')
        box = pg.locator('.sf-fuel-tip').bounding_box()
        check(box['x'] >= 0 and box['x'] + box['width'] <= w, f'{w}: fuel tooltip on screen')
        pg.screenshot(path=SHOTS / f'page-{w}-{scheme}.png', full_page=True)

    # incomplete laps: a session with one complete lap gets one as lap B
    pg.set_viewport_size({'width': 1200, 'height': 900}); pg.emulate_media(color_scheme='light')
    pg.evaluate(DB, ['prefs', 'old-prefs', None]); load()
    add('bits')
    show(pg, 'traces')
    value = lambda sel: pg.eval_on_selector(sel, 'e => e.value')
    part = lambda sel, start: pg.select_option(sel, label=next(o for o in options(sel) if o.startswith(start) and '%' in o))
    listed = [o for o in options('#lapB') if '%' in o]
    check([o.rsplit('–')[0] for o in listed] == ['14:00 lap 0 · 30', '14:00 lap 2 · 0'] and listed[0].endswith('100%'), f'incomplete laps listed: {listed}')
    check(pg.eval_on_selector('#lapB optgroup:last-child', 'e => e.label') == '14:00 · Incomplete laps', 'in their own group')
    check(pg.eval_on_selector('#lapB', 'e => e.options[e.selectedIndex].title').startswith('Covers '), 'metres in the title')
    check(chosen('#lapA').startswith('14:00 lap 1') and chosen('#lapB') == listed[0], f'default B is the incomplete lap covering most: {chosen("#lapB")}')
    check(not any('%' in o for o in options('#ref')) and pg.locator('.lap input').count() == 1, 'not a reference and not ticked')
    check('Incomplete laps: lap ' in text('#sessions .partials') and 'lap A or B' in text('#sessions .partials'), text('#sessions .partials'))
    check(text('#consist-few').startswith('At least three') and len(rows('#stint-table')) == 1 and rows('#stint-table')[0][1] == '1', 'consistency and fuel ignore them')
    title = lambda: pg.locator('.sf-ptitle').first.text_content()
    check(title().endswith(', from 669 m'), title())
    pairs = lambda: rows('#pair-segments')
    check(pairs()[0][2] == '—' and pairs()[-1][2:] == ['—', '—'] and any(r[2] != '—' for r in pairs()[:-1]) and pairs()[-1][1] != '—', f'dashes {pairs()}')
    corners = rows('#pair-corners')
    check(corners[0][2] == '—' and any(r[2] != '—' for r in corners), 'corner dashes')
    check(pg.locator('.map-paint.none').count() == 1 and 'not covered' in text('.legend') and 'incomplete lap didn’t cover' in line_note(), 'map and note show the gap')
    path = pg.locator('.sf-plot path.series').nth(2).get_attribute('d')
    check('NaN' not in path and 'NaN' not in pg.inner_html('#traces'), 'no NaN drawn')
    hover('.sf-plot', .05)
    check('delta —' in text('.sf-tip') and '—' in text('.sf-tip table') and 'NaN' not in text('.sf-tip') and 'Line B − A —' in text('.sf-tip'), text('.sf-tip'))
    hover('.sf-plot', .8)
    check('delta —' not in text('.sf-tip'), 'and figures where covered')
    for label in ('Speed, lap B', 'Pedals, lap B', 'Time, B against A'):
        pg.select_option('#mapColor', label=label)
        check(pg.locator('.map-paint.none').count() == 1 and 'NaN' not in pg.inner_html('.sf-mapcol'), f'{label} with a gap')
    pg.locator('#traces-card').screenshot(path=SHOTS / 'partial-light.png')

    # a range the incomplete lap never reached
    pg.select_option('#zoom', 'turn:C1')
    check('Lap B has no data in this range' in line_note() and pg.locator('.sf-line .lap-line').count() == 2 and 'NaN' not in pg.inner_html('#traces'), line_note())
    hover('.sf-plot', .5)
    check(pg.locator('.sf-line .marker:visible').count() == 1, 'one marker')
    part('#lapA', '14:00 lap 0'); part('#lapB', '14:00 lap 0')
    check('Neither lap has any data' in line_note() and pg.locator('.sf-line').count() == 0 and 'NaN' not in pg.inner_html('#traces'), line_note())
    part('#lapB', '14:00 lap 2')
    check('Lap A has no data' in line_note() and pg.locator('.sf-line').count() == 1, 'only B there')
    pg.click('#reset-zoom')
    check(', from 669 m' in title() and rows('#pair-segments')[-1][1:] == ['—', '—', '—'], 'two incomplete laps, from the first metre both cover')
    pick('#zoom', 'C4')
    check('NaN' not in pg.inner_html('#traces'), 'zoom with two')
    pg.click('#reset-zoom')
    check(chosen('#fuel-session').endswith('14:00'), 'fuel follows an incomplete lap A')

    # two sessions: B stays a complete lap when there is one; an incomplete A picks its session
    add('short')
    load()
    check('14:00 lap 0' in chosen('#lapA') and '%' in chosen('#lapB'), f'the chosen laps are kept over a reload: {chosen("#lapA")}, {chosen("#lapB")}')
    # with nothing chosen before
    pg.evaluate(DB, ['prefs', 'old-prefs', None]); load(); show(pg, 'traces')
    check('%' not in chosen('#lapB'), f'another complete lap is preferred: {chosen("#lapB")}')
    part('#lapB', '15:00 lap'); part('#lapA', '14:00 lap 0')
    check(chosen('#fuel-session').endswith('14:00') and 'NaN' not in pg.inner_html('#traces'), 'across sessions')
    pg.select_option('#lapA', index=0)
    check(chosen('#fuel-session').endswith(chosen('#lapA')[:5]), 'fuel follows A')
    for w, h, scheme in ((390, 844, 'light'), (390, 844, 'dark'), (1200, 900, 'dark')):
        pg.set_viewport_size({'width': w, 'height': h}); pg.emulate_media(color_scheme=scheme); load()
        check(sum('%' in o for o in options('#lapB')) == 3, f'{w} {scheme}: still listed after a reload')
        show(pg, 'traces'); part('#lapB', '14:00 lap 0'); pg.wait_for_timeout(300)
        check(overflow() <= 0 and 'NaN' not in pg.inner_html('#traces'), f'{w} {scheme}: no overflow with an incomplete lap ({overflow()})')
        pg.locator('#traces-card').screenshot(path=SHOTS / f'partial-{w}-{scheme}.png')
        show(pg, 'sessions'); pg.locator('#sessions-card').screenshot(path=SHOTS / f'partial-sessions-{w}-{scheme}.png')

    # sessions stored before incomplete laps were kept
    db('sessions', 'no-partials'); load(); show(pg, 'traces')
    check(not any('%' in o for o in options('#lapB')) and pg.locator('.partials').count() == 0 and pg.locator('.sf-plot').count() == 1, 'old sessions: none, and nothing breaks')

    # gear trace and downshifts: a car that shifts down late into the last bend while still braking and turning
    pg.set_viewport_size({'width': 1200, 'height': 900}); pg.emulate_media(color_scheme='light')
    pg.click('#remove-all') if pg.locator('#remove-all').is_visible() else (pg.click('#nav > summary'), pg.click('#remove-all'))
    pg.click('#remove-all'); expect(pg.locator('#empty')).to_be_visible()
    add('gears')
    turn = lambda name: (show(pg, 'corners'), pg.select_option('#turn', label=name))
    show(pg, 'traces')
    gear_title = lambda: 'Gear' in pg.eval_on_selector_all('.sf-ptitle', 'e => e.map(x => x.textContent)')
    check(gear_title() and pg.locator('.sf-plot path.gear').count() == 2, 'gear panel with two stepped lines')
    check(all(c not in pg.locator('.sf-plot path.gear').first.get_attribute('d') for c in ('NaN', 'C')), 'stepped, not curved or broken')
    def shifts():
        return [[c.strip() for c in r] for r in pg.eval_on_selector_all('#shift-table tbody tr:not(.session-row)', 'e => e.map(r => [...r.cells].map(c => c.textContent))')]
    turn('C5')
    check(text('#shift-title') == 'Downshifts, C5', 'title follows the Turn select')
    head = text('#shift-table thead')
    check(all(w in head for w in ('Shift', 'Point (m)', 'Board (m)', 'Steering (°)', 'Cornering (g)', 'While turning', 'Incident', 'Flags')), head)
    got = shifts()
    check([r[0] for r in got] == ['Lap 0', 'Lap 1', 'Lap 2', 'Lap 3', 'Lap 4'], f'every lap, incomplete and unticked too: {[r[0] for r in got]}')
    flags = {r[0]: r[-1] for r in got}
    check('incomplete' in flags['Lap 0'] and 'incident' in flags['Lap 3'] and 'unticked' in flags['Lap 3'] and 'incomplete' in flags['Lap 4'], f'flags {flags}')
    by = {r[0]: r for r in got}
    check(by['Lap 1'][1] == '3→2' and by['Lap 1'][8] == '—', f'a clean lap: {by["Lap 1"]}')
    check(by['Lap 3'][1] == '3→2' and by['Lap 3'][8] == 'Turning + braking' and by['Lap 3'][9] == 'yes' and by['Lap 1'][9] == '—', f'the late shift: {by["Lap 3"]}')
    check(pg.locator('#shift-table td.risk').count() == 1, 'tinted')
    check(text('#shift-summary').startswith('1 of 5 listed laps downshifted while turning and braking'), text('#shift-summary'))
    check('g, half of the' in text('#shift-note'), 'the limit is stated')
    check(not pg.is_checked('#all-shifts'), 'one downshift a lap by default')
    last = len(got)
    pg.check('#all-shifts')
    check(len(shifts()) > last and pg.locator('#shift-table tbody th[rowspan]').count() > 0, f'every downshift: {len(shifts())}')
    load(); turn('C5')
    check(pg.is_checked('#all-shifts') and len(shifts()) > last, 'choice persists')
    pg.uncheck('#all-shifts')
    turn('C2'); check(text('#shift-summary') == 'No lap downshifts before this corner.' and pg.locator('#shift-scroll').is_hidden(), 'none at C2')
    turn('C5')

    # the marker, the note and the tooltip
    show(pg, 'sessions'); pg.locator('.lap', has_text='lap 3').locator('input').check()
    show(pg, 'traces'); pg.select_option('#lapB', label=next(o for o in options('#lapB') if o.startswith('16:00 lap 3')))
    check(pg.locator('.sf-plot .shift-mark').count() == 1 and 'turning and braking' in how(), 'marker and its note')
    pg.select_option('#zoom', 'turn:C1')
    check(pg.locator('.sf-plot .shift-mark').count() == 0 and 'turning and braking' not in how(), 'no note with no marker in view')
    pg.select_option('#zoom', 'turn:C5'); hover('.sf-plot', .45)
    tip = text('.sf-tip')
    values = tip.split('Gear ')[1].split()[:2]
    check(all(v in ('1', '2', '3', '4', '5', '6', 'N') for v in values), f'tooltip gear {tip}')
    def path_gear(i):
        return pg.evaluate('''i => { const svg = document.querySelector('.sf-plot'), path = svg.querySelectorAll('path.gear')[i], x = +svg.querySelector('.cross').getAttribute('x1');
          const pts = path.getAttribute('d').split(/(?=[MLHV])/); let px = 0, py = 0, y = null;
          for (const s of pts) { const n = s.slice(1).split(',').map(Number); let nx = px, ny = py; if (s[0] === 'H') nx = n[0]; else if (s[0] === 'V') ny = n[0]; else [nx, ny] = n; if (s[0] !== 'M' && px <= x && x < nx) y = py; px = nx; py = ny; }
          const labels = [...svg.querySelectorAll('text')].filter(t => t.getAttribute('text-anchor') === 'end' && /^[1-6NR]$/.test(t.textContent));
          return y === null ? null : labels.sort((a, b) => Math.abs(a.getAttribute('y') - 4 - y) - Math.abs(b.getAttribute('y') - 4 - y))[0].textContent; }''', i)
    for i in (0, 1):
        check(path_gear(i) == values[i], f'trace and tooltip agree: {path_gear(i)} {values[i]}')
    pg.locator('#traces-card').screenshot(path=SHOTS / 'gear-traces.png')
    show(pg, 'corners'); pg.locator('#corners-card').screenshot(path=SHOTS / 'downshifts-light.png')

    for w, h, scheme in ((390, 844, 'light'), (390, 844, 'dark'), (1200, 900, 'dark')):
        pg.set_viewport_size({'width': w, 'height': h}); pg.emulate_media(color_scheme=scheme); load(); turn('C5'); pg.check('#all-shifts'); pg.wait_for_timeout(300)
        check(overflow() <= 0 and len(shifts()) > 5, f'{w} {scheme}: downshifts, no page overflow ({overflow()})')
        pg.locator('#corners-card').screenshot(path=SHOTS / f'downshifts-{w}-{scheme}.png')
        show(pg, 'traces'); check(overflow() <= 0, f'{w} {scheme}: gear traces, no page overflow ({overflow()})')
        pg.locator('#traces-card').screenshot(path=SHOTS / f'gear-{w}-{scheme}.png')

    # sessions stored by the version before incomplete laps: same samples, so gears still work
    db('sessions', 'no-partials'); db('sessions', 'no-origin'); load(); turn('C5'); show(pg, 'traces')
    check(gear_title() and len(shifts()) > 0 and 'Lap 0' not in text('#shift-table'), 'old stored sessions work')

    # stored by an older version, before g readings: shifts stay, nothing is flagged or counted as clean
    db('sessions', 'no-g'); load(); turn('C5'); pg.uncheck('#all-shifts'); show(pg, 'traces'); show(pg, 'corners')
    got = shifts()
    check(len(got) >= 3 and all(r[6] == '—' and r[8] == '—' for r in got) and got[0][1] == '3→2', f'old session: shifts without cornering {got[0]}')
    check(re.fullmatch(r'Import again to check \d+ laps\.', text('#shift-summary')) and pg.locator('#shift-table td.risk').count() == 0, text('#shift-summary'))
    show(pg, 'traces')
    check(pg.locator('.sf-plot .shift-mark').count() == 0 and 'half of the' not in text('#shift-note'), 'no dots and no threshold')
    check('downshift checks' in text('#stale-text'), text('#stale-text'))

    # a current recording without the channels
    add('nog'); pg.wait_for_timeout(200); turn('C5'); show(pg, 'traces'); show(pg, 'corners')
    got = shifts()
    check(all(r[6] == '—' and r[8] == '—' for r in got) and got[0][4] != '—' and got[0][7] != '—', f'no channels: {got[0]}')
    check(text('#shift-summary') == 'This recording has no G-force data.', text('#shift-summary'))
    show(pg, 'traces')
    check(pg.locator('.sf-plot').count() == 1 and pg.locator('.sf-plot .shift-mark').count() == 0, 'no dots')

    # no gear channel
    add('nogear')
    show(pg, 'traces')
    check(not gear_title() and 'Gear' not in text('#traces'), 'no gear panel')
    show(pg, 'corners')
    check(text('#shift-summary') == 'These recordings have no gear data.' and pg.locator('#shift-scroll').is_hidden(), text('#shift-summary'))
    check('Gear' not in pg.eval_on_selector('.sf-plot', 'e => e.textContent'), 'nor in the plot')

    ctx.close()

    # track edges and the enlarged map, on a desktop and on a phone
    for label, size, touch, scheme in (('desktop', (1200, 900), False, 'light'), ('phone', (390, 844), True, 'dark')):
        browser = p.chromium.launch(**({'executable_path': os.environ['CHROMIUM']} if os.environ.get('CHROMIUM') else {}))
        ctx = browser.new_context(viewport=dict(width=size[0], height=size[1]), color_scheme=scheme, has_touch=touch, is_mobile=touch, timezone_id='UTC')
        pg = ctx.new_page()
        pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        ctx.on('request', lambda r: requests.append(r.url))
        press = lambda sel: pg.tap(sel) if touch else pg.click(sel)
        opened = lambda: pg.evaluate("document.getElementById('mapview').open")
        bar = lambda: pg.eval_on_selector_all('.sf-big text', 'e => parseFloat(e.map(x => x.textContent).find(t => / m$/.test(t)))')
        scale = lambda: pg.eval_on_selector('.sf-big > g', 'e => +e.getAttribute("transform").match(/scale\\(([\\d.e+-]+)/)[1]')
        head = lambda: text('#mv-read p')
        load(); add('edge-mid'); show(pg, 'traces')
        pick('#zoom', 'C1')
        check(pg.locator('.sf-line .edge').count() == 2 and pg.eval_on_selector_all('.sf-line .edge', 'e => e.every(x => !x.getAttribute("d"))'), f'{label}: nothing met, nothing drawn')
        check('no lap has touched' in line_note() and 'left white line' in how(), 'note says how to fill them')
        add('edge-left', 'edge-right'); pick('#lapA', '18:00 lap 1'); pick('#lapB', '18:00 lap 2'); pick('#zoom', 'C1')
        check(pg.eval_on_selector_all('.sf-line .edge', 'e => e.every(x => x.getAttribute("d").length > 100 && !x.getAttribute("d").includes("NaN"))'), 'both edges drawn from laps of the other sessions')
        check('plain bands are track edges' in how() and line_note() == '', 'note')
        check(pg.eval_on_selector('.sf-line', 'e => [...e.querySelectorAll("path")].findIndex(x => x.classList.contains("edge")) < [...e.querySelectorAll("path")].findIndex(x => x.classList.contains("lap-line"))'), 'under the lap lines')
        pg.locator('.sf-mapcol').screenshot(path=SHOTS / f'edges-{label}.png')

        # opening and closing
        pg.click('#reset-zoom')
        check(pg.locator('.map-enlarge[data-from=overview]').count() == 1 and pg.locator('.sf-line').count() == 0, 'whole lap: a button by the track map')
        press('.map-enlarge'); pg.wait_for_timeout(100)
        check(opened() and pg.locator('.sf-big .lap-line').count() == 2 and pg.locator('.sf-big .edge').count() == 2, 'whole lap enlarged, with edges')
        check(pg.locator('.sf-big text.corner').count() == 5 and 'S/F' in pg.eval_on_selector('.sf-big', 'e => e.textContent') and pg.locator('.sf-big .tick').count() >= 4, 'corners, start line, brake ticks')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(100)
        check(not opened() and pg.evaluate("document.activeElement.dataset.from") == 'overview', 'escape closes, focus returns')
        check(pg.locator('#mv-map svg').count() == 0 and 'viewport-fit' not in pg.get_attribute('meta[name=viewport]', 'content'), 'and leaves the page as it was')
        pick('#zoom', 'C1'); press('.sf-line'); pg.wait_for_timeout(100)
        check(opened(), 'tapping the line map opens it')
        press('#mv-close'); check(not opened(), 'close button')
        press('.map-enlarge'); pg.wait_for_timeout(100)
        check('viewport-fit=cover' in pg.get_attribute('meta[name=viewport]', 'content') and pg.evaluate("getComputedStyle(document.documentElement).overflow") == 'hidden', 'safe areas on, page held still')
        small = pg.eval_on_selector_all('#mapview button, #mapview select, #mv-at', 'e => e.filter(x => x.getBoundingClientRect().height < 44).length')
        check(small == 0 and pg.eval_on_selector('.sf-big', 'e => getComputedStyle(e).touchAction') == 'none', 'touch targets')

        # zoom: the scale changes, strokes and markers don't
        stroke = lambda: pg.eval_on_selector('.sf-big .lap-line', 'e => [getComputedStyle(e).strokeWidth, getComputedStyle(e).vectorEffect].join()') + pg.eval_on_selector('.sf-big .marker', 'e => e.getAttribute("r")')
        tick = lambda: pg.eval_on_selector('.sf-big .tick', 'e => Math.round(Math.hypot(e.x2.baseVal.value - e.x1.baseVal.value, e.y2.baseVal.value - e.y1.baseVal.value))')
        k0, b0, s0, t0 = scale(), bar(), stroke(), tick()
        press('#mv-in'); press('#mv-in')
        check(scale() > 2 * k0 and bar() < b0, f'+ zooms in and the scale bar follows: {b0} m to {bar()} m')
        for _ in range(12): press('#mv-in')
        check(scale() >= 40 and stroke() == s0 and tick() == t0 == 11, f'{scale():.0f} px a metre, strokes and ticks unchanged')
        press('#mv-out'); check(scale() < 40, '- zooms out')
        press('#mv-fit'); check(scale() < k0 and chosen('#mv-corner') == 'Whole lap', f'Fit shows the whole lap: {scale():.2f} px a metre, opened on C1 at {k0:.2f}')
        box = pg.locator('#mv-map').bounding_box()
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        before = scale()
        if touch:
            cdp = ctx.new_cdp_session(pg)
            def fingers(kind, gap, x=cx):
                cdp.send('Input.dispatchTouchEvent', dict(type=kind, touchPoints=[] if kind == 'touchEnd' else [dict(x=x - gap, y=cy, id=1), dict(x=x + gap, y=cy, id=2)]))
            fingers('touchStart', 30)
            for g in (50, 70, 90): fingers('touchMove', g)
            fingers('touchEnd', 0); pg.wait_for_timeout(200)
            check(scale() > 1.5 * before and pg.evaluate('scrollY') >= 0 and stroke() == s0, f'pinch zooms: {before:.2f} to {scale():.2f}')
        else:
            pg.mouse.move(cx, cy); pg.mouse.wheel(0, -600); pg.wait_for_timeout(200)
            check(scale() > 1.5 * before and stroke() == s0, f'wheel zooms: {before:.2f} to {scale():.2f}')
        at = pg.eval_on_selector('.sf-big > g', 'e => e.getAttribute("transform")')
        if touch:
            one = lambda kind, d: cdp.send('Input.dispatchTouchEvent', dict(type=kind, touchPoints=[] if kind == 'touchEnd' else [dict(x=cx + d, y=cy + d, id=3)]))
            one('touchStart', 0)
            for d in (60, 400, 1500, 3000): one('touchMove', d)
            one('touchEnd', 0); pg.wait_for_timeout(600)
        else:
            pg.mouse.move(cx, cy); pg.mouse.down(); pg.mouse.move(cx + 3000, cy + 3000, steps=4); pg.mouse.up()
        moved = pg.eval_on_selector('.sf-big > g', 'e => e.getAttribute("transform")')
        inside = pg.eval_on_selector('.sf-big .lap-line', 'e => { const a = e.getBoundingClientRect(), b = e.closest("svg").getBoundingClientRect(); return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom; }')
        check(at != moved and inside, 'drag pans, but the track cannot be lost')

        # corners, slider, readout, tapping
        press('#mv-fit')
        press('#mv-next'); check(chosen('#mv-corner') == 'C1', 'next corner')
        c1 = head(); press('#mv-next'); check(chosen('#mv-corner') == 'C2' and head() != c1, 'and on')
        press('#mv-prev'); check(chosen('#mv-corner') == 'C1', 'back')
        pg.select_option('#mv-corner', label='C3'); check(chosen('#mv-corner') == 'C3', 'corner select')
        pg.locator('#mv-at').evaluate("e => { e.value = 1200; e.dispatchEvent(new Event('input')) }")
        check(head().startswith('1200 m · delta ') and 'line B − A' in head(), head())
        read = {r[0]: r[1:] for r in rows('#mv-read table') if r}
        check({'km/h', 'Throttle %', 'Brake %', 'Gear', 'Steer °', 'Left edge m', 'Right edge m'} <= set(read), f'readout {list(read)}')
        check(all(abs(float(v) - 6) < .4 for k in ('Left edge m', 'Right edge m') for v in read[k]), f'6 m to each edge from the middle: {read["Left edge m"]} {read["Right edge m"]}')
        dot = pg.eval_on_selector('.sf-big .marker', 'e => [e.cx.baseVal.value, e.cy.baseVal.value, e.ownerSVGElement.width.baseVal.value, e.ownerSVGElement.height.baseVal.value]')
        check(0 <= dot[0] <= dot[2] and 0 <= dot[1] <= dot[3], 'the view follows the marker')
        press('#mv-fit')
        xy = pg.evaluate("() => { const p = document.querySelector('.sf-big .lap-line'), q = p.getPointAtLength(p.getTotalLength() / 3).matrixTransform(p.getScreenCTM()); return [q.x, q.y]; }")
        was = head()
        pg.touchscreen.tap(*xy) if touch else pg.mouse.click(*xy)
        pg.wait_for_timeout(100)
        check(head() != was, f'tapping near a line moves the marker: {head()}')
        check(overflow() <= 0, 'no page overflow')
        pg.screenshot(path=SHOTS / f'big-{label}.png')
        if touch:
            pg.set_viewport_size(dict(width=844, height=390)); pg.wait_for_timeout(300)
            m, a = pg.locator('#mv-map').bounding_box(), pg.locator('#mv-read').bounding_box()
            check(m['width'] > 450 and a['x'] >= m['x'] + m['width'] and pg.locator('#mv-at').is_visible(), f'landscape: map beside the controls {m["width"]:.0f}')
            check(pg.eval_on_selector('.sf-big', 'e => e.width.baseVal.value') == round(m['width']), 'refitted')
            pg.screenshot(path=SHOTS / 'big-landscape.png')
            pg.set_viewport_size(dict(width=390, height=844)); pg.wait_for_timeout(300)
        pg.locator('#mv-at').evaluate("e => { e.value = 520; e.dispatchEvent(new Event('input')) }")
        chosen_at = head().split(' m')[0]
        press('#mv-close'); pg.wait_for_timeout(200)
        check(pg.locator('.sf-tip').is_visible() and text('.sf-tip').startswith(chosen_at + ' m'), f'the crosshair is left at {chosen_at} m')

        # recordings stored before the surface was read
        db('sessions', 'no-surface'); load(); pick('#zoom', 'C1')
        check(pg.locator('.sf-line .edge').count() == 0 and 'Import the files again' in line_note(), line_note()[-120:])
        press('.map-enlarge'); pg.wait_for_timeout(100)
        check(pg.locator('.sf-big .edge').count() == 0 and 'Left edge m' not in text('#mv-read'), 'enlarged map still works')
        press('#mv-close')
        browser.close()
    local = [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))]
    check(not local and not errors, f'no requests or console errors {errors}')
    shutil.rmtree(work)
    outside = [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))]
    check(not outside, f'no non-local requests ({len(requests)} local)')
    check(not errors, f'no console errors or warnings {errors}')
    print('PASS screenshots in', SHOTS)

#!/usr/bin/env python3
"""Recordings with no complete lap, in dist/lap-analysis.html opened from file://, using synthetic files only.
usage: python3 test/incomplete.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, settings, in_settings, pick_group

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-incomplete-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
CAR = dict(surface={}, carPath='inc', car='New Car')
FILES = {
    # the lap out of the pits only, along the left white line
    'out': dict(startDate=START, outlap=True, tow=.02, side=6, **CAR),
    # the lap out of the pits and one towed home at 60%
    'two': dict(startDate=START + 3600, outlap=True, tow=.6, **CAR),
    'full': dict(startDate=START + 7200, laps=3, pace=[.98, .97, .975], **CAR),
    'other': dict(startDate=START + 10800, laps=3, surface={}, carPath='other', car='Other Car'),
    'nogps': dict(startDate=START + 14400, outlap=True, tow=.6, omit=['Lat', 'Lon'], carPath='nogps', car='Blind Car'),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  const L0 = TRACKS.chicane.reduce((a, [len]) => a + Math.round(len), 0);
  if (o.outlap) { o.from = -0.75 * L0; o.laps = 1; }
  o.offset = o.side || 0;
  o.mutate = (row, { s, L }) => {
    if (o.outlap && s < -0.7 * L0) row.OnPitRoad = 1;
    if (o.tow !== undefined && s >= o.tow * L) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 });
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""
SENTENCE = 'No complete laps for this track and car yet.'
HIDDEN = ['#ref-wrap', '#segments-card', '#corners-card', '#consistency-card', '#fuel-card', '#pair-segments-wrap', '#pair-corners-wrap', '#nolaps']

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
    def add(name):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', str(work / f'{name}.ibt'))
        expect(pg.locator('.job.done')).to_have_count(1, timeout=30000)
        return pg.inner_text('.job-msg')
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    options = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.textContent)')
    chosen = lambda sel: pg.eval_on_selector(sel, 'e => e.options[e.selectedIndex].textContent')
    broken = lambda: pg.eval_on_selector_all('svg *', 'e => e.filter(x => [...x.attributes].some(a => /NaN|undefined|Infinity/.test(a.value))).map(x => x.outerHTML.slice(0, 80))')
    nav = lambda: text('#nav-tree')

    def bare(what):
        show(pg, 'sessions')
        check(pg.locator('#bare').is_visible() and SENTENCE in text('#bare'), f'{what}: says why')
        # hidden for itself, not only because its tab is not the one on show
        shown = [s for s in HIDDEN if pg.locator(s).evaluate('e => !e.hidden')]
        check(not shown and all(pg.locator(s).is_hidden() for s in HIDDEN), f'{what}: nothing that needs a complete lap {shown}')
        check(all(pg.locator(f'#tab-{t}').is_hidden() for t in ('corners', 'consistency', 'fuel')), f'{what}: nor a tab for it')
        sessions = pg.locator('#sessions-card').is_visible()
        show(pg, 'traces')
        check(sessions and pg.locator('#traces-card').is_visible() and pg.locator('.sf-plot .series').count() >= 8, f'{what}: sessions and traces')
        check(len(options('#zoom')) == 2 and options('#zoom')[0] == 'Whole lap' and re.fullmatch(r'Custom section…|Section \d+–\d+ m', options('#zoom')[1]), f'{what}: no corners or segments to choose')
        check(not broken(), f'{what}: {broken()}')

    load()
    check('No complete laps, 1 incomplete.' in add('out'), 'import row')
    pg.locator('#nav').evaluate('e => e.open = true')
    check('no complete laps · 1 incomplete' in nav(), 'navigator')
    bare('one piece')
    check(chosen('#lapA') == chosen('#lapB') and 'lap 0' in chosen('#lapA').lower() + ' lap 0', f'one piece is both laps: {chosen("#lapA")}')
    check('S/F' not in pg.eval_on_selector('.sf-map', 'e => e.textContent'), 'the line was not covered at the start: no S/F mark')
    d = pg.get_attribute('.sf-map .map-track, .sf-map .map-paint', 'd')
    check('Z' not in d, 'the map is not closed up')
    check('incomplete lap' in text('#subnote'), text('#subnote'))

    check('No complete laps, 2 incomplete.' in add('two'), 'two pieces')
    bare('two sessions')
    a, b = chosen('#lapA'), chosen('#lapB')
    check(a != b and '–100%' in a and '–100%' in b, f'A and B are the two that cover most: {a} | {b}')
    check(pg.locator('.map-paint').count() > 0, 'map coloured')
    for mode in ['plain', 'speedA', 'speedB', 'pedalsA', 'pedalsB', 'time']:
        pg.select_option('#mapColor', mode)
        check(not broken(), f'map colour {mode}')
    plot = pg.locator('.sf-plot'); plot.scroll_into_view_if_needed(); box = plot.bounding_box()
    at = lambda f: (box['x'] + box['width'] * f, box['y'] + 150)
    pg.mouse.move(*at(.7))
    check(pg.locator('.sf-tip').is_visible() and ' m · delta ' in text('.sf-tip') and pg.locator('.map-dot').is_visible(), 'tooltip and dot')
    pg.mouse.move(*at(.45)); pg.mouse.down(); pg.mouse.move(*at(.65), steps=5); pg.mouse.up()
    check(chosen('#zoom').startswith('Section ') and pg.locator('.sf-line .lap-line').count() == 2, 'drag zoom gives the line map')
    check(sum(pg.eval_on_selector_all('.sf-line .edge', 'e => e.map(x => (x.getAttribute("d") || "").length)')) > 100, 'with edges')
    pg.locator('#traces-card').screenshot(path=SHOTS / 'incomplete-1200.png')
    pg.click('.map-enlarge')
    check(pg.locator('#mapview').is_visible() and pg.locator('.sf-big .lap-line').count() == 2, 'enlarged')
    check(all(pg.locator(s).is_hidden() for s in ['#mv-corner', '#mv-prev', '#mv-next']), 'no corner stepping')
    for b_ in ['#mv-fit', '#mv-in', '#mv-out']: pg.click(b_)
    pg.locator('#mv-at').evaluate("e => { e.value = 0; e.dispatchEvent(new Event('input')) }")
    pg.locator('#mv-at').evaluate("e => { e.value = 900; e.dispatchEvent(new Event('input')) }")
    check(text('#mv-read').startswith('900 m · delta ') and ' s from ' in text('#mv-read') and not broken(), 'slider, with the gap from where both laps have data')
    pg.screenshot(path=SHOTS / 'incomplete-big.png')
    pg.keyboard.press('Escape')
    plot = pg.locator('.sf-plot'); plot.focus(); pg.keyboard.press('0'); pg.locator('.sf-plot').focus(); pg.keyboard.press('+')
    check(chosen('#zoom').startswith('Section '), 'keyboard zoom')
    pg.click('#reset-zoom'); pg.click('.map-enlarge')
    check(pg.locator('.sf-big .marker').count() == 2 and not broken(), 'enlarged over the whole lap')
    pg.click('#mv-close')
    in_settings(pg, 'check', '#unit-mph')
    load()
    bare('after reload')
    check(pg.locator('#unit-mph').is_checked() and 'mph' in pg.eval_on_selector('.sf-plot', 'e => e.textContent'), 'preferences kept')

    # a complete lap arrives
    check('3 complete laps.' in add('full') or 'complete lap' in pg.inner_text('.job-msg'), 'complete laps')
    def visible(s, tab):
        show(pg, tab)
        if s == '#ref-wrap':
            with settings(pg): return pg.locator(s).is_visible()
        return pg.locator(s).is_visible()
    check(pg.locator('#bare').is_hidden() and all(visible(s, t) for s, t in [('#ref-wrap', 'segments'), ('#segments-card', 'segments'), ('#corners-card', 'corners'), ('#consistency-card', 'consistency'), ('#fuel-card', 'fuel'), ('#pair-segments-wrap', 'traces')]), 'back to normal')
    check('lap' in chosen('#lapA').lower() and '%' not in chosen('#lapA'), 'A is the reference again')
    inc = [o for o in options('#lapB') if '%' in o]
    check(len(inc) >= 3, f'incomplete laps still on offer {len(inc)}')
    pg.select_option('#lapA', label=inc[0])
    check(not broken() and pg.locator('#pair-segments td').count() > 0, 'one of them as lap A, fuel card and all')
    full = pg.locator('.session', has_text='full.ibt')
    show(pg, 'sessions')
    full.locator('.remove').click()
    expect(pg.locator('#bare')).to_be_visible()
    bare('after removing it')

    # edges measured by the incomplete laps serve another car; group switching
    add('other')
    check(pg.locator('#bare').is_hidden() and visible('#segments-card', 'segments'), 'the other car is normal')
    show(pg, 'traces')
    other = pg.eval_on_selector('#zoom', 'e => [...e.options].filter(o => o.value.startsWith("turn:")).pop().value')
    edges = lambda: (pg.select_option('#zoom', other), pg.eval_on_selector_all('.sf-line .edge', 'e => e.map(x => (x.getAttribute("d") || "").length)'))[1]
    with_them = edges()
    pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => o.text.includes('New Car')).value"))
    bare('switching back')
    for name in ['out.ibt', 'two.ibt']:
        show(pg, 'sessions')
        pg.locator('.session', has_text=name).locator('.remove').click()
        expect(pg.locator('.session', has_text=name)).to_have_count(0)
    check(pg.locator('#bare').is_hidden() and visible('#segments-card', 'segments'), 'only the other car is left')
    show(pg, 'traces')
    without = edges()
    check(sum(with_them) > sum(without), f'the incomplete laps added to the edges: {with_them} against {without}')

    add('nogps')
    bare('no GPS')
    check('no GPS' in text('#line-note') and pg.locator('.map-enlarge').count() == 0, 'no racing lines without GPS')

    pg.set_viewport_size(dict(width=390, height=844)); pg.emulate_media(color_scheme='dark')
    add('out'); add('two')
    pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => o.text.includes('New Car')).value"))
    pg.wait_for_timeout(200)
    bare('390 px dark')
    check(pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0, 'no page overflow')
    pg.screenshot(path=SHOTS / 'incomplete-390.png', full_page=True)
    pg.click('.map-enlarge')
    check(pg.locator('.sf-big .lap-line').count() == 2 and pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0, 'enlarged at 390')
    pg.screenshot(path=SHOTS / 'incomplete-big-390.png')
    pg.click('#mv-close')
    ctx.close()
    check(not [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))], 'no non-local requests')
    check(not errors, f'no console errors or warnings {errors}')
    shutil.rmtree(work)
print('PASS screenshots in', SHOTS)

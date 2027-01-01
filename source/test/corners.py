#!/usr/bin/env python3
"""Corner time and entry speed in dist/lap-analysis.html opened from file://, using synthetic files only.
usage: python3 test/corners.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-corner-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
fs.writeFileSync(process.argv[2] + '/laps.ibt', makeIbt(TRACKS.chicane, { laps: 5, pace: [0.97, 0.99, 0.98, 1, 0.96] }).buffer);"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    opts = dict(viewport={'width': 1200, 'height': 900}, color_scheme='light', timezone_id='UTC')
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors = []
    ctx = p.chromium.launch_persistent_context(str(work / 'profile'), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    rows = lambda sel: [[c.strip() for c in r] for r in pg.eval_on_selector_all(sel + ' tbody tr', 'e => e.map(r => [...r.cells].map(c => c.textContent))')]
    heads = lambda sel: pg.eval_on_selector_all(sel + ' thead tr:first-child th', 'e => e.map(c => c.textContent)')
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    secs = lambda r: float(r[1].replace('best', ''))

    load()
    pg.set_input_files('#file', str(work / 'laps.ibt'))
    expect(pg.locator('.job.done')).to_have_count(1, timeout=30000)
    show(pg, 'corners')
    h = heads('#corners-table')
    check(h[:4] == ['Lap', 'Corner time (s)', 'Gap to best (s)', 'Lap time (s)'], f'first columns {h[:4]}')
    check(h.index('Entry speed (km/h)') == h.index('Min speed (km/h)') - 1, 'entry speed before min speed')
    r = rows('#corners-table')
    times = [secs(x) for x in r]
    check(pg.is_checked('#sort-corner') and times == sorted(times) and r[0][1].endswith('best') and r[0][2] == '0.000', f'sorted by corner time {times}')
    check(pg.eval_on_selector('#corners-table td.quickest', 'e => +getComputedStyle(e).fontWeight') >= 700, 'best is bold and says so')
    check(all(abs(float(x[2]) - (secs(x) - times[0])) < .0015 for x in r), 'gaps')
    s = text('#corner-best')
    check(s.startswith('Quickest through C') and r[0][0] in s and f'{times[0]:.3f} s' in s and 'ahead of the next' in s, s)
    note = text('#corners-note')
    check('Corner time runs from' in note and 'Entry speed is at' in note and 'exit speed' in pg.text_content('#dd-corner-time'), note[:200])
    pg.check('#sort-lap')
    lap = [float(x[3]) for x in rows('#corners-table')]
    check(lap == sorted(lap), 'sorted by lap time')
    load()
    check(pg.is_checked('#sort-lap'), 'the choice is kept')
    pg.check('#sort-corner')
    pair = rows('#pair-corners')
    check(all(abs(float(x[3]) - (float(x[2]) - float(x[1]))) < .0015 for x in pair), 'A, B and B − A corner time')
    check(any(pg.eval_on_selector_all('#pair-corners tbody td:nth-child(4)', 'e => e.map(c => c.style.backgroundColor)')), 'tinted')
    check('Entry speed (km/h)' in heads('#pair-corners'), 'entry speed in the pair table')
    c = text('#consist-corners thead')
    check('corner time ± (s)' in c.lower() and 'entry speed ± (km/h)' in c.lower(), c)
    check('Corner time and gates' in pg.eval_on_selector('#definitions', 'e => e.textContent'), 'defined')

    pg.set_viewport_size(dict(width=390, height=844)); pg.emulate_media(color_scheme='dark'); load()
    show(pg, 'corners')
    pg.locator('#corner-tools .more-cols').click()
    wrap = pg.locator('#corners-table').locator('xpath=..')
    wrap.scroll_into_view_if_needed()
    edge = wrap.bounding_box()
    gap = pg.locator('#corners-table tbody tr:first-child td').nth(1).bounding_box()
    check(gap['x'] + gap['width'] <= edge['x'] + edge['width'] + 1, f'corner time and gap visible at 390 without scrolling ({gap["x"] + gap["width"]:.0f} of {edge["x"] + edge["width"]:.0f})')
    name = pg.locator('#corners-table tbody th').first
    x0 = name.bounding_box()['x']
    wrap.evaluate('e => e.scrollLeft = 400')
    check(abs(name.bounding_box()['x'] - x0) < 1, 'lap name column is sticky')
    wrap.evaluate('e => e.scrollLeft = 0')
    pg.locator('#corners-card').screenshot(path=SHOTS / 'corners-390.png')
    check(pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0, 'no page overflow')
    ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    shutil.rmtree(work)
print('PASS screenshots in', SHOTS)

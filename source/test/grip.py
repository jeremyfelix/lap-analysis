#!/usr/bin/env python3
"""G-forces and grip use in dist/lap-analysis.html opened from file://.
usage: python3 test/grip.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, show_panels, lap_names

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# a session with accelerometer readings and, a day later, one without
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, o) => fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
put('g', { laps: 3, accel: true, pace: [1, .98, .96] }); put('plain', { laps: 2, startDate: 1780100000, pace: [.95, .94] });"""
UNSTAMP = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const t = r.result.transaction('sessions', 'readwrite'), st = t.objectStore('sessions');
  st.getAll().onsuccess = (e) => { for (const s of e.target.result) if (s.fileName === 'plain.ibt') { delete s.dataVersion; st.put(s); } }; t.oncomplete = () => { r.result.close(); ok(); }; }; })"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    opts = {}
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    browser = p.chromium.launch(**opts)
    errors = []
    for scheme, size, touch in (('light', (1200, 900), False), ('dark', (390, 844), True)):
        print(scheme, size)
        ctx = browser.new_context(viewport=dict(width=size[0], height=size[1]), color_scheme=scheme, timezone_id='UTC', has_touch=touch)
        pg = ctx.new_page()
        pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        def load():
            settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
        titles = lambda: pg.locator('.sf-plot .sf-ptitle').all_text_contents()
        overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        load()
        pg.set_input_files('#file', [str(work / 'plain.ibt'), str(work / 'g.ibt')])
        try: expect(pg.locator('.job.done')).to_have_count(2, timeout=8000)
        except AssertionError: print(pg.inner_text('#jobs'), errors); raise
        show_panels(pg, 'g', 'grip', 'steer', 'line')
        options = list(zip(pg.eval_on_selector_all('#lapA option', 'o => o.map(x => x.value)'), lap_names(pg, '#lapA')))
        of = lambda day: [v for v, t in options if t.startswith(day)]
        with_g, without = of('28 May'), of('30 May')
        pg.select_option('#lapA', with_g[0]); pg.select_option('#lapB', with_g[1])
        have = titles()
        check(all(any(t.startswith(k) for t in have) for k in ('Lateral G', 'Longitudinal G', 'Grip used')), f'three g panels {have}')
        check(pg.locator('#gg-wrap').is_visible() and pg.locator('.gg-dots').count() == 2 and pg.locator('.gg-limit').count() == 1, 'G-G with both laps and the limit')
        box = pg.locator('.sf-gg').bounding_box()
        check(abs(box['width'] - box['height']) < 1 and box['x'] >= 0 and box['x'] + box['width'] <= size[0], f'square and inside the page {box["width"]}')
        check('Lap A' in pg.locator('.sf-gg').get_attribute('aria-label') or 'lap' in pg.locator('.sf-gg').get_attribute('aria-label'), 'the diagram has a name')
        text = pg.inner_text('.gg-table')
        check(all(k in text for k in ('Peak lateral left', 'Peak lateral right', 'Peak braking', 'Braking and turning')), 'and a text summary')
        check('not the tyre' in pg.text_content('#how-g') and '0.15 s' in pg.text_content('#how-g'), 'the note says what the limit is')
        show(pg, 'corners')
        # a narrow screen leaves these columns out until asked
        if touch: pg.locator('#corner-tools .more-cols').click()
        head = pg.inner_text('#corners-table thead')
        check('Grip used (%)' in head and 'Peak lateral g' in head, 'corner table columns')
        check('Grip used (%)' in pg.inner_text('#pair-corners'), 'pair table too')
        # crosshair, tooltip and the marker on the diagram
        show(pg, 'traces')
        pg.mouse.move(0, 0)  # the pointer off the tab it pressed, which would otherwise come to lie on the traces and leave them on a scroll
        pg.locator('.sf-plot').focus(); pg.keyboard.press('ArrowRight')
        for _ in range(30): pg.keyboard.press('Shift+ArrowRight')
        tip = pg.inner_text('.sf-tip')
        # a narrow screen has a strip with a row per lap and short headings
        check(all(k in tip for k in (('Lat', 'Lon', 'Grip') if touch else ('Lat G', 'Long G', 'Grip used %'))), 'readout has g and grip')
        check(pg.locator('.sf-gg .marker:visible').count() == 2, 'marker on the diagram')
        pg.evaluate("() => { const s = document.querySelector('.sf-gg'); s.scrollIntoView({ block: 'center' }); }")
        a = pg.eval_on_selector('.sf-gg .gg-dots', "p => { const q = p.getPointAtLength(0).matrixTransform(p.getScreenCTM()); return [q.x, q.y]; }")
        before = pg.inner_text('.sf-tip')
        pg.touchscreen.tap(*a) if touch else pg.mouse.move(*a)
        pg.wait_for_timeout(100)
        check(pg.inner_text('.sf-tip') != before, 'pointing at the diagram moves the crosshair')
        check(overflow() <= 0, 'no horizontal overflow')
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True)
            pg.screenshot(path=f'{SHOTS}/gg-{scheme}.png')
        # panels can be hidden, and stay hidden
        for k in ('g', 'grip', 'gear', 'steer', 'line'): pg.uncheck(f'#show-{k}')
        check([t.split(' ')[0] for t in titles()] == ['Delta', 'Speed', 'Throttle', 'Brake'] and pg.locator('#gg-wrap').is_hidden(), f'all off {titles()}')
        pg.wait_for_timeout(300); load()
        check(not pg.is_checked('#show-g') and len(titles()) == 4, 'remembered')
        for k in ('g', 'grip', 'gear', 'steer', 'line'): pg.check(f'#show-{k}')
        # one lap without readings, from a file that never had them, then as an old import
        pg.select_option('#lapA', with_g[0]); pg.select_option('#lapB', without[0])
        check('Lap B: this recording has no G-force data.' in pg.inner_text('#g-note') and pg.locator('.gg-dots').count() == 1, pg.inner_text('#g-note')[:80])
        check(pg.inner_text('.gg-table tbody tr:first-child').split()[-1] == '—', 'no figures for it')
        pg.select_option('#lapA', without[1])
        check(pg.locator('#gg-wrap').is_hidden() and not any(t.startswith(('Lateral', 'Grip')) for t in titles()), 'neither lap: no g panels')
        pg.evaluate(UNSTAMP); load()
        pg.select_option('#lapA', with_g[0]); pg.select_option('#lapB', without[0])
        check('Lap B: import this session again to see G-forces.' in pg.inner_text('#g-note') and 'G-forces' in pg.inner_text('#stale'), 'stale: says to import again')
        check(any(t.startswith('Lateral G') for t in titles()) and pg.locator('.gg-limit').count() == 1, 'the current lap beside it still shows')
        check(overflow() <= 0, 'no horizontal overflow')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

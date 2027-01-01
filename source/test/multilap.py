#!/usr/bin/env python3
"""More than two laps on the traces, in dist/lap-analysis.html opened from file://.
usage: python3 test/multilap.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, pick_group, show_panels

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# six complete laps over two sessions, one recording with only incomplete laps, and another track with nothing but those
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, t, o, share) => { const m = makeIbt(t, o); fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, m.buffer.subarray(0, m.bufOff + m.bufLen * Math.floor(m.records * (share || 1)))); };
const own = (n) => ({ name: n, display: n, short: n });
put('a', TRACKS.chicane, { laps: 4, accel: true, surface: {}, pace: [1, .99, .98, .97] });
put('b', TRACKS.chicane, { laps: 2, accel: true, surface: {}, pace: [.985, .975], startDate: 1780100000, offset: 1 });
put('c', TRACKS.chicane, { laps: 2, accel: true, surface: {}, startDate: 1780200000 }, .3);
put('d', TRACKS.oval, { laps: 2, startDate: 1780300000, track: own('bare') }, .3);"""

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
        def add(*names):
            pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
            pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
            expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
        overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        chips = lambda: pg.locator('#lap-chips .chip').all_inner_texts()
        lines = lambda cls: pg.eval_on_selector_all(cls, 'e => [...new Set(e.map(x => x.dataset.lap))].sort().join("")')
        load(); add('d', 'b', 'c', 'a')
        # the newest recording of the batch, of another track, is the one shown: go to the one under test
        pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => !o.text.includes('bare')).value"))
        show_panels(pg, 'g', 'grip', 'line')
        titles = lambda: pg.locator('.sf-plot .sf-ptitle').all_text_contents()
        check(not chips() and 'Delta B − A (s), up = B losing' in titles()[0] and pg.locator('.series.extra').count() == 0, 'two laps as before')
        pg.locator('.sf-plot').focus(); pg.keyboard.press('ArrowRight'); pg.keyboard.press('Shift+ArrowRight')
        if not touch:
            check(pg.locator('.sf-strip').count() == 0 and pg.locator('.sf-tip tr').first.locator('th').count() == 3, 'wide, two laps: the box with a column per lap')
        pg.select_option('#add-lap', index=1)
        check(len(chips()) == 1 and chips()[0].startswith('C'), f'one added {chips()}')
        check(titles()[0].startswith('Delta to A'), 'each lap against A')
        pg.click('#quickest')
        check([c[0] for c in chips()] == ['C', 'D', 'E'] and pg.locator('#add-lap').is_disabled(), f'quickest 5 {chips()}')
        check(lines('.series.extra') == 'CDE' and lines('.series.main') == 'AB', 'all five on the traces')
        dashes = pg.eval_on_selector_all('.sf-plot .series', 'e => [...new Set(e.filter(x => x.dataset.lap).map(x => x.dataset.lap + ":" + x.style.strokeDasharray))].sort()')
        check(len(dashes) == 5 and len({d.split(':')[1] for d in dashes}) == 4, f'told apart by dashes too {dashes}')
        check(pg.locator('.gg-path').count() == 3 and pg.locator('.gg-dots').count() == 2 and 'Lap C' not in pg.inner_text('.gg-table'), 'G-G: five laps, figures for A and B')
        check('compares A and B only' in pg.text_content('#how-map'), 'the coloured map says what it compares')
        # remove one: the others keep their letters
        pg.locator('#lap-chips button[data-slot="1"]').click()
        check([c[0] for c in chips()] == ['C', 'E'] and lines('.series.extra') == 'CE', f'D removed {chips()}')
        pg.select_option('#add-lap', index=pg.locator('#add-lap option').count() - 1)
        check([c[0] for c in chips()] == ['C', 'D', 'E'] and 'incomplete' not in chips()[0] and 'lap' in chips()[1], 'an incomplete lap fills the gap')
        # zoomed: the line map
        pg.select_option('#zoom', index=1)
        check(pg.locator('.sf-line .lap-line').count() == 5, 'line map with five laps')
        pg.select_option('#zoom', 'all')
        # readout
        plot = pg.locator('.sf-plot')
        if touch:
            pg.evaluate("() => { const s = document.querySelector('.sf-plot'); window.scrollTo(0, s.getBoundingClientRect().top + scrollY + 150); }")
            pg.wait_for_timeout(150)
            strip = pg.locator('.sf-strip')
            h0 = strip.bounding_box()['height']
            # start again with nothing read yet
            pg.locator('.sf-plot').press('Escape')
            top = lambda sel: pg.evaluate('s => document.querySelector(s).getBoundingClientRect().top + scrollY', sel)
            check(strip.inner_text() == 'Touch a trace to read the laps' and strip.evaluate("e => getComputedStyle(e).position === 'static' && getComputedStyle(e).borderTopColor === 'rgba(0, 0, 0, 0)'"), 'before a reading: a hint, not an empty box')
            below = top('.sf-plot')
            pg.touchscreen.tap(200, 500); pg.wait_for_timeout(100)
            check(abs(top('.sf-plot') - below) < 1 and strip.locator('tr').count() == 6, 'a reading appears without moving the traces')
            read = strip.inner_text()
            # a tap elsewhere, a swipe that scrolls and the focus leaving all keep it
            cdp = ctx.new_cdp_session(pg)
            def swipe(x, y0, dy):
                touch = lambda kind, *at: cdp.send('Input.dispatchTouchEvent', dict(type=kind, touchPoints=[dict(x=x, y=v) for v in at]))
                touch('touchStart', y0)
                for i in range(1, 11): touch('touchMove', y0 + dy * i // 10); pg.wait_for_timeout(16)
                touch('touchEnd'); pg.wait_for_timeout(300)
            y = pg.evaluate('scrollY'); swipe(120, 600, -200)
            check(pg.evaluate('scrollY') > y + 100 and strip.inner_text() == read and pg.eval_on_selector('.sf-plot .cross', 'e => e.style.display') != 'none', 'a swipe over the traces scrolls and keeps the reading')
            pg.locator('#how summary').scroll_into_view_if_needed(); pg.tap('#how summary'); pg.tap('#how summary')
            check(strip.inner_text() == read, 'a tap elsewhere keeps it')
            pg.locator('.sf-gg').evaluate("e => e.scrollIntoView({ block: 'start' })"); pg.wait_for_timeout(100)
            check(strip.bounding_box()['y'] + strip.bounding_box()['height'] <= pg.locator('.sf-gg').bounding_box()['y'] + 1, 'past the traces, the strip covers neither the notes nor the G-G')
            pg.evaluate("() => { const s = document.querySelector('.sf-plot'); window.scrollTo(0, s.getBoundingClientRect().top + scrollY + 150); }"); pg.wait_for_timeout(150)
            pg.touchscreen.tap(200, 500); pg.wait_for_timeout(100)
            b = strip.bounding_box()
            bar = pg.locator('#bar').bounding_box()
            check(abs(bar['y']) < 1 and abs(b['y'] - bar['y'] - bar['height']) < 1 and abs(b['height'] - h0) < 1 and b['height'] < 150, f'the strip stays at the top, under the bar, at one height {b} {bar}')
            check(strip.locator('tr').count() == 6 and all(k in strip.inner_text() for k in ('A', 'B', 'C', 'D', 'E', 'Grip', 'Line', 'Δ s')), 'a row per lap')
            fits = strip.evaluate('e => [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight]')
            check(fits[0] <= 0 and fits[1] <= 0, f'everything fits in it {fits}')
            check(pg.evaluate("() => { const s = document.querySelector('.sf-strip').getBoundingClientRect(); return document.elementFromPoint(s.x + 20, s.bottom + 5).closest('.sf-strip') === null; }") and pg.evaluate("() => document.querySelector('.sf-strip').offsetTop + document.querySelector('.sf-strip').offsetHeight <= document.querySelector('.sf-plot').getBoundingClientRect().height"), 'and it is not a floating box')
        else:
            pg.evaluate("() => document.querySelector('.sf-plot').scrollIntoView({ block: 'start' })")
            bb = plot.bounding_box()
            for x, y in ((bb['x'] + bb['width'] - 10, 880), (bb['x'] + 50, bb['y'] + 5)):
                pg.mouse.move(x, y); pg.wait_for_timeout(80)
                t = pg.locator('.sf-tip').bounding_box()
                bar = pg.locator('#bar').bounding_box()
                check(t['x'] >= 0 and t['x'] + t['width'] <= 1200 and t['y'] >= bar['y'] + bar['height'] - 1 and t['y'] + t['height'] <= 901, f'the box stays in the window {t}')
        check(pg.evaluate("() => !document.getElementById('how').open") and pg.locator('#how-map').is_hidden(), 'explanations closed to start with')
        check(pg.evaluate("() => { const at = (s) => document.querySelector(s); return !!(at('#gg').compareDocumentPosition(at('#how')) & 4); }"), 'and after the G-G diagram and its table')
        check(all(pg.evaluate("s => { const e = document.querySelector(s); return e.textContent.trim() !== '' || e.getBoundingClientRect().height === 0; }", s) for s in ('#line-note', '#g-note')), 'no empty notes taking room')
        check(pg.evaluate("() => document.getElementById('gg-wrap').getBoundingClientRect().top - document.getElementById('traces').getBoundingClientRect().bottom") < 30 or pg.inner_text('#slip-why') + pg.inner_text('#line-note') + pg.inner_text('#g-note') != '', 'the G-G follows the traces')
        check(pg.locator('.gg-key').inner_text().count('. ') <= 1, 'the G-G note is at most two sentences')
        pg.click('#how summary'); check(pg.locator('#how-map').is_visible(), 'opened')
        pg.wait_for_timeout(300); load(); check(pg.evaluate("() => document.getElementById('how').open"), 'stays open after a reload')
        pg.click('#how summary'); pg.wait_for_timeout(300); load(); check(pg.evaluate("() => !document.getElementById('how').open"), 'and closed')
        check(overflow() <= 0, 'no horizontal overflow')
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/multi-{scheme}.png')
        # enlarged
        pg.locator('.map-enlarge').click(); pg.wait_for_timeout(200)
        pg.locator('#mv-at').evaluate("e => { e.value = 300; e.dispatchEvent(new Event('input')) }")
        check(pg.locator('.sf-big .lap-line').count() == 5 and pg.locator('.sf-big .mv-mark:visible').count() >= 4 and pg.locator('#mv-read tbody tr').count() == 5, 'enlarged: five laps')
        check(pg.eval_on_selector('#mv-read', 'e => e.scrollWidth - e.clientWidth') <= 0 and overflow() <= 0, 'its readout fits')
        m = pg.locator('#mv-map').bounding_box()
        check(m['height'] > size[1] * .35, f'and leaves the map room {m["height"]:.0f}')
        if SHOTS: pg.screenshot(path=f'{SHOTS}/multi-big-{scheme}.png')
        pg.click('#mv-close'); pg.wait_for_timeout(150)
        # kept, and lost laps dropped
        kept = chips()
        pg.wait_for_timeout(300); load()
        check(len(chips()) >= 2 and lines('.series.extra'), f'still there after a reload {chips()}')
        show(pg, 'sessions'); pg.locator('.session', has_text='c.ibt').locator('.remove').click(); pg.wait_for_timeout(200)
        show(pg, 'traces')
        check(len(chips()) == 2 and pg.locator('#add-lap').is_enabled(), f'the removed session’s lap is gone {chips()}')
        pg.click('#clear-laps')
        check(not chips() and titles()[0].startswith('Delta B − A'), 'clear')
        # only incomplete laps anywhere
        pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => o.text.includes('bare')).value"))
        check(pg.locator('#quickest').is_disabled() and pg.locator('#bare').is_visible(), 'no complete laps: no quickest')
        check(overflow() <= 0, 'no horizontal overflow')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

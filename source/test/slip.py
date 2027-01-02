#!/usr/bin/env python3
"""Locks, wheelspin, slides and understeer in dist/lap-analysis.html opened from file://.
usage: python3 test/slip.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, show_panels, lap_names, open_details, two_laps

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# three laps that each lock the left front (inside) into the long left-hander and then understeer in it, one with a rear lock,
# wheelspin and a slide too;
# a day later a file without the wheel speeds; and one with only an incomplete lap
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, o) => fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
const marks = (row, { lap, s, L }) => {
  const m = s - lap * L, on = (a, b) => m >= a && m < b;
  if (on(860, 892)) { row.Brake = .8; row.ThrottleRaw = 0; row.LFspeed *= .4; if (lap === 1) row.LRspeed *= .75; }
  if (lap === 1 && on(1200, 1230)) { row.Brake = 0; row.ThrottleRaw = 1; row.RRspeed *= 1.2; }
  if (on(1000, 1030)) { const sg = Math.sign(row.YawRate); row.SteeringWheelAngle = sg * 50 * Math.PI / 180; row.LatAccel = sg * 1.5 * 9.80665; }
  if (lap === 2 && on(1400, 1440)) row.VelocityY = row.VelocityX * Math.tan(12 * Math.PI / 180) + 1.2 * row.YawRate;
};
put('slip', { laps: 3, slip: true, accel: true, tyre: true, pace: [1, .995, .99], mutate: marks });
put('plain', { laps: 2, startDate: 1780100000, pace: [.95, .94], accel: true });
put('part', { laps: 1, from: 200, slip: true, accel: true, startDate: 1780200000, mutate: marks, car: 'Part Car', carPath: 'part' });"""
UNSTAMP = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const t = r.result.transaction('sessions', 'readwrite'), st = t.objectStore('sessions');
  st.getAll().onsuccess = (e) => { for (const s of e.target.result) if (s.fileName === 'plain.ibt') { s.dataVersion = 2; st.put(s); } }; t.oncomplete = () => { r.result.close(); ok(); }; }; })"""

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
        text = lambda sel: ' '.join(pg.inner_text(sel).split())
        titles = lambda: pg.locator('.sf-plot .sf-ptitle').all_text_contents()
        count = lambda sel: pg.locator(sel).count()
        def shot(name):
            if SHOTS:
                os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/slip-{name}-{scheme}.png')
        load()
        add('plain', 'slip')
        show(pg, 'traces')
        check(not pg.is_checked('#show-slip') and 'Locks and slides' not in titles(), 'off until asked for')
        show_panels(pg, 'slip')
        options = list(zip(pg.eval_on_selector_all('#lapA option', 'o => o.map(x => x.value)'), lap_names(pg, '#lapA')))
        of = lambda day: [v for v, t in options if t.startswith(day)]
        slip, plain = of('28 May'), of('30 May')
        pg.select_option('#lapA', slip[1]); pg.select_option('#lapB', slip[2])

        # the trace panel: a lane per lap, a row per kind
        check(pg.is_checked('#show-slip') and 'Locks and slides' in titles(), 'shown once ticked, where there is data')
        lane = lambda k: pg.eval_on_selector_all(f'.slip-lane[data-lap="{k}"] .slip-bar', 'e => e.map(b => [b.classList[1], +b.getAttribute("width"), +b.getAttribute("y")])')
        a, b = lane('A'), lane('B')
        check(sorted(x[0] for x in a) == ['front-lock', 'rear-lock', 'spin', 'understeer'] and sorted(x[0] for x in b) == ['front-lock', 'slide', 'understeer'], f'bars {a} {b}')
        check(all(x[1] >= 3 for x in a + b) and len({x[2] for x in a}) == 4, 'never too thin to see, and a row each')
        check(all(k in pg.text_content('.sf-plot') for k in ('F front lock', 'R rear lock', 'W wheelspin', 'S slide', 'U understeer')), 'the kinds have letters as well as colours')
        over = pg.text_content('#dd-grip-used')
        check('isn’t a slide by itself' in over and 'found separately' in over and text('#g-note') == '', 'what over 100% means, under Grip used')
        check('isn’t a slide by itself' in pg.text_content('#how-g') + pg.text_content('#definitions') and all(k in pg.text_content('#definitions') for k in ('Locking', 'Wheelspin', 'Understeer')), 'definitions')
        def point(locator):
            locator.evaluate("e => e.scrollIntoView({ block: 'center' })")
            q = locator.bounding_box(); x, y = q['x'] + q['width'] / 2, q['y'] + q['height'] / 2
            pg.touchscreen.tap(x, y) if touch else pg.mouse.move(x, y)
            pg.wait_for_timeout(100)
        point(pg.locator('.slip-lane[data-lap="A"] .slip-bar.front-lock'))
        check('A: LF locking, 60% slow, nearly stopped turning' in text('.sf-tip') and 'B: LF locking' in text('.sf-tip'), 'the readout names the event: ' + text('.sf-tip')[-120:])
        point(pg.locator('.slip-lane[data-lap="B"] .slip-bar.slide'))
        check('B: Slide 12°' in text('.sf-tip') and 'A:' not in text('.sf-tip').split(' m ', 1)[1].split('B: Slide')[1], 'a slide')
        point(pg.locator('.slip-lane[data-lap="A"] .slip-bar.spin'))
        check('A: Wheelspin RR 20%' in text('.sf-tip'), 'wheelspin')
        point(pg.locator('.slip-lane[data-lap="A"] .slip-bar.understeer'))
        check('A: Understeer, 79% more steering than usual for the grip' in text('.sf-tip'), 'understeer: ' + text('.sf-tip')[-120:])
        check(count('.slip-unsure') == 0 and 'unknown' not in text('#slip-why'), 'known for both')
        check(overflow() <= 0, 'no horizontal overflow')
        shot('traces')

        # zoomed: the bars stretch, and the line map has its marks
        before = lane('A')
        turns = pg.eval_on_selector_all('#zoom option', 'o => o.map(x => x.value).filter(v => v.startsWith("turn:"))')
        left = next(t for t in turns if pg.select_option('#zoom', t) and count('.sf-line .slip-run.front-lock') == 2)
        two_laps(pg)
        after = lane('A')
        check(max(x[1] for x in after) > 2 * max(x[1] for x in before), 'bars zoom with the traces')
        check(count('.sf-line .slip-letter') >= 3 and count('.sf-mapcol .slip-legend') == 1, 'marks and a legend on the line map')
        check(pg.eval_on_selector_all('.sf-line .lap-line', 'e => e.map(x => x.style.stroke)') == ['var(--s0)', 'var(--s1)'], 'the lines keep the lap colours')
        shot('linemap')
        pg.click('.map-enlarge')
        check(count('.sf-big .slip-run') == 7 and count('.sf-big .slip-letter') == 7 and pg.locator('#mv-slips').is_visible(), 'every mark on the enlarged map')
        size_of = lambda: pg.eval_on_selector('.sf-big .slip-letter', 'e => e.getBoundingClientRect().height')
        width_of = lambda: pg.eval_on_selector('.sf-big .slip-run', 'e => [getComputedStyle(e).vectorEffect, getComputedStyle(e).strokeWidth]')
        small = (size_of(), width_of())
        for _ in range(4): pg.click('#mv-in')
        check(abs(size_of() - small[0]) < 1 and width_of() == small[1] and small[1][0] == 'non-scaling-stroke', 'marks keep their size on screen')
        def slide_to(m):
            pg.eval_on_selector('#mv-at', '(e, v) => { e.value = v; e.dispatchEvent(new Event("input")); }', m)
        tall = pg.locator('#mv-map').bounding_box()['height']
        slide_to(875)
        check('A: LF locking, 60% slow' in text('#mv-read') and 'B: LF locking' in text('#mv-read'), 'and the readout names them')
        shot('big')
        slide_to(100)
        check('locking' not in text('#mv-read') and pg.locator('#mv-map').bounding_box()['height'] == tall, 'none there, and the map stays its size')
        check(overflow() <= 0, 'no horizontal overflow')
        pg.click('#mv-close'); pg.click('#reset-zoom')

        # corner by corner
        show(pg, 'corners')
        over = text('#slip-over')
        check('3 of 3 LF' in over and '1 of 3 LR' in over and '1 of 3 RR' in over, over)
        lead = text('#slip-lead')
        check(lead.startswith('The front wheels locked most at C') and 'on 3 of 3 laps, LF the most' in lead and 'inside front' in lead, lead)
        under = text('#under-lead')
        check(under.startswith('Understeer lasted longest at C') and 'on 3 of 3 laps' in under and 'usually from entering too fast or adding steering' in under, under)
        check(pg.locator('#slip-over thead th').all_inner_texts()[-1].strip().endswith('Understeer') and '3 of 3' in over, 'a column of its own')
        check(pg.eval_on_selector('#slip-over-scroll', 'e => e.scrollWidth <= e.clientWidth'), 'all five columns fit, on a phone too')
        rows = pg.locator('#slip-over tbody tr')
        check(rows.count() >= 2, 'a row per corner that had any')
        other = pg.locator('#slip-over button.slip-turn:not([aria-current])').first
        name = other.inner_text(); other.click()
        check(pg.eval_on_selector('#turn', 'e => e.options[e.selectedIndex].textContent') == name and text('#slip-title').startswith(name + ', lap by lap · '), 'a corner name selects it')
        open_details(pg)
        check(pg.evaluate('document.activeElement.textContent') == name, 'and keeps the focus')
        pg.locator('#slip-over button', has_text=lead.split(' at ')[1].split(':')[0]).click()
        each = pg.locator('#slip-laps tbody tr')
        check(each.count() == 5 and sum('s LF' in t for t in each.all_inner_texts()) == 3, f'a row per complete lap {each.all_inner_texts()}')
        pg.locator('#slip-over button', has_text=under.split(' at ')[1].split(':')[0]).click()
        check(sum('+79%' in t for t in each.all_inner_texts()) == 3, f'seconds and share on each lap {each.all_inner_texts()}')
        pg.locator('#slip-over button', has_text=lead.split(' at ')[1].split(':')[0]).click()
        check(sum('No wheel speed data' in t for t in each.all_inner_texts()) == 2 and '2 laps without wheel speed data are left out.' in text('#slip-summary'), 'laps without data say so')
        check(overflow() <= 0, 'no horizontal overflow')
        pg.locator('#slips').scroll_into_view_if_needed(); shot('corners')

        # the box hides the panel and the marks, and is remembered
        show(pg, 'traces'); pg.uncheck('#show-slip')
        check('Locks and slides' not in titles() and count('.slip-lane') == 0, 'panel hidden')
        pg.select_option('#zoom', left); two_laps(pg)
        check(count('.sf-line .slip-run') == 0 and count('.sf-line .slip-letter') == 0 and count('.sf-mapcol .slip-legend') == 0, 'no marks on the line map')
        pg.click('.map-enlarge')
        check(count('.sf-big .slip-run') == 0 and pg.locator('#mv-slips').is_hidden(), 'nor on the enlarged one')
        pg.click('#mv-close')
        pg.wait_for_timeout(300); load()
        check(not pg.is_checked('#show-slip') and count('.slip-lane') == 0, 'remembered')
        pg.check('#show-slip')
        check(count('.slip-lane') == 2 and count('.slip-bar') > 0, 'and back, from what was stored')

        # without the data: a file that never had it, then as an old import
        pg.select_option('#lapA', slip[1]); pg.select_option('#lapB', plain[0])
        check('Lap B: this recording has no wheel speed data' in text('#slip-why') and 'no data' in pg.text_content('.slip-lane[data-lap="B"]'), text('#slip-why'))
        pg.select_option('#lapA', plain[1])
        check('Locks and slides' not in titles() and 'no wheel speed data' in text('#slip-why'), 'neither lap: no panel')
        # the tables count every complete lap, ticked or not
        show(pg, 'sessions')
        boxes = pg.locator('#sessions input[data-lap]')
        for i in range(boxes.count()):
            if 'slip.ibt' in boxes.nth(i).evaluate("e => e.closest('.session').textContent"): boxes.nth(i).uncheck()
        show(pg, 'corners')
        check('3 of 3 LF' in text('#slip-over'), 'laps that are not ticked still count')
        show(pg, 'sessions')
        pg.locator('#sessions button.remove[aria-label$="slip.ibt"]').click()
        show(pg, 'corners')
        expect(pg.locator('#slip-over-scroll')).to_be_hidden()
        check('don’t hold the wheel speeds' in text('#slip-summary') and pg.locator('#slip-over-scroll').is_hidden() and pg.locator('#slip-laps-scroll').is_hidden() and text('#slip-lead') == '', text('#slip-summary'))
        check(pg.locator('#stale').is_hidden(), 'a current file without the channels is not marked')
        pg.evaluate(UNSTAMP); load(); show(pg, 'corners')
        check('locks and slides' in text('#stale-text') and 'Import these sessions again to see locks and slides' in text('#slip-summary') and pg.locator('#slip-over-scroll').is_hidden(), 'stale: says to import again')
        check(overflow() <= 0, 'no horizontal overflow')

        # only an incomplete lap: marks on the traces and the map all the same
        add('part')
        show(pg, 'traces')
        check(count('.slip-lane') == 2 and count('.slip-bar') > 0, 'incomplete laps have them')
        pg.click('.map-enlarge')
        check(count('.sf-big .slip-run') > 0, 'on the map too')
        pg.click('#mv-close')
        # one incomplete lap teaches nothing: understeer is unknown, not none
        check(count('.slip-unsure') > 0 and 'is unknown: it needs more laps of this car here' in text('#slip-why'), text('#slip-why'))
        check('Understeer is unknown: it needs more laps' in text('#slip-summary') or pg.locator('#slips').is_hidden(), 'and the tables say so: ' + text('#slip-summary'))
        check(overflow() <= 0, 'no horizontal overflow')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

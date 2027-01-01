#!/usr/bin/env python3
"""Definitions as tooltips, and the lock on the trace readout, in dist/lap-analysis.html opened from file://.
usage: python3 test/tips.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, pick_group, show_panels

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, o) => fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
put('a', { laps: 5, slip: true, accel: true, tyre: true, pace: [1, .995, .99, .985, .98], mutate: (row, { lap, s, L }) => {
  const m = s - lap * L; if (m >= 860 && m < 892) { row.Brake = .8; row.ThrottleRaw = 0; row.LFspeed *= .4; } } });
put('other', { laps: 2, startDate: 1780100000, car: 'Other Car', carPath: 'other' });"""
# entries with no label on screen to hang them from: read in the Definitions card
NOWHERE = {'edges', 'compressed', 'import', 'slide-detect'}
# only there while there are such laps, such a stretch or a wet session
RARE = {'incomplete', 'wet'}

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    opts = {}
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    browser = p.chromium.launch(**opts)
    errors = []
    for scheme, size, touch in (('light', (1200, 900), False), ('dark', (390, 844), True), ('light', (320, 640), True)):
        print(scheme, size)
        ctx = browser.new_context(viewport=dict(width=size[0], height=size[1]), color_scheme=scheme, timezone_id='UTC', has_touch=touch)
        pg = ctx.new_page()
        pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
        pg.set_input_files('#file', [str(work / 'other.ibt'), str(work / 'a.ibt')])
        expect(pg.locator('.job.done')).to_have_count(2, timeout=30000)
        pg.evaluate("() => document.getElementById('jobs-card').hidden = true")
        group = pg.eval_on_selector_all('#group option', 'o => o.map(x => [x.value, x.textContent])')
        pick_group(pg, next(v for v, t in group if 'Test Car' in t))
        show_panels(pg, 'steer', 'g', 'grip', 'line', 'slip')
        pg.wait_for_timeout(300)
        text = lambda sel: ' '.join(pg.inner_text(sel).split())
        count = lambda sel: pg.locator(sel).count()
        pop = pg.locator('#pop')
        press = lambda loc: loc.tap() if touch else loc.click()
        wait = lambda ms=80: pg.wait_for_timeout(ms)
        away = lambda: (press(pg.locator('#title')), wait())
        def shot(name):
            if SHOTS:
                os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/tips-{name}-{size[0]}.png')
        def inside():
            b = pop.bounding_box()
            return b['x'] >= 0 and b['y'] >= 0 and b['x'] + b['width'] <= size[0] and b['y'] + b['height'] <= size[1] and b['width'] <= 320
        def centred(loc):
            loc.evaluate("e => e.scrollIntoView({ block: 'center', inline: 'center' })"); wait()

        # every term names an entry, and every entry that has a label somewhere is reached, once its tab has drawn its charts
        for card in ('traces', 'fuel', 'segments'): show(pg, card)
        defs = set(pg.eval_on_selector_all('#definitions dt', 'e => e.map(d => d.id.slice(2))'))
        check(all(pg.eval_on_selector(f'#dd-{d}', 'e => e.textContent.trim().length > 0') for d in defs), 'every entry has a text')
        used = set(pg.eval_on_selector_all('[data-def]', 'e => e.map(x => x.getAttribute("data-def"))'))
        check(used <= defs, f'every term resolves {used - defs}')
        check(defs - used - NOWHERE - RARE == set(), f'entries with no term: {sorted(defs - used)}')
        check(pg.eval_on_selector_all('#definitions dd .short', 'e => e.every(s => s.parentNode.textContent.startsWith(s.textContent))'), 'a short part starts its entry')
        check(pg.eval_on_selector_all('[data-def]', 'e => e.every(x => x.getAttribute("aria-expanded") === "false" && (x.tagName === "BUTTON" || (x.getAttribute("role") === "button" && x.getAttribute("tabindex") === "0")))'), 'every term is a button')
        check(pg.locator('#corners-table thead th', has_text='Brake board').evaluate('e => e.textContent') == 'Brake board (m)', 'a heading is still just its words')
        check(pg.eval_on_selector_all('table', 'e => e.every(t => { const n = [...t.querySelectorAll("thead tr:last-child [data-def]")].map(x => x.textContent); return t.id === "consist-segments" || t.id === "consist-corners" || new Set(n).size === n.length; })'), 'once per table')

        # no layout change: the same heights with the cue styling off
        heights = lambda: pg.eval_on_selector_all('.card', 'e => e.map(c => c.getBoundingClientRect().height)')
        widths = lambda: pg.eval_on_selector_all('table', 'e => e.map(c => c.getBoundingClientRect().width)')
        def sizes():
            out = ([], [])
            for card in ('segments', 'traces', 'corners', 'consistency', 'fuel'):
                show(pg, card); wait(200); out[0].extend(heights()); out[1].extend(widths())
            return out
        before = sizes()
        pg.evaluate("() => document.querySelectorAll('button.term').forEach(b => { const s = document.createElement('span'); s.className = b.className.replace('term', ''); s.append(...b.childNodes); b.replaceWith(s); })")
        after = sizes()
        check(all(abs(a - b) <= 2 for x, y in zip(before, after) for a, b in zip(x, y)), f'terms take no room {[round(a - b) for x, y in zip(before, after) for a, b in zip(x, y) if a != b]}')
        settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]'); wait(400)
        check(pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= (0 if size[0] > 320 else 31), 'no new horizontal overflow')

        # open, read, More, close
        show(pg, 'corners')
        # a narrow screen leaves the columns used here out until asked
        if size[0] <= 700: pg.locator('#corner-tools .more-cols').click()
        board = pg.locator('#corners-table thead [data-def=board]')
        centred(board)
        press(board); wait()
        check(pop.is_visible() and board.get_attribute('aria-expanded') == 'true' and board.get_attribute('aria-controls') == 'pop', 'a tap or click opens it')
        check(text('#pop-title') == 'Brake board' and 'smaller number means later braking' in text('#pop') and 'real boards' not in text('#pop'), text('#pop'))
        check(inside(), f'inside the window {pop.bounding_box()}')
        press(pg.locator('.pop-more')); wait()
        check('real boards' in text('#pop') and count('.pop-more') == 0 and inside() and pop.evaluate('e => e.scrollHeight <= e.clientHeight || getComputedStyle(e).overflowY === "auto"'), 'More shows the rest, in the window')
        shot('more')
        away()
        check(pop.is_hidden() and board.get_attribute('aria-expanded') == 'false', 'a tap elsewhere closes it')
        press(board); wait(); press(board); wait()
        check(pop.is_hidden(), 'and the term again')
        press(board); wait(); pg.keyboard.press('Escape')
        check(pop.is_hidden(), 'and Escape')
        # keyboard
        board.focus(); pg.keyboard.press('Enter'); wait()
        check(pop.is_visible(), 'Enter opens it')
        pg.keyboard.press('Tab')
        check(pg.evaluate('document.activeElement.className') == 'pop-more', 'Tab goes into it')
        pg.keyboard.press('Escape')
        check(pop.is_hidden() and pg.evaluate("document.activeElement.getAttribute('data-def')") == 'board', 'and the focus returns to the term')
        pg.keyboard.press(' '); wait(); check(pop.is_visible(), 'Space too'); pg.keyboard.press(' '); wait(); check(pop.is_hidden(), 'and toggles')
        # gone with its term
        press(board); wait(); pg.evaluate("() => document.getElementById('unit-mph').click()"); wait(200)
        check(pop.is_hidden(), 'closes when a redraw takes the term away'); pg.evaluate("() => document.getElementById('unit-kmh').click()"); wait(200)

        # over the edges of a narrow window, from a heading far along a scrolling table
        for sel in ('#corners-table thead [data-def=peak]', '#slip-over thead [data-def=under]', '#stint-table thead [data-def=trend]'):
            show(pg, 'fuel' if 'stint' in sel else 'corners')
            term = pg.locator(sel); centred(term); press(term); wait()
            check(pop.is_visible() and inside(), f'{sel}: {pop.bounding_box()}')
            away()
        show(pg, 'traces')
        # in a chart: a title opens it and doesn't move the crosshair or zoom
        title = pg.locator('.sf-plot [data-def=grip-used]'); centred(title)
        zoom = pg.input_value('#zoom')
        press(title); wait()
        check(pop.is_visible() and text('#pop-title') == 'Grip used' and 'isn’t a slide by itself' in text('#pop') and pg.eval_on_selector('.sf-plot .cross', 'e => e.style.display') == 'none', 'a trace title: ' + text('#pop')[:60])
        press(pg.locator('.pop-more')); wait()
        check('found separately' in text('#pop') and inside(), 'what over 100% means, in full')
        shot('trace'); away()
        title.focus(); pg.keyboard.press('Enter'); wait(); check(pop.is_visible(), 'a chart title from the keyboard'); pg.keyboard.press('Escape')
        check(pg.eval_on_selector('.sf-plot', 'e => !e.querySelector(".cross.locked")') and pg.input_value('#zoom') == zoom, 'and nothing else happened')
        key = pg.locator('.sf-plot [data-def=under]'); centred(key); press(key); wait()
        check(text('#pop-title') == 'Understeer', 'the legend keys too'); away()

        if not touch:
            show(pg, 'corners'); centred(board)
            b = board.bounding_box()
            pg.mouse.move(b['x'] + 5, b['y'] + 5); wait(150); check(pop.is_hidden(), 'not at once on hover')
            wait(450); check(pop.is_visible(), 'after a moment')
            q = pg.locator('.pop-more').bounding_box()
            pg.mouse.move(q['x'] + 5, q['y'] + 5, steps=6); wait(400); check(pop.is_visible(), 'the pointer can go into it')
            pg.mouse.move(5, 5, steps=3); wait(450); check(pop.is_hidden(), 'and leaving closes it')
            pg.mouse.move(b['x'] + 5, b['y'] + 5); wait(550); pg.mouse.down(); pg.mouse.up(); pg.mouse.move(5, 5, steps=3); wait(450)
            check(pop.is_visible(), 'a click keeps it open'); away()
        else:
            check(pg.evaluate("() => parseFloat(getComputedStyle(document.querySelector('#corners-table thead button.term'), '::after').height)") >= 32, 'a tall enough thing to tap')
            show(pg, 'corners'); centred(board); b = board.bounding_box()
            pg.touchscreen.tap(b['x'] + b['width'] / 2, b['y'] - 3); wait()
            check(pop.is_visible(), 'just above the word counts'); away()

        # on the enlarged map, which is above everything outside it
        show(pg, 'traces')
        pg.select_option('#zoom', 'all'); enlarge = pg.locator('.map-enlarge'); centred(enlarge); press(enlarge); wait(200)
        key = pg.locator('#mv-slips [data-def=locking]').first
        press(key); wait()
        check(pop.is_visible() and pop.evaluate('e => !!e.closest("dialog")') and inside() and key.bounding_box()['height'] < 30, 'a legend key on the enlarged map')
        pg.keyboard.press('Escape'); wait()
        check(pop.is_hidden() and pg.locator('#mapview').is_visible(), 'Escape closes the definition, not the map')
        pg.click('#mv-close'); wait(200)

        # ---------- the lock ----------
        def top(sel, off=0):
            pg.evaluate('([s, o]) => window.scrollTo(0, document.querySelector(s).getBoundingClientRect().top + scrollY + o)', [sel, off]); wait(150)
        tip = pg.locator('.sf-tip')
        button = pg.locator('.lock-button')
        first = lambda: text('.sf-first') if count('.sf-first') else text('.sf-tip').split(' · ')[0]
        where = lambda: pg.eval_on_selector('.sf-plot .cross', 'e => +e.getAttribute("x1")')
        locked = lambda: count('.sf-plot .cross.locked') == 1
        in_window = lambda: (lambda b: b['y'] >= -1 and b['y'] + b['height'] <= size[1] + 1 and b['x'] >= -1 and b['x'] + b['width'] <= size[0] + 1)(tip.bounding_box())
        idle_tall = pg.eval_on_selector('#traces-card', 'e => e.getBoundingClientRect().height')
        top('.sf-plot', -4)
        bb = pg.locator('.sf-plot').bounding_box()
        x, y = bb['x'] + bb['width'] * .4, min(size[1] - 80, bb['y'] + 330)
        if touch:
            pg.touchscreen.tap(x, y); wait()
            check(button.inner_text() == 'Lock' and button.get_attribute('aria-pressed') == 'false' and not locked(), 'a tap reads, and offers a lock')
            fit = tip.evaluate('e => { const f = e.querySelector(".sf-first"), r = document.createRange(); r.selectNodeContents(f); return [e.scrollHeight - e.clientHeight, f.scrollWidth - f.clientWidth, r.getBoundingClientRect().right - e.querySelector(".lock-button").getBoundingClientRect().left]; }')
            check(fit[0] <= 0 and fit[1] <= 0 and fit[2] <= 0, f'the button covers no value and adds no height {fit}')
            b = button.bounding_box(); check(b['width'] >= 44 and pg.evaluate('([x, y]) => !!document.elementFromPoint(x, y).closest(".lock-button")', [b['x'] + b['width'] / 2, b['y'] + 28]), 'a good area to tap')
            tall = tip.bounding_box()['height']; card = pg.eval_on_selector('#traces-card', 'e => e.getBoundingClientRect().height')
            button.tap(); wait()
            check(locked() and button.inner_text() == 'Unlock' and button.get_attribute('aria-pressed') == 'true' and count('.cross-pin') == 1, 'locked, and looks it')
            check(tip.bounding_box()['height'] == tall and pg.eval_on_selector('#traces-card', 'e => e.getBoundingClientRect().height') == card, 'nothing jumps')
        else:
            pg.mouse.click(x, y); wait()
            check(locked() and button.inner_text() == 'Unlock' and button.get_attribute('aria-pressed') == 'true', 'a click locks')
            check(pg.eval_on_selector('#traces-card', 'e => e.getBoundingClientRect().height') == idle_tall, 'nothing jumps')
        read, at = first(), where()
        shot('locked')
        # nothing moves it
        if touch:
            pg.touchscreen.tap(x + 60, y); wait()
            cdp = ctx.new_cdp_session(pg)
            def swipe(x, y0, dy):
                send = lambda kind, *v: cdp.send('Input.dispatchTouchEvent', dict(type=kind, touchPoints=[dict(x=x, y=q) for q in v]))
                send('touchStart', y0)
                for i in range(1, 11): send('touchMove', y0 + dy * i // 10); wait(16)
                send('touchEnd'); wait(300)
            s0 = pg.evaluate('scrollY'); swipe(size[0] / 3, size[1] * .8, -250)
            check(pg.evaluate('scrollY') > s0 + 100, 'a swipe over the traces scrolls')
        else:
            pg.mouse.move(x + 150, y + 40, steps=4); pg.mouse.move(5, 5); pg.locator('.sf-plot').evaluate('e => e.blur()'); wait()
        check(first() == read and where() == at and locked(), f'taps, swipes, the pointer and blur leave it: {read}')
        # in the window all the way down the card and at the G-G
        card = pg.eval_on_selector('#traces-card', 'e => e.offsetHeight')
        traces = pg.eval_on_selector('.sf-plot', 'e => e.getBoundingClientRect().height')
        for off in [0, int(traces * .3), int(traces * .6), int(traces) - 100]:
            top('.sf-plot', off)
            check(tip.is_visible() and in_window() and first() == read, f'in the window {off} down: {tip.bounding_box()}')
        top('.sf-gg', -100)
        check(tip.is_visible() and in_window() and count('.sf-gg .marker:visible') == 2, 'and at the G-G, with its markers'); shot('gg')
        if not touch:
            t, g = tip.bounding_box(), pg.locator('.sf-gg').bounding_box()
            check(t['x'] >= g['x'] + g['width'], 'beside the diagram, not on it')
        q = pg.eval_on_selector('.sf-gg .gg-dots', "p => { const q = p.getPointAtLength(p.getTotalLength() / 2).matrixTransform(p.getScreenCTM()); return [q.x, q.y]; }")
        pg.touchscreen.tap(*q) if touch else pg.mouse.click(*q); wait()
        check(first() == read and locked(), 'touching the diagram leaves it')
        pg.evaluate("document.getElementById('definitions').open = true"); top('#definitions', 0); pg.evaluate('window.scrollBy(0, 40)'); wait(150)
        check(tip.is_hidden() or tip.bounding_box()['y'] + tip.bounding_box()['height'] <= 0, f'not over other cards {tip.bounding_box()}')
        pg.evaluate("document.getElementById('definitions').open = false"); top('.sf-plot', -4)
        check(tip.is_visible() and in_window(), 'back again')
        # redraws
        pg.uncheck('#show-gear'); wait(150); check(locked() and first() == read, 'a panel hidden'); pg.check('#show-gear'); wait(150)
        pg.select_option('#lapB', index=2); wait(150); check(locked() and first().split(' ')[0] == read.split(' ')[0], 'another lap B, the same place')
        pg.set_viewport_size(dict(width=size[0] + 60, height=size[1])); wait(300); check(locked() and first().split(' ')[0] == read.split(' ')[0], 'a new width')
        pg.set_viewport_size(dict(width=size[0], height=size[1])); wait(300)
        # redrawn over and over, a scroll still places it once
        pg.evaluate("() => { window.__n = 0; const e = document.getElementById('traces-card'), was = e.getBoundingClientRect.bind(e); e.getBoundingClientRect = () => (window.__n++, was()); }")
        def placed():
            pg.evaluate('window.__n = 0'); pg.evaluate('window.scrollBy(0, 30)'); wait(200); n = pg.evaluate('window.__n'); pg.evaluate('window.scrollBy(0, -30)'); wait(200); return n
        once = placed()
        for _ in range(6): pg.uncheck('#show-gear'); pg.check('#show-gear')
        wait(200)
        check(once >= 1 and placed() == once, f'no listeners pile up ({once})')
        check(locked(), 'still locked after all that')
        # keyboard
        plot = pg.locator('.sf-plot'); plot.focus()
        at = where(); pg.keyboard.press('Shift+ArrowRight'); wait()
        check(where() > at and locked(), 'the arrows still move a locked point')
        pg.keyboard.press('l'); check(not locked(), 'L lets go'); pg.keyboard.press('l'); check(locked(), 'and locks')
        pg.keyboard.press('Enter'); check(not locked(), 'Enter too'); pg.keyboard.press('Enter'); check(locked(), 'both ways')
        pg.keyboard.press('Escape'); wait()
        cls = tip.get_attribute('class')
        check(not locked() and (tip.is_hidden() or 'idle' in cls) and 'held' not in cls and 'pinned' not in cls and count('.sf-spacer:visible') == 0, f'Escape lets go and hides: {cls}')
        if touch:
            # and from far down the card, where the box was pinned: it goes back to its place, not over what is on screen
            top('.sf-plot', -4); pg.touchscreen.tap(x, min(size[1] - 80, pg.locator('.sf-plot').bounding_box()['y'] + 330)); wait(); button.tap(); wait()
            top('.sf-plot', 600); check('pinned' in tip.get_attribute('class'), 'pinned further down')
            plot.focus(); pg.keyboard.press('Escape'); top('.sf-plot', 600)
            check('pinned' not in tip.get_attribute('class') and tip.bounding_box()['y'] < 0, f'and back to its place {tip.bounding_box()}')
        if not touch:
            top('.sf-plot', -4); bb = plot.bounding_box(); x, y = bb['x'] + bb['width'] * .4, bb['y'] + 420  # clear of the held box, which the bar keeps lower
            pg.mouse.click(x, y); wait(); pg.mouse.click(x + 100, y); wait()
            check(not locked(), 'a second click lets go')
            wait(600); pg.mouse.dblclick(x, y); wait()
            check(not locked(), 'a double click from unlocked ends unlocked')
            wait(600); pg.mouse.click(x, y); wait(600); at = where()
            pg.mouse.dblclick(x + 100, y); wait()
            check(locked() and abs(where() - at) < 1, 'and from locked ends locked, where it was')
            wait(600)
            pg.mouse.move(x - 100, y); pg.mouse.down(); pg.mouse.move(x + 100, y, steps=8); pg.mouse.up(); wait(200)
            check(pg.input_value('#zoom') == 'range' and locked(), 'a drag zooms and keeps a lock inside it')
            plot.dblclick(position=dict(x=200, y=300)); wait(200)
            check(pg.input_value('#zoom') == 'all' and locked(), 'a double click resets, still locked')
            button.click(); wait()
            check(not locked(), 'the button in the box lets go')
            pg.mouse.click(x, y); wait()
        else:
            top('.sf-plot', -4); pg.touchscreen.tap(x, min(size[1] - 80, pg.locator('.sf-plot').bounding_box()['y'] + 330)); wait(); button.tap(); wait()
            button.tap(); wait(); check(not locked() and tip.is_visible(), 'Unlock lets go and keeps the reading'); button.tap(); wait()
        check(locked(), 'locked again')
        # a zoom that leaves the point out, and another car
        turns = pg.eval_on_selector_all('#zoom option', 'o => o.map(x => x.value).filter(v => v.startsWith("turn:"))')
        metres = int(first().split(' ')[0])
        pg.keyboard.press('Escape'); plot.focus()
        for _ in range(3): pg.keyboard.press('Shift+ArrowRight')
        pg.keyboard.press('l'); check(locked(), 'near the start')
        pg.select_option('#zoom', turns[-1]); wait(200)
        check(not locked(), 'a zoom that leaves it out unlocks')
        pg.select_option('#zoom', 'all'); wait(150); plot.focus(); pg.keyboard.press('ArrowRight'); pg.keyboard.press('l'); here = first().split(' ')[0]
        pg.select_option('#zoom', turns[0]); wait(150)
        if not locked(): pg.select_option('#zoom', 'all'); wait(150)
        else: check(first().split(' ')[0] == here, 'a zoom that keeps it stays locked')
        pg.select_option('#zoom', 'all'); wait(150); plot.focus(); pg.keyboard.press('ArrowRight'); pg.keyboard.press('l'); check(locked(), 'locked')
        pick_group(pg, next(v for v, t in group if 'Other Car' in t)); wait(200)
        check(not locked(), 'another car unlocks')
        settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]'); wait(300)
        check(not locked(), 'not kept over a reload')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

#!/usr/bin/env python3
"""The imported session navigator in dist/lap-analysis.html opened from file://, using synthetic files only.
usage: python3 test/navigator.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, datetime, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, settings, in_settings, pick_group, remove_all

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-nav-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

A = dict(name='alpha', display='Alpha Ring', short='Alpha', config='GP')
B = dict(name='beta', display='Beta Park', short='Beta', config='Full')
C = dict(name='gamma', display='Gamma Loop', short='Gamma', config='Full')
EVIL = dict(name='evil', display='<img src=x onerror=window.pwned=1>', short='<b>s</b>', config='<i>c</i>' + 'Unbroken' * 12)
# startDate makes the files distinct recordings: the session id is made from it, the track and the car path
OLD, NEW = 1766761200, 1772359200  # 26 Dec 2025 15:00 and 1 Mar 2026 10:00 UTC
FILES = {
    'a1-old': dict(track=A, car='Car 2', carPath='car2', startDate=OLD),
    'a1-new': dict(track=A, car='Car 2', carPath='car2', startDate=NEW),
    'a10': dict(track=A, car='Car 10', carPath='car10', startDate=NEW + 3600),
    'b1': dict(track=B, car='Car 2', carPath='car2', startDate=NEW + 7200),
    'b10': dict(track=B, car='Car 10', carPath='car10', startDate=NEW + 10800),
    'late': dict(track=A, car='Car 10', carPath='car10', startDate=NEW + 14400),
    'evil': dict(track=EVIL, car='<script>window.pwned=2</script>', carPath='<u>p</u>', startDate=NEW + 18000),
    # the fastest lap, the second, has an incident
    'inc': dict(track=C, car='Car 2', carPath='car2', startDate=NEW + 21600, pace=[0.99, 1, 0.985], incident=1),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  /* the incident count is cumulative: it stays raised on later laps */
  const mutate = o.incident === undefined ? undefined : (row, { lap, s, L }) => { if (lap > o.incident || (lap === o.incident && s - lap * L > 100)) row.PlayerCarMyIncidentCount = 1; };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.oval, Object.assign({ laps: 3, pace: [1, 0.99, 0.985], mutate }, o)).buffer);
}"""
PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; })"""

def when(stamp):
    d = datetime.datetime.fromtimestamp(stamp, datetime.timezone.utc)
    year = '' if d.year == datetime.datetime.now(datetime.timezone.utc).year else f' {d.year}'
    return f'{d.day} {d:%b}{year} {d:%H:%M}'

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    path = lambda *n: [str(work / f'{x}.ibt') for x in n]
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
        pg.set_input_files('#file', path(*names))
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
    def text(loc): return ' '.join(loc.inner_text().split())
    outers = lambda: [text(e) for e in pg.locator('.nav-outer > summary').all()]
    # an entry with one group inside is not a <details>: its name is on the button that shows the group
    outer = lambda name: pg.locator('.nav-outer').filter(has=pg.locator('summary span:first-child, .nav-head .nav-group span:first-child', has_text=name))
    group = lambda o, name: outer(o).locator('.nav-inner').filter(has=pg.get_by_role('button', name=name, exact=True))
    is_open = lambda name: outer(name).evaluate("e => e.open === true || e.classList.contains('open')")
    def current():
        check(pg.locator('.nav-group[aria-current=true]').count() == 1, 'exactly one current group')
        return pg.locator('.nav-group[aria-current=true]').inner_text()
    chosen = lambda: pg.eval_on_selector('#group', 'e => e.options[e.selectedIndex].text')
    def choose(start, end):
        pick_group(pg, pg.eval_on_selector('#group', '(e, a) => [...e.options].find(o => o.text.startsWith(a[0]) && o.text.endsWith(a[1])).value', [start, end]))
    focused = lambda: pg.evaluate("document.activeElement.getAttribute('data-nav')")
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    in_view = "e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }"

    load()
    check(pg.locator('#empty').is_visible() and pg.locator('#nav').is_hidden(), 'no navigator before an import')
    add('a1-old', 'a1-new', 'a10', 'b1', 'b10')
    check(pg.locator('#nav').is_visible() and pg.locator('#loaded > :first-child').get_attribute('id') == 'nav', 'navigator comes first')

    # the tree, both ways round
    check(pg.locator('#nav-by-track').is_checked(), 'grouped by track by default')
    check(outers() == ['Alpha Ring, GP 3 sessions', 'Beta Park, Full 2 sessions'], f'tracks: {outers()}')
    check(is_open('Beta Park') and not is_open('Alpha Ring'), 'only the entry of the track and car on show is open')
    outer('Alpha Ring').locator('summary').click()
    check(outer('Alpha Ring').locator('.nav-group').all_inner_texts() == ['Car 2', 'Car 10'], 'cars in numeric order')
    two = group('Alpha Ring', 'Car 2').locator('.nav-session')
    rows = [text(b) for b in two.all()]
    check(len(rows) == 2 and rows[0].startswith(f'Practice · {when(NEW)} 3 laps · best ') and rows[1].startswith(f'Practice · {when(OLD)} 3 laps'), f'sessions newest first: {rows}')
    check(two.first.get_attribute('title') == 'a1-new.ibt', 'file name as title')
    check(pg.locator('.nav-session').count() == 5, 'every session listed')
    check(current() == 'Car 10' and chosen() == 'Beta Park, Full · Car 10' and pg.locator('.session').count() == 1, 'the last import is current, the card shows only its sessions')
    in_settings(pg, 'check', '#nav-by-car')
    check(outers() == ['Car 2 3 sessions', 'Car 10 2 sessions'], f'cars: {outers()}')
    outer('Car 2').locator('summary').click()
    check(outer('Car 2').locator('.nav-group').all_inner_texts() == ['Alpha Ring, GP', 'Beta Park, Full'], 'then tracks')
    check(current() == 'Beta Park, Full', 'current marker follows the mode')
    load()
    check(pg.locator('#nav-by-car').is_checked() and outers()[0].startswith('Car 2'), 'grouping persists')
    in_settings(pg, 'check', '#nav-by-track')

    # switching from the navigator, by keyboard, keeping focus
    button = group('Alpha Ring', 'Car 2').locator('.nav-group')
    button.focus(); key = focused(); pg.keyboard.press('Enter')
    check(current() == 'Car 2' and chosen() == 'Alpha Ring, GP · Car 2', 'nav switches track and car')
    check(pg.locator('.session').count() == 2 and pg.locator('#title').inner_text() == 'Alpha Car 2 lap analysis', 'card and title follow')
    check(focused() == key, 'keyboard focus kept on the group button')
    check(pg.locator('#sessions h3').count() == 0 and pg.get_by_text('Show this track and car').count() == 0, 'no other groups in the card')

    # a session button reveals its entry
    pg.click('#sessions-card > summary')
    outer('Beta Park').locator('summary').click()
    other = group('Beta Park', 'Car 2').locator('.nav-session')
    sid = other.get_attribute('data-session'); other.click()
    entry = pg.locator('.session.flash')
    check(chosen() == 'Beta Park, Full · Car 2' and pg.locator('#sessions-card').get_attribute('open') is not None and entry.get_attribute('data-session') == sid, 'session click switches and highlights its entry')
    pg.wait_for_timeout(800)
    check(entry.evaluate(in_view), 'and scrolls it into view')
    expect(pg.locator('.session.flash')).to_have_count(0, timeout=3000)
    check(True, 'highlight goes away')
    pg.emulate_media(reduced_motion='reduce'); pg.evaluate('scrollTo(0, document.body.scrollHeight)')
    group('Alpha Ring', 'Car 2').locator('.nav-session').last.click()
    check(pg.locator('.session.flash').evaluate(in_view), 'reduced motion: scrolls at once')
    check(pg.locator('.session.flash').evaluate('e => getComputedStyle(e).transitionDuration') == '0s', 'reduced motion: no fade')
    pg.emulate_media(reduced_motion='no-preference'); pg.evaluate('scrollTo(0, 0)')

    # the fastest ticked lap follows the ticks
    newest = lambda: text(group('Alpha Ring', 'Car 2').locator('.nav-session').first)
    best = lambda: re.search(r'best (\S+)', newest()).group(1)
    nid = group('Alpha Ring', 'Car 2').locator('.nav-session').first.get_attribute('data-session')
    laps = pg.locator(f'.session[data-session="{nid}"] .lap')
    times = [x.inner_text() for x in laps.locator('.lap-time').all()]
    check(best() == min(times), f'best is the fastest ticked lap {best()} of {times}')
    laps.nth(times.index(min(times))).locator('input').click()
    check(best() == sorted(times)[1], f'untick changes it to {best()}')
    for i in range(len(times)):
        if laps.nth(i).locator('input').is_checked(): laps.nth(i).locator('input').click()
    check(newest().endswith('3 laps · no laps ticked'), 'no laps ticked')
    for i in range(len(times)): laps.nth(i).locator('input').click()
    check(best() == min(times), 'ticked again')

    # collapsed nodes: saved on the user's toggle only, and opened when the current group moves there
    # true for closed by hand, false for opened by hand; both are remembered
    ALPHA, CAR2, BETA = 'track:alpha|GP', 'car:car2', 'track:beta|Full'
    check(pg.evaluate(PREFS)['navClosed'] == {ALPHA: False, CAR2: False, BETA: False}, 'rendering saved nothing but what was clicked')
    outer('Beta Park').locator('summary').click()
    check(not is_open('Beta Park') and pg.evaluate(PREFS)['navClosed'] == {ALPHA: False, CAR2: False, BETA: True}, 'collapse saved')
    in_settings(pg, 'check', '#unit-mph'); in_settings(pg, 'check', '#unit-kmh')
    check(not is_open('Beta Park'), 'stays collapsed through a re-render')
    load()
    check(not is_open('Beta Park') and is_open('Alpha Ring'), 'collapse persists over a reload')
    choose('Beta Park', 'Car 10')
    check(is_open('Beta Park') and pg.evaluate(PREFS)['navClosed'] == {ALPHA: False, CAR2: False}, 'choosing it opens its node')
    s = outer('Alpha Ring').locator('summary')
    s.focus(); pg.keyboard.press('Enter'); pg.wait_for_timeout(50)
    check(not is_open('Alpha Ring') and pg.evaluate(PREFS)['navClosed'][ALPHA] is True, 'collapse by keyboard')
    in_settings(pg, 'check', '#unit-mph'); in_settings(pg, 'check', '#unit-kmh'); s.focus(); pg.evaluate("document.getElementById('unit-kmh').onchange()")
    check(focused() == 'outer:alpha|GP', 'focus kept on a summary')
    in_settings(pg, 'check', '#nav-by-car')
    check(is_open('Car 2') and is_open('Car 10'), 'each mode has its own collapsed state')
    in_settings(pg, 'check', '#nav-by-track')
    check(not is_open('Alpha Ring'), 'track mode remembered')
    add('late')
    check(is_open('Alpha Ring') and current() == 'Car 10' and 'track:alpha|GP' not in pg.evaluate(PREFS)['navClosed'], 'an import opens its node')
    outer('Alpha Ring').locator('summary').click()
    check(pg.evaluate(PREFS)['navClosed'] == {ALPHA: True, CAR2: False}, 'current node collapsed by hand')
    load()
    check(not is_open('Alpha Ring'), 'a reload leaves even the current node collapsed')
    outer('Alpha Ring').locator('summary').click()
    check(is_open('Alpha Ring') and pg.evaluate(PREFS)['navClosed'] == {ALPHA: False, CAR2: False}, 'open again by hand')

    # focus and the navigator's own scroll survive a re-render
    pg.set_viewport_size({'width': 1200, 'height': 420})
    outer('Beta Park').locator('summary').click()
    pg.locator('.nav-session').last.focus(); key = focused()
    top = pg.evaluate("() => { const n = document.getElementById('nav'); n.scrollTop = n.scrollHeight; return n.scrollTop; }")
    pg.evaluate("document.getElementById('unit-kmh').onchange()")
    check(top > 0 and pg.evaluate("document.getElementById('nav').scrollTop") == top and focused() == key, f'scroll ({top}) and focus kept')
    pg.evaluate('scrollTo(0, 600)')
    box = pg.locator('#nav').bounding_box()
    check(abs(box['y'] - 16) < 1 and box['height'] <= 420 - 32 + 1 and abs(box['width'] - 260) < 1, f'sticky, 260 px, no taller than the window: {box}')
    pg.evaluate('scrollTo(0, 0)'); pg.set_viewport_size({'width': 1200, 'height': 900})

    # open and closed layouts; the traces redraw
    plot = lambda: float(pg.locator('.sf-plot').get_attribute('width'))
    fits = lambda: abs(pg.evaluate("document.getElementById('traces').clientWidth") - plot() - 262) < 2
    show(pg, 'traces'); pg.wait_for_timeout(250); narrow = plot(); check(fits(), 'traces fit beside the navigator')
    pg.click('#nav > summary'); pg.wait_for_timeout(250)
    wide = plot()
    check(wide > narrow + 200 and fits(), f'closing the navigator redraws the traces {narrow} -> {wide}')
    check(pg.locator('#nav').bounding_box()['width'] > 1000, 'closed: one column')
    pg.click('#nav > summary'); pg.wait_for_timeout(250)
    check(plot() == narrow, 'and opening it redraws them again')

    # text from files stays text
    add('evil')
    check(EVIL['display'] in pg.locator('#nav').inner_text() and '<script>window.pwned=2</script>' in pg.locator('#nav').inner_text(), 'hostile names shown as text')
    in_settings(pg, 'check', '#nav-by-car')
    check(EVIL['display'] in pg.locator('#nav').inner_text(), 'also by car')
    check(pg.locator('#nav img, #nav script, #nav b, #nav i, #nav u').count() == 0 and pg.evaluate('window.pwned') is None, 'and never run')
    in_settings(pg, 'check', '#nav-by-track')

    # widths and screenshots
    for w, h, scheme in ((390, 844, 'light'), (390, 844, 'dark'), (1200, 900, 'light'), (1600, 900, 'dark')):
        choose('Alpha Ring', 'Car 2')
        pg.set_viewport_size({'width': w, 'height': h}); pg.emulate_media(color_scheme=scheme); load()
        check((pg.locator('#nav').get_attribute('open') is not None) == (w >= 1120), f'{w}: navigator starts ' + ('open' if w >= 1120 else 'closed'))
        check(overflow() <= 0, f'{w} {scheme} as loaded: no page overflow')
        if w < 1120: show(pg, 'segments'); pg.click('#nav > summary')
        pg.wait_for_timeout(250)
        check(overflow() <= 0, f'{w} {scheme} navigator open, long names: no page overflow ({overflow()})')
        check(pg.locator('#nav').evaluate('e => e.scrollWidth - e.clientWidth') <= 0, f'{w}: nothing wider than the navigator')
        pg.screenshot(path=SHOTS / f'nav-{w}-{scheme}-long-names.png')
    # the same without the hostile session
    choose('<img', '</script>'); show(pg, 'sessions'); pg.locator('.session .remove').click()
    expect(pg.locator('.nav-session')).to_have_count(6)
    for w, h, scheme in ((390, 844, 'light'), (1200, 900, 'light'), (1600, 900, 'dark')):
        choose('Alpha Ring', 'Car 2')
        pg.set_viewport_size({'width': w, 'height': h}); pg.emulate_media(color_scheme=scheme); load()
        if w < 1120: show(pg, 'segments'); pg.click('#nav > summary')
        pg.wait_for_timeout(250)
        check(overflow() <= 0, f'{w} {scheme}: no page overflow')
        pg.screenshot(path=SHOTS / f'nav-{w}-{scheme}.png', full_page=w < 1120)
    pg.set_viewport_size({'width': 1200, 'height': 900}); pg.emulate_media(color_scheme='light'); load()

    # preferences saved before the navigator existed
    pg.evaluate("""() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
      const t = r.result.transaction('prefs', 'readwrite'); t.objectStore('prefs').put({ unit: 'kmh', group: null, overrides: {}, refs: {}, names: {} }, 'prefs');
      t.oncomplete = () => { r.result.close(); ok(); }; }; })""")
    load()
    check(pg.locator('#nav-by-track').is_checked() and pg.locator('.nav-session').count() == 6 and not pg.is_checked('#incidents'), 'old preferences work, incidents excluded')
    current()

    # remove all
    outer('Beta Park').locator('summary').click()
    check(pg.locator('#settings #remove-all').count() == 1 and pg.locator('#sessions-card #remove-all').count() == 0, 'Remove all is in Settings')
    pg.click('#settings-button'); pg.click('#remove-all')
    check(pg.locator('#remove-all').inner_text() == 'Click again to remove all', 'asks again')
    pg.click('#remove-all')
    expect(pg.locator('#empty')).to_be_visible()
    check(pg.evaluate(PREFS)['navClosed'] == {}, 'collapsed state cleared')
    load(); check(pg.locator('#empty').is_visible(), 'remove all persists')
    add('b1')
    check(is_open('Beta Park') and pg.locator('.nav-session').count() == 1, 'import after remove all')

    # laps with incidents start unticked unless asked for
    add('inc')
    show(pg, 'sessions')
    laps = pg.locator('.session .lap'); box = laps.nth(1).locator('input')
    times = [x.inner_text() for x in laps.locator('.lap-time').all()]
    row = lambda: text(outer('Gamma Loop').locator('.nav-session'))
    best = lambda t: row().endswith(f'best {t}') and t in pg.inner_text('#lead')
    check(times[1] == min(times) and laps.nth(1).locator('.flag-incident').count() == 1 and laps.locator('.flag').count() == 1, f'the fastest lap is listed and flagged {times}')
    check(not pg.is_checked('#incidents') and not box.is_checked() and best(sorted(times)[1]), 'and left out by default')
    pg.screenshot(path=SHOTS / 'incidents.png')
    in_settings(pg, 'check', '#incidents')
    check(box.is_checked() and best(times[1]), 'the option ticks it and the best follows')
    load(); show(pg, 'sessions')
    check(pg.is_checked('#incidents') and box.is_checked() and best(times[1]), 'the option persists')
    in_settings(pg, 'uncheck', '#incidents'); box.check(); in_settings(pg, 'check', '#incidents'); in_settings(pg, 'uncheck', '#incidents')
    check(box.is_checked() and best(times[1]), 'a lap ticked by hand stays ticked')
    box.uncheck(); in_settings(pg, 'check', '#incidents'); load(); show(pg, 'sessions')
    check(not box.is_checked() and best(sorted(times)[1]), 'a lap unticked by hand stays unticked')
    in_settings(pg, 'uncheck', '#incidents')
    for i in (0, 2): laps.nth(i).locator('input').uncheck()
    check(pg.locator('#nolaps').is_visible() and 'incidents start unticked' in pg.inner_text('#nolaps'), 'no laps ticked message')

    ctx.close(); shutil.rmtree(work)
    outside = [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))]
    check(not outside, f'no non-local requests ({len(requests)} local)')
    check(not errors, f'no console errors or warnings {errors}')
    print('PASS screenshots in', SHOTS)

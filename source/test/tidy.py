#!/usr/bin/env python3
"""What keeps the page uncluttered, in dist/lap-analysis.html opened from file://, using synthetic files only: the traces shown at
first, the short corner tables, fewer columns on a phone, the import summary, the side panel, Settings and the header.
usage: python3 test/tidy.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, settings, in_settings, pick_group, show_panels, lap_names, pick_lap

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-tidy-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# 'main': nine laps with locked wheels and downshifts. 'later': the same track and car on another day. 'oval', 'solo': other
# tracks, one of them also in a second car, so that the side panel has entries with one group inside and with two
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, t, o) => fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(t, o).buffer);
const marks = (row, { lap, s, L }) => { const m = s - lap * L; if (lap % 3 === 0 && m >= 860 && m < 892) { row.Brake = .8; row.ThrottleRaw = 0; row.LFspeed *= .4; }
  /* a slower lap that is ahead through one stretch, so that the best parts are not all of one lap */
  if (lap === 1 && m > 200 && m < 900) { row.LapDistPct += 14 * Math.sin(Math.PI * (m - 200) / 700) / L; } };
const own = (n) => ({ name: n.toLowerCase(), display: n + ' Park', short: n, config: 'Full' });
put('main', TRACKS.chicane, { laps: 9, slip: true, accel: true, surface: {}, pace: [.97, .99, .975, 1, .98, .96, .985, .965, .955], mutate: marks });
put('later', TRACKS.chicane, { laps: 3, slip: true, accel: true, surface: {}, startDate: 1780100000, pace: [.95, .945, .94] });
put('oval', TRACKS.oval, { laps: 3, startDate: 1780200000, track: own('Oval') });
put('oval2', TRACKS.oval, { laps: 3, startDate: 1780300000, track: own('Oval'), car: 'Second Car', carPath: 'second' });
put('solo', TRACKS.oval, { laps: 2, startDate: 1780400000, track: own('Solo') });
fs.writeFileSync(process.argv[2] + '/notes.ibt', 'not telemetry');"""
PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(q.result || {}); }; }; })"""
PANELS = ('gear', 'steer', 'g', 'grip', 'line', 'slip')

def run(p, work, label, **context):
    touch = context.get('has_touch', False)
    width = context['viewport']['width']
    print(label, width)
    browser = p.chromium.launch(**({'executable_path': os.environ['CHROMIUM']} if os.environ.get('CHROMIUM') else {}))
    ctx = browser.new_context(timezone_id='UTC', color_scheme='light', **context)
    pg = ctx.new_page()
    errors = []
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.clock.install()
    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        before = pg.locator('.job.done, .job.failed').count()
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done, .job.failed')).to_have_count(before + len(names), timeout=30000)
    press = lambda sel: pg.tap(sel) if touch else pg.click(sel)
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    focused = lambda: pg.evaluate('document.activeElement.id')
    chosen = lambda sel: pg.eval_on_selector(sel, 'e => e.options[e.selectedIndex].textContent')
    group_value = lambda word: pg.eval_on_selector('#group', '(e, w) => [...e.options].find(o => o.text.includes(w)).value', word)
    # the one with the nine laps: the only track not named a park
    main = lambda: pg.eval_on_selector('#group', "e => [...e.options].find(o => !o.text.includes('Park')).value")
    title = lambda: pg.locator('#title').inner_text()
    height = lambda sel: pg.locator(sel).bounding_box()['height']
    shot = lambda name: pg.screenshot(path=SHOTS / f'{name}-{label}.png')

    # the empty page, with its fuller label
    load()
    check(pg.locator('#empty').is_visible() and pg.locator('#head-actions').is_hidden(), 'nothing to set up before anything is imported')
    check(pg.locator('#empty button').first.inner_text() != 'Import', 'the empty page says more than Import')

    # a batch: one track and car, all well
    add('main', 'later')
    expect(pg.locator('#batch')).to_be_visible()
    check(re.fullmatch(r'Imported 2 recordings, \d+ complete laps\.', pg.inner_text('#batch-text')), pg.inner_text('#batch-text'))
    check(pg.get_attribute('#batch', 'role') == 'status' and pg.locator('.job:not([hidden])').count() == 0, 'rows that went well fold into one line, a status')
    check(pg.locator('#batch-groups button').count() == 0, 'no other track or car to go to')
    check(pg.locator('.job.done').count() == 2, 'the finished rows are still there')
    shot('summary')
    if not touch:
        pg.hover('#batch-text'); pg.clock.run_for(30000)
        check(pg.locator('#batch').is_visible(), 'held while the pointer is on it')
        pg.mouse.move(0, 0)
    pg.focus('#batch-dismiss'); pg.clock.run_for(30000)
    check(pg.locator('#batch').is_visible(), 'and while it has focus')
    pg.evaluate('document.activeElement.blur()'); pg.clock.run_for(11000)
    check(pg.locator('#batch').is_hidden() and pg.locator('#jobs-card').is_hidden(), 'then it goes by itself')
    first = title()

    # a mixed batch: the view stays, the rest is offered, and a failure does not go by itself
    add('oval', 'oval2', 'notes', 'solo')
    check(title() == first, f'the track and car on show before stays: {title()}')
    check(pg.locator('#batch-groups button').count() == 3, 'a button to each track and car the batch brought')
    check(pg.locator('.job.failed:not([hidden])').count() == 1, 'the failure is shown')
    pg.clock.run_for(60000)
    check(pg.locator('#batch').is_hidden() and pg.locator('.job.failed').is_visible(), 'and stays after the summary has gone')
    pg.click('#clear-jobs')
    check(pg.locator('#jobs-card').is_hidden(), 'until cleared')
    # again, one other track only: that one is shown
    add('solo')
    check('Solo' in title(), f'a batch of one track and car shows it: {title()}')
    pg.click('#batch-dismiss')
    check(pg.locator('#batch').is_hidden(), 'Dismiss')

    # the header
    pick_group(pg, main())
    load()
    check(pg.locator('#usage').is_visible(), 'the laps-used notice is showing')
    top = pg.locator('#bar').bounding_box()['y']
    check(top <= (270 if width < 700 else 175), f'the tabs start {top:.0f} px down')
    row = pg.locator('#head-actions').bounding_box(); head = pg.locator('#title').bounding_box()
    check(row['y'] < head['y'] + head['height'] + 8 and pg.locator('header .import').inner_text() == 'Import' and pg.locator('#settings-button').inner_text() == 'Settings', 'Import and Settings beside or just under the title')
    check(re.match(r'Most time available: .+, \d+\.\d\d s\.', text('#subnote')), text('#subnote'))
    press('#subnote button')
    check(pg.get_attribute('#tab-compare', 'aria-selected') == 'true' and pg.input_value('#zoom').startswith('seg:'), 'its name leads to Compare, zoomed there')
    press('#reset-zoom')
    shot('header')

    # trace panels: the gear only, until asked
    check([pg.is_checked('#show-' + k) for k in PANELS] == [True, False, False, False, False, False], 'only the gear panel on at first')
    check(pg.locator('.sf-gg').count() == 0, 'no G-G diagram without G-forces')
    pg.check('#show-steer'); pg.uncheck('#show-gear'); load()
    check(pg.is_checked('#show-steer') and not pg.is_checked('#show-gear') and not pg.is_checked('#show-line'), 'choices already made are kept')
    pg.uncheck('#show-steer'); pg.check('#show-gear')

    # Settings
    button = pg.locator('#settings-button')
    check(button.get_attribute('aria-expanded') == 'false' and pg.locator('#settings').is_hidden(), 'Settings closed')
    press('#settings-button')
    box = pg.locator('#settings').bounding_box()
    check(button.get_attribute('aria-expanded') == 'true' and pg.get_attribute('#settings', 'role') == 'dialog', 'opens as a dialog')
    check(box['x'] >= 0 and box['x'] + box['width'] <= width and overflow() <= 0, 'inside the window')
    check(all(pg.locator('#settings ' + s).is_visible() for s in ('#unit-mph', '#nav-by-car', '#incidents', '#ref', '#remove-all')), 'units, grouping, incidents, reference lap, Remove all')
    check('every track' in text('#settings'), 'incidents apply to every track')
    check(pg.evaluate("(() => { const s = document.getElementById('settings').getBoundingClientRect(); return document.elementFromPoint(s.x + s.width / 2, s.bottom - 8).closest('#settings') !== null; })()"), 'over the sticky bar')
    shot('settings')
    pg.keyboard.press('Escape')
    check(pg.locator('#settings').is_hidden() and focused() == 'settings-button' and button.get_attribute('aria-expanded') == 'false', 'Esc closes it and gives focus back')
    press('#settings-button'); press('#title')
    check(pg.locator('#settings').is_hidden(), 'a press outside closes it')

    # the reference lap follows lap A until one is chosen
    show(pg, 'corners')
    a = pg.input_value('#lapA')
    check(chosen('#ref') == 'Same as lap A', 'default')
    show(pg, 'segments')
    names = lap_names(pg, '#lapA')
    pg.select_option('#lapA', index=3)
    lap = lap_names(pg, '#lapA')[3]
    check(lap.split(' · ')[0] in text('#segments-note'), f'the reference is lap A: {lap} / {text("#segments-note")}')
    in_settings(pg, 'select_option', '#ref', index=1)
    pinned = pg.input_value('#ref')
    check(pinned and pg.input_value('#lapA') != pinned, 'choosing a reference leaves lap A alone')
    pg.select_option('#lapA', index=4)
    check(pg.input_value('#ref') == pinned and pg.evaluate(PREFS)['refs'], 'and it stays when lap A changes')
    in_settings(pg, 'select_option', '#ref', '')
    settle(pg)
    check(not pg.evaluate(PREFS)['refs'], '"Same as lap A" lets go of it')

    # what a lap is called, and what is on the laps list
    check(re.match(r'Lap \d+ · \d+:\d\d\.\d{3} · ', names[0]) is None and re.match(r'Lap \d+ · \d+:\d\d\.\d{3} · .+', chosen('#lapA')), f'lap, time, session: {chosen("#lapA")}')
    if touch:
        room = pg.evaluate("""() => { const s = document.getElementById('lapA'), c = document.createElement('canvas').getContext('2d'), st = getComputedStyle(s);
          c.font = st.fontSize + ' ' + st.fontFamily; const t = s.options[s.selectedIndex].textContent.split(' · ').slice(0, 2).join(' · ');
          return [c.measureText(t).width, s.clientWidth - parseFloat(st.paddingLeft) - 16]; }""")
        check(room[0] <= room[1], f'the number and time of the chosen lap are readable in the bar {room}')
    show(pg, 'traces')
    pg.click('#clear-laps')  # the segment chosen above brought its own
    check(pg.locator('#quickest').inner_text() == 'Add 3 quickest', 'Add 3 quickest')
    press('#quickest')
    check(pg.locator('#lap-chips .chip').count() == 3, 'adds three')
    check(pg.locator('#quickest').inner_text() == 'Add 3 quickest' or pg.locator('#quickest').is_disabled(), 'says what it would add')
    show(pg, 'sessions')
    for remove in pg.locator('#sessions button.remove').all():
        b = remove.bounding_box(); check(b['height'] >= 32 and b['width'] >= 32, 'Remove is still big enough to touch'); break
    pg.locator('[data-def=chosen]').first.click()
    check('ticked' in text('.pop').lower(), 'How laps are chosen, as a term')
    pg.keyboard.press('Escape')

    # corner tables: a few laps, the rest on request
    show(pg, 'corners')
    rows = lambda: pg.locator('#corners-table tbody tr').count()
    total = pg.locator('.lap input:checked').count()
    few = rows()
    check(few < total and pg.locator('#corner-rows').inner_text() == f'Show all {total} laps', f'{few} of {total} laps')
    check(all(pg.locator('#corners-table tbody tr').filter(has_text=chosen(s).split(' · ')[0]).count() for s in ('#lapA', '#lapB')), 'laps A and B among them')
    press('#corner-rows')
    check(rows() == total and focused() == 'corner-rows' and pg.inner_text('#corner-rows') == 'Show fewer', 'all of them, focus kept')
    load(); show(pg, 'corners')
    check(rows() == total, 'remembered')
    press('#corner-rows')
    check(rows() == few, 'fewer again')

    # locks and slides, and downshifts: the summary first, lap by lap on request. Wheels lock at C3; the downshifts are into C5
    closed = lambda name: pg.locator(f'#{name}-details').is_visible() and pg.locator(f'#{name}-details').get_attribute('open') is None
    pg.select_option('#turn', label='C5')
    check(closed('shift') and pg.locator('#shift-summary').is_visible() and not pg.locator('#shift-table').is_visible(), 'downshifts: the summary stays, lap by lap closed')
    check(pg.locator('#slip-details').is_hidden(), 'no lap by lap where no lap had anything')
    press('#shift-details summary')
    check(pg.locator('#shift-table').is_visible() and pg.locator('#all-shifts').is_visible(), 'downshift table')
    pg.select_option('#turn', label='C3')
    check(closed('slip') and pg.locator('#slip-over').is_visible(), 'locks and slides: the summary stays, lap by lap closed')
    check(re.match(r'C3, lap by lap · \d+ of \d+ laps with any', text('#slip-title')), text('#slip-title'))
    press('#slip-details summary')
    got = pg.locator('#slip-laps tbody tr').count()
    said = text('#slip-none')
    check(got < total and re.search(r'\d+ laps? had none', said), f'only laps with something to tell ({got}); {said}')
    load(); show(pg, 'corners')
    pg.select_option('#turn', label='C3')
    slip_open = pg.locator('#slip-details').get_attribute('open')
    pg.select_option('#turn', label='C5')
    check(slip_open is not None and pg.locator('#shift-details').get_attribute('open') is not None, 'open is remembered')

    # fewer columns on a narrow screen
    tables = ('#corners-table', '#pair-corners', '#consist-corners', '#shift-table')
    tab_of = dict(zip(tables, ('corners', 'traces', 'consistency', 'corners')))
    extra = lambda t: pg.eval_on_selector_all(f'{t} :is(th, td).extra-col', 'e => e.filter(c => c.getClientRects().length).length')
    if width <= 700:
        for t in tables:
            show(pg, tab_of[t])
            check(pg.locator(t).is_visible(), f'{t} is on show')
            hidden = extra(t)
            scroll = pg.eval_on_selector(t, 'e => e.parentElement.scrollWidth - e.parentElement.clientWidth')
            check(hidden == 0 and scroll <= 1, f'{t}: main columns only, no sideways scrolling ({scroll})')
        show(pg, 'corners')
        press('#corner-tools .more-cols')
        check(pg.inner_text('#corner-tools .more-cols') == 'Fewer columns' and all(extra(t) > 0 for t in ('#corners-table', '#shift-table')), 'More columns: everything, in every such table')
        load(); show(pg, 'corners')
        check(extra('#corners-table') > 0, 'remembered')
        press('#corner-tools .more-cols')
        check(extra('#corners-table') == 0 and overflow() <= 0, 'fewer again')
    else:
        show(pg, 'corners')
        check(extra('#corners-table') > 0 and pg.locator('.more-cols:visible').count() == 0, 'everything shows, no button')

    # the side panel
    nav_top = lambda: pg.locator('#nav').bounding_box()['y']
    if width >= 1120:
        check(pg.locator('#nav').get_attribute('open') is not None and pg.locator('#group').is_hidden(), 'open as a column: it chooses, not the picker')
        press('#nav > summary')
        check(pg.locator('#group').is_visible(), 'closed: the picker is back')
        press('#nav > summary')
    else:
        bars = []
        for name in ('laps', 'compare', 'corners', 'consistency', 'fuel'):
            press('#tab-' + name); pg.evaluate('scrollTo(0, 0)')
            bars.append(round(pg.locator('#bar').bounding_box()['y']))
            check(pg.locator('#nav').is_visible() == (name == 'laps'), f'{name}: the panel is part of the Laps tab')
        check(len(set(bars)) == 1, f'the bar is at one height on every tab {bars}')
        press('#tab-laps')
        check(pg.locator('#nav').get_attribute('open') is None and nav_top() > pg.locator('#bar').bounding_box()['y'], 'under the bar, closed')
        check(pg.locator('#group').is_visible(), 'the picker is in the bar')
        press('#nav > summary')
    singles = pg.locator('#nav .nav-outer.single')
    check(singles.count() == 2 and pg.locator('#nav details.nav-outer').count() == 1, 'one level where one group is inside, two where more are')
    is_open = lambda e: e.evaluate("e => e.open === true || e.classList.contains('open')")
    outers = pg.locator('#nav .nav-outer')
    check([is_open(outers.nth(i)) for i in range(outers.count())].count(True) == 1, 'only the entry on show is open')
    solo = singles.filter(has_text='Solo Park')
    toggle = solo.locator('.nav-toggle')
    toggle.click()
    check(is_open(solo) and toggle.get_attribute('aria-expanded') == 'true' and pg.evaluate('document.activeElement.classList.contains("nav-toggle")'), 'opened by hand, focus kept')
    check(solo.locator('.nav-session').count() == 1 and solo.locator('.nav-session').is_visible(), 'its sessions under it')
    shot('side-panel')
    load()
    if width < 1120: show(pg, 'sessions'); press('#nav > summary')
    check(is_open(solo), 'remembered')
    solo.locator('.nav-group').click()
    check('Solo' in title(), 'its name shows that track and car')
    check(overflow() <= 0, 'no sideways overflow')

    # narrow screens: nothing scrolls sideways
    pick_group(pg, main())
    for w in ((390, 360, 320) if touch else ()):
        pg.set_viewport_size(dict(width=w, height=844))
        for name in ('laps', 'compare', 'corners', 'consistency', 'fuel'):
            press('#tab-' + name)
            check(overflow() <= 0, f'{w} {name}: no page overflow ({overflow()})')
        press('#settings-button')
        box = pg.locator('#settings').bounding_box()
        check(box['x'] >= 0 and box['x'] + box['width'] <= w and overflow() <= 0, f'{w}: Settings fits')
        pg.keyboard.press('Escape')
        check(pg.locator('#bar').bounding_box()['height'] <= 100, f'{w}: the bar stays low')

    check(not errors, f'no console errors or warnings {errors}')
    browser.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    run(p, work, 'desktop', viewport=dict(width=1440, height=900))
    run(p, work, 'phone', viewport=dict(width=390, height=844), is_mobile=True, has_touch=True)
    shutil.rmtree(work)
print('PASS screenshots in', SHOTS)

#!/usr/bin/env python3
"""The way through the app in dist/lap-analysis.html, on a desktop and on a phone, using synthetic files only: the laps-used
notice, the tabs, the one selected corner, the collapsed list of laps, undoing a removal, the view kept over a reload and the
order of the segment table's columns.
usage: python3 test/workflow.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, in_settings, remove_all, pick_group, show_panels, open_details

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-workflow-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
FILES = {
    # six laps: incidents on laps 2, 3 and 5, the last of which also goes down the pit road
    'one': dict(startDate=START, laps=6, pace=[1, .99, .995, .98, .97, .985], marked=[1, 2, 4], pit=4, wiggle=1),
    # slower over a lap than the other session's best, but quicker through the first bends
    'two': dict(startDate=START + 3600, laps=3, pace=[.975, .985, .98], side=2, quick=[450, 700]),
    'car': dict(startDate=START + 7200, laps=3, pace=[.98, .99, .97], carPath='other', car='Other Car'),
    # nothing but a lap towed home half way
    'cut': dict(startDate=START + 10800, laps=1, tow=[0, .5], carPath='cut', car='Cut Car'),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  o.offset = o.wiggle ? (at, lap) => 2 * Math.sin(at / 90 + lap) : o.side || 0;
  o.mutate = (row, { lap, s, L }) => {
    const m = s - lap * L;
    if (o.marked) row.PlayerCarMyIncidentCount = o.marked.filter((x) => x < lap || (x === lap && m > 100)).length;
    if (o.quick && m > o.quick[0] && m < o.quick[1]) row.Speed *= 1.08;
    if (o.pit === lap && m > 200 && m < 300) row.OnPitRoad = 1;
    if (o.tow && s >= (o.tow[0] + o.tow[1]) * L) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 });
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""
PREFS = """(put) => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const t = r.result.transaction(['prefs', 'sessions'], 'readwrite'), s = t.objectStore('prefs'); let out = {};
  if (put) s.put(put, 'prefs'); else s.get('prefs').onsuccess = (e) => { out.prefs = e.target.result; };
  t.objectStore('sessions').count().onsuccess = (e) => { out.sessions = e.target.result; };
  t.oncomplete = () => { r.result.close(); ok(out); }; }; })"""
TABS = ('laps', 'compare', 'corners', 'consistency', 'fuel')

def run(p, work, name, view):
    print(name)
    wide = name == 'desktop'
    opts = dict(timezone_id='UTC', color_scheme='light', **view)
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors = []
    ctx = p.chromium.launch_persistent_context(str(work / ('profile-' + name)), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.clock.install()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    stored = lambda: (settle(pg), pg.evaluate(PREFS, None))[1]
    value = lambda sel: pg.eval_on_selector(sel, 'e => e.value')
    options = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.value)')
    labels = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.textContent)')
    current = lambda: pg.eval_on_selector('[role=tab][aria-selected=true]', 'e => e.id.slice(4)')
    visible_tabs = lambda: [t for t in TABS if pg.locator('#tab-' + t).is_visible()]
    tab = lambda t: pg.click('#tab-' + t)
    box = lambda sel: pg.locator(sel).first.bounding_box()
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    focused = lambda: pg.evaluate('document.activeElement.id || document.activeElement.getAttribute("data-go") || document.activeElement.tagName')
    frame = lambda: pg.evaluate('() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))')
    group = lambda car: pick_group(pg, next(v for v in options('#group') if car in v))
    # every button that zooms is big enough to press
    big = lambda sel: pg.eval_on_selector_all(sel, '(e, least) => e.length > 0 && e.every(x => x.getBoundingClientRect().height >= least)', 24 if wide else 32)

    load()
    add('one')

    # 1. the notice of the laps used
    used = text('#usage-text')
    m = re.fullmatch(r'(\d) of 6 laps used · (\d) more with incidents are within 3% of your best\.', used)
    check(m and int(m[2]) == 2, used)
    n = int(m[1])
    for t in visible_tabs():
        tab(t); check(pg.locator('#usage').is_visible(), f'the notice is on {t}')
    tab('laps')
    pg.focus('#usage-incidents'); pg.keyboard.press('Enter')
    check(text('#usage-text') == f'{n + 2} of 6 laps used, 2 with incidents.' and text('#usage-incidents') == 'Leave them out', text('#usage'))
    check(focused() == 'usage-incidents' and pg.is_checked('#incidents') and stored()['prefs']['incidents'] is True, 'included, saved, and the button keeps the focus')
    pg.click('#usage-incidents')
    check(text('#usage-text') == used and not pg.is_checked('#incidents'), 'and left out again')

    # 4. the list of laps starts closed
    closed = lambda: not pg.eval_on_selector('#sessions-card', 'e => e.open')
    check(closed() and text('#sessions-count') == '1 session, 6 laps', 'closed, with a count')
    check(pg.evaluate("() => !!(document.getElementById('sessions-card').compareDocumentPosition(document.getElementById('segments-card')) & 4)"), 'above the segments')
    pg.click('#sessions-card > summary')
    check(not closed() and stored()['prefs']['lapsOpen'] is True, 'opening it is remembered')
    load()
    check(not closed(), 'over a reload')
    pg.click('#sessions-card > summary'); load()
    check(closed() and stored()['prefs']['lapsOpen'] is False, 'and closing it')
    pg.click('#sessions-card > summary')
    chips = lambda i: pg.locator('.lap').nth(i).locator('.flag').all_inner_texts()
    more = pg.locator('.more-flags')
    check(more.count() >= 1, 'a lap with more than one flag')
    lap = pg.locator('.lap', has=more).first
    ticked = lap.locator('input').is_checked()
    first = lap.locator('.flag').all_inner_texts()
    label = lap.locator('.more-flags').get_attribute('aria-label')
    check(len(first) == 1 and first[0].lower() == 'pit' and 'incident' in label and lap.locator('.more-flags').inner_text().startswith('+'), f'one flag, the rest on request: {first} {label}')
    lap.locator('.more-flags').click()
    check(len(lap.locator('.flag').all_inner_texts()) > 1 and lap.locator('input').is_checked() == ticked and lap.locator('.more-flags').get_attribute('aria-expanded') == 'true', 'all of them, and the tick is as it was')
    if not wide:
        for w in (320, 390):
            pg.set_viewport_size({'width': w, 'height': 844}); frame()
            # the tables scroll inside the card; lap, time and compare show without scrolling, and every flag can be scrolled to,
            # give or take the pixel that scroll positions are rounded to
            pg.eval_on_selector_all('#sessions .scroll', 'e => e.forEach(x => { x.scrollLeft = 0; })')
            inside = pg.eval_on_selector_all('#sessions .scroll, .lap th, .lap .lap-time, .lap td.compare', 'e => e.every(x => x.getBoundingClientRect().right <= document.getElementById("sessions-card").getBoundingClientRect().right)')
            reached = pg.eval_on_selector_all('.lap .flag, .lap .more-flags', """e => e.every(x => { const box = x.closest('.scroll'); x.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              const a = x.getBoundingClientRect(), b = box.getBoundingClientRect(), ok = a.left >= b.left - 1 && a.right <= b.right + 1; box.scrollLeft = 0; return ok; })""")
            check(inside and reached and overflow() <= 0, f'{w}: laps stay inside the card')
    pg.click('#sessions-card > summary')

    # 7. the columns of the segment table
    add('two')
    head = pg.eval_on_selector('#segments-table thead tr:first-child', 'e => [...e.cells].map(c => c.textContent)')
    check(head[:4] == ['Segment', 'Available gain (s)', 'Best lap', 'Reference time (s)'], f'{head[:4]}')
    gains = pg.eval_on_selector_all('#segments-table tbody tr', 'e => e.map(r => [+r.cells[1].textContent, r.cells[1].classList.contains("most"), +getComputedStyle(r.cells[1]).fontWeight])')
    most = max(g[0] for g in gains)
    check(most > 0 and all(bold == (g == most) and (weight >= 700) == bold for g, bold, weight in gains), f'the largest gain is bold {gains}')
    if not wide:
        right = box('#segments-card')['x'] + box('#segments-card')['width']
        cells = pg.eval_on_selector('#segments-table tbody tr', 'e => [...e.cells].slice(0, 3).map(c => c.getBoundingClientRect().right)')
        check(max(cells) <= right, f'segment, gain and best lap are in view {cells} {right}')
    check(big('#segments-table button.go'), 'segment names are big enough to press')

    # 2. tabs
    add('car', 'cut')
    group('testcar')
    check(visible_tabs() == list(TABS), 'five tabs')
    check(pg.eval_on_selector('[role=tablist]', "e => [...e.children].every(t => t.getAttribute('role') === 'tab' && document.getElementById(t.getAttribute('aria-controls')).getAttribute('aria-labelledby') === t.id)"), 'tabs name their panels')
    tab('laps'); pg.focus('#tab-laps')
    for key, want in (('ArrowRight', 'compare'), ('End', 'fuel'), ('ArrowRight', 'laps'), ('ArrowLeft', 'fuel'), ('Home', 'laps')):
        pg.keyboard.press(key)
        check(current() == want and focused() == 'tab-' + want and pg.eval_on_selector_all('[role=tab]', 'e => e.filter(t => t.tabIndex === 0).length') == 1, f'{key}: {want}')
    for t, cards in (('laps', ['sessions-card', 'segments-card']), ('compare', ['traces-card']), ('corners', ['corners-card']), ('consistency', ['consistency-card']), ('fuel', ['fuel-card'])):
        tab(t)
        # without room for the side panel beside the page, it sits at the top of the Laps tab
        if t == 'laps' and not wide: cards = ['nav'] + cards
        shown = pg.eval_on_selector_all('[role=tabpanel] > .card', 'e => e.filter(c => c.getClientRects().length).map(c => c.id)')
        check(shown == cards and pg.locator('#definitions').is_visible() and overflow() <= 0, f'{t}: {shown}')
        pg.screenshot(path=SHOTS / f'{name}-{t}.png')
    bar = box('#bar')
    check(bar['height'] <= (100 if not wide else 90) and pg.eval_on_selector('#bar', 'e => getComputedStyle(e).position') == 'sticky', f'a compact bar {bar["height"]}')
    # the side panel, standing open where there is room, chooses the track and car instead
    check(all(pg.locator(f'#bar {s}').is_visible() for s in ('#lapA', '#lapB')) and pg.locator('#group').is_visible() != wide and pg.locator('header #lapA').count() == 0, 'the laps are chosen in it')
    # remembered
    tab('corners'); load()
    check(current() == 'corners', 'the tab is remembered')

    # charts hidden while something changes are drawn afresh when shown
    tab('laps'); in_settings(pg, 'check', '#unit-mph')
    tab('compare')
    width = lambda sel: pg.eval_on_selector(sel, 'e => e.getBoundingClientRect().width')
    check('Speed (mph)' in pg.text_content('.sf-plot') and width('.sf-plot') > 200, 'traces drawn when shown')
    tab('laps'); tab('fuel')
    check(width('.sf-fuel') > 200, 'and the fuel chart')
    tab('compare'); in_settings(pg, 'check', '#unit-kmh')

    # the bar and what sticks under it, with more traces than start on, so that there is page to scroll
    show_panels(pg, 'steer', 'g', 'line', 'slip')
    tab('corners'); pg.click('#corner-rows'); open_details(pg); tab('compare')
    pg.evaluate("() => document.querySelector('.sf-plot').scrollIntoView({ block: 'start' })"); frame()
    under = lambda: box('#bar')['y'] + box('#bar')['height']
    check(abs(box('#bar')['y']) < 1 and box('.sf-plot')['y'] >= under() - 1, 'scrolled to, the traces start under the bar')
    pg.evaluate('window.scrollBy(0, 300)'); frame()
    plot = box('.sf-plot')
    if wide: pg.mouse.click(plot['x'] + plot['width'] / 2, 500)
    else: pg.touchscreen.tap(plot['x'] + plot['width'] / 2, 500)
    pg.clock.run_for(500); frame()
    check(pg.locator('.sf-tip').bounding_box()['y'] >= under() - 1, 'the reading is below the bar')
    if not wide:
        check('Unlock' not in text('.sf-tip'), 'not yet held')
    pg.locator('.lock-button').click() if pg.locator('.lock-button').inner_text() == 'Lock' else None
    check(pg.locator('.lock-button').inner_text() == 'Unlock', 'held')
    if not wide: check(pg.locator('.sf-tip').bounding_box()['y'] >= under() - 1, 'and pinned below the bar')
    # a switch of tab from far down starts the panel under the bar
    tab('corners')
    check(0 <= box('#panel-corners')['y'] - under() <= 10, f'the panel starts under the bar {box("#panel-corners")["y"]} {under()}')
    tab('compare')
    check(pg.locator('.lock-button').count() == 0 or pg.locator('.lock-button').inner_text() == 'Lock', 'leaving the traces let go of the reading')
    pg.evaluate('scrollTo(0, 0)'); tab('fuel')
    check(pg.evaluate('scrollY') == 0, 'near the top the page stays where it is')
    pg.set_viewport_size({'width': view['viewport']['width'], 'height': 420}); frame()
    check(pg.eval_on_selector('#bar', 'e => getComputedStyle(e).position') == 'static', 'not sticky in a low window')
    pg.set_viewport_size(view['viewport']); frame()

    # tabs with nothing to show
    tab('corners'); show(pg, 'sessions')
    # by click: each one leaves the list of ticked boxes
    while pg.locator('.lap input:checked').count(): pg.locator('.lap input:checked').first.click()
    tab('laps')
    check(visible_tabs() == ['laps', 'fuel'] and pg.locator('#nolaps').is_visible() and not closed(), f'no ticked laps: {visible_tabs()}')
    tab('fuel'); check(pg.locator('#nolaps').is_visible(), 'the notice stays with every tab')
    for s in pg.locator('.session').all():
        tab('laps')
        for tick in s.locator('.lap input').all()[:3]: tick.check()
    check(visible_tabs() == list(TABS), 'and back')
    tab('corners')
    group('cut')
    check(visible_tabs() == ['laps', 'compare'] and current() == 'laps' and pg.locator('#usage').is_hidden() and pg.locator('#bare').is_visible(), f'incomplete laps only: {visible_tabs()}')
    group('testcar')
    check(current() == 'corners', 'the tab chosen before is not forgotten')

    # the side panel
    tab('fuel')
    check(pg.locator('#nav').is_visible() == wide, 'the side panel is beside every tab only where there is room')
    tab('laps'); show(pg, 'sessions'); pg.eval_on_selector('#sessions-card', 'e => e.open = false')
    if not wide: tab('fuel'); tab('laps'); pg.eval_on_selector('#nav', 'e => e.open = true')
    else: tab('fuel')
    pg.locator('.nav-session[data-session*="|testcar|"]').first.click()
    check(current() == 'laps' and not closed(), 'a session chosen there is shown in the list of laps')

    # 3. one selected corner
    tab('compare'); pg.click('#reset-zoom') if pg.locator('#reset-zoom').is_enabled() else None
    turns = pg.eval_on_selector_all('#turn optgroup[label="Corners"] option', 'e => e.map(o => o.value)')
    marks = pg.locator('.sf-plot .turn-go')
    check(marks.count() == len(turns) and pg.eval_on_selector_all('.turn-go', 'e => e.every(x => x.getAttribute("role") === "button" && x.tabIndex === 0 && /^Zoom to /.test(x.getAttribute("aria-label")) && x.getBoundingClientRect().height >= 20)'), f'turn numbers are buttons ({marks.count()})')
    want = marks.nth(2).get_attribute('data-go')
    marks.nth(2).click()
    check(value('#zoom') == want and value('#turn') == want[5:], f'a turn number zooms to it: {want}')
    check(pg.locator('.lock-button').count() == 0 or pg.locator('.lock-button').inner_text() == 'Lock', 'without holding a reading')
    check(pg.eval_on_selector('#pair-corners tr.sf-ref button', 'e => e.getAttribute("data-go")') == want, 'and marks it in the table')
    pg.click('#reset-zoom')
    check(value('#turn') == want[5:], 'the whole lap keeps the corner')
    last = marks.last.get_attribute('data-go')
    marks.last.focus(); pg.keyboard.press('Enter')
    check(value('#zoom') == last and focused() == last, 'by keyboard, keeping the focus')
    tab('corners')
    check(value('#turn') == last[5:] and big('#turn-show'), 'the corners tab has the same corner')
    pg.select_option('#turn', turns[0]); pg.click('#turn-show')
    check(current() == 'compare' and value('#zoom') == 'turn:' + turns[0], 'Show on traces')
    tab('laps')
    seg = pg.locator('#segments-table button.go').last
    target = seg.get_attribute('data-go')
    seg.click()
    # the Corners tab shows the segment meanwhile; the corner that is selected is the one stored with the view
    corner = lambda: (settle(pg), stored()['prefs']['views'])[1][stored()['prefs']['group']]['turn']
    check(current() == 'compare' and value('#zoom') == target and value('#turn') == target and corner() != turns[0], f'a segment name zooms the traces; the corner moves into it: {corner()}')
    inside = corner()
    tab('consistency')
    check(big('#consist-segments button.go') and big('#consist-corners button.go'), 'names there are buttons')
    pg.locator('#consist-segments button.go').last.click()
    check(current() == 'compare' and value('#zoom') == target and value('#turn') == target and corner() == inside, 'a segment holding the corner leaves it')
    pg.click('#reset-zoom')
    check(value('#turn') == inside, 'and the whole lap goes back to that corner')
    tab('consistency')
    pg.locator('#consist-corners button.go').nth(1).click()
    check(current() == 'corners' and value('#turn') == turns[1], 'a corner name there opens the corners tab')
    tab('compare')
    pg.locator('#pair-corners button.go').nth(2).click(); pg.clock.run_for(1000); frame()
    check(current() == 'compare' and value('#zoom') == 'turn:' + turns[2] and box('#traces')['y'] < pg.viewport_size['height'], 'a corner name under the traces brings them back')
    check(big('#pair-corners button.go') and big('#pair-segments button.go'), 'and those are buttons too')

    # 6. the view is kept
    show(pg, 'traces')
    pg.select_option('#lapA', index=2); pg.select_option('#lapB', index=4)
    a, b = value('#lapA'), value('#lapB')
    pg.select_option('#zoom', 'turn:' + turns[3])
    load(); show(pg, 'traces')
    check([value('#lapA'), value('#lapB'), value('#zoom'), value('#turn')] == [a, b, 'turn:' + turns[3], turns[3]], 'laps, zoom and corner over a reload')
    group('other'); other = [value('#lapA'), value('#zoom')]
    check(other == [value('#lapA'), 'all'], 'another car has its own view')
    group('testcar')
    check([value('#lapA'), value('#lapB'), value('#zoom')] == [a, b, 'turn:' + turns[3]], 'and coming back finds it again')
    # a dragged range
    pg.select_option('#zoom', 'all')
    pg.evaluate("() => document.querySelector('.sf-plot').scrollIntoView({ block: 'start' })"); frame()
    if wide:
        plot = box('.sf-plot'); y = plot['y'] + 100
        pg.mouse.move(plot['x'] + plot['width'] * .3, y); pg.mouse.down(); pg.mouse.move(plot['x'] + plot['width'] * .6, y, steps=5); pg.mouse.up()
        check(value('#zoom') == 'range', 'dragged')
        kept = pg.text_content('.sf-plot'); load(); show(pg, 'traces')
        check(value('#zoom') == 'range' and pg.text_content('.sf-plot') == kept, 'the range is kept')
    # things that no longer exist
    prefs = stored()['prefs']
    key = prefs['group']
    for v in ({'a': 'gone', 'b': 'gone', 'turn': 'C99', 'zoom': 'turn:C99'}, {'zoom': 'seg:99'}, {'zoom': 'range', 'range': [-5, 1e9]}):
        load(); settle(pg); pg.evaluate(PREFS, dict(prefs, views={key: v})); pg.reload(); pg.wait_for_selector('body[data-ready]'); show(pg, 'traces')
        check(value('#zoom') == 'all' and value('#turn') in turns and value('#lapA') in options('#lapA'), f'ignored: {v}')
    old = {k: v for k, v in prefs.items() if k not in ('views', 'tab', 'lapsOpen')}
    settle(pg); pg.evaluate(PREFS, old); pg.reload(); pg.wait_for_selector('body[data-ready]')
    check(current() == 'laps' and closed(), 'settings from before load')

    # 5. undo
    load()
    add('one', 'two')  # the same recordings again change nothing
    show(pg, 'sessions')
    pg.locator('.lap input:checked').first.click()
    in_settings(pg, 'select_option', '#ref', index=2)
    show(pg, 'traces')
    pg.select_option('#lapA', index=2); pg.select_option('#zoom', 'turn:' + turns[1])
    state = lambda: [value('#group'), value('#ref'), value('#lapA'), value('#lapB'), value('#zoom'), value('#turn'), pg.locator('.lap input').count(), pg.locator('.lap input:checked').count()]
    before, saved = state(), stored()
    tab('laps'); show(pg, 'sessions')
    remove = pg.locator('.session', has_text='one.ibt').locator('.remove')
    remove.click()
    expect(pg.locator('#toast-box')).to_be_visible()
    check(pg.locator('#toast[role=status]').count() == 1 and text('#toast-text').startswith('Removed Practice, ') and pg.locator('#undo').is_visible(), text('#toast'))
    b_ = pg.locator('#toast-box').bounding_box()
    check(b_['x'] >= 0 and b_['x'] + b_['width'] <= pg.viewport_size['width'] and b_['y'] + b_['height'] <= pg.viewport_size['height'], 'the notice is inside the window')
    pg.screenshot(path=SHOTS / f'{name}-toast.png')
    check(stored()['sessions'] == saved['sessions'] - 1, 'gone from the store at once')
    pg.click('#undo')
    expect(pg.locator('.session', has_text='one.ibt')).to_have_count(1)
    after = stored()
    check(state() == before, f'everything is back: {state()} {before}')
    check(after['sessions'] == saved['sessions'] and all(after['prefs'].get(k) == saved['prefs'].get(k) for k in ('overrides', 'refs', 'group', 'views')), 'and stored')
    check(pg.locator('#toast-box').is_hidden(), 'the offer is over')
    # left unused
    show(pg, 'sessions'); remove.click(); expect(pg.locator('#toast-box')).to_be_visible()
    pg.mouse.move(0, 0); pg.evaluate('document.activeElement.blur()')
    pg.clock.run_for(19000); check(pg.locator('#toast-box').is_visible(), 'there for 20 s')
    pg.clock.run_for(2000); check(pg.locator('#toast-box').is_hidden(), 'and then gone')
    load()
    check(stored()['sessions'] == saved['sessions'] - 1, 'the session stays deleted')
    add('one'); show(pg, 'sessions'); remove.click(); expect(pg.locator('#toast-box')).to_be_visible()
    # focus holds it
    pg.focus('#undo'); pg.clock.run_for(30000)
    check(pg.locator('#toast-box').is_visible(), 'it waits while focused')
    pg.click('#toast-dismiss'); check(pg.locator('#toast-box').is_hidden(), 'Dismiss')
    # imported again before undoing: the imported one stays
    add('one'); show(pg, 'sessions'); remove.click(); expect(pg.locator('#toast-box')).to_be_visible()
    add('one')
    check(pg.locator('#toast-box').is_hidden() and stored()['sessions'] == saved['sessions'], 'importing it again drops the offer')
    # remove all
    show(pg, 'sessions'); pg.locator('.session', has_text='two.ibt').locator('.remove').click(); expect(pg.locator('#toast-box')).to_be_visible()
    remove_all(pg)
    expect(pg.locator('#empty')).to_be_visible()
    left = stored()
    check(pg.locator('#toast-box').is_hidden() and left['sessions'] == 0 and not left['prefs'].get('views'), 'Remove all clears the offer and the views')

    check(not errors, f'no console errors or warnings {errors}')
    ctx.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    run(p, work, 'desktop', dict(viewport={'width': 1440, 'height': 900}))
    run(p, work, 'phone', dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True))
    print('PASS screenshots in', SHOTS)

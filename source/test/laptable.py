#!/usr/bin/env python3
"""The table of laps under Sessions and laps in dist/lap-analysis.html, on a desktop and on a phone, light and dark, using synthetic
files only: segment times, the best times, comparing a lap with one of them, and ticking by type.
usage: python3 test/laptable.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, in_settings, pick_group

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-table-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
# 'one' has the quickest ticked lap, and quicker ones that start unticked: lap 4 with an incident, lap 5 on the pit road with an
# incident. Lap 6 all but stops. 'two' is a slower session with an incident of its own; 'mixed' has one lap on a wet track;
# 'wet' is a wet session, which is a group of its own
FILES = {
    'one': dict(startDate=START, laps=6, pace=[.96, .975, .965, 1, .99, .95], inc=[[3, 1700], [4, 500]], pit=4, stop=5),
    'two': dict(startDate=START + 7200, laps=4, pace=[.945, .955, .95, .99], inc=[[3, 1300]], quick=[450, 700]),
    'mixed': dict(startDate=START + 14400, laps=3, pace=[.94, .9, .935], wetlap=1),
    'wet': dict(startDate=START + 21600, laps=2, pace=[.86, .87], allwet=True),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  o.wet = o.allwet ? 5 : (lap) => (lap === o.wetlap ? 5 : 1);
  o.mutate = (row, { lap, s, L }) => {
    const m = s - lap * L;
    row.PlayerCarMyIncidentCount = (o.inc || []).filter(([k, at]) => s >= k * L + at).length;
    if (o.quick && lap === 1 && m > o.quick[0] && m < o.quick[1]) row.Speed *= 1.08;
    if (o.pit === lap && m > 200 && m < 300) row.OnPitRoad = 1;
    if (o.stop === lap && m > 1500 && m < 1504) row.Speed = 4;
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""
PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(q.result || {}); }; }; })"""
ROWS = """() => [...document.querySelectorAll('#sessions .session')].map((s) => ({ session: s.dataset.session, file: s.querySelector('.session-title .muted').textContent,
  head: [...s.querySelectorAll('thead th')].map((t) => t.textContent),
  rows: [...s.querySelectorAll('tr.lap')].map((r) => ({ id: r.querySelector('input').dataset.lap, lap: r.querySelector('label').textContent.trim(),
    on: r.querySelector('input').checked, marked: r.classList.contains('on'), time: r.querySelector('.lap-time').textContent,
    flags: [...r.querySelectorAll('.flag')].map((f) => f.textContent), buttons: [...r.querySelectorAll('td.compare button')].map((b) => b.textContent),
    compare: (r.querySelector('td.compare') || {}).textContent,
    cells: [r.cells[1], ...(r.querySelector('td.compare') ? [...r.cells].slice(4) : [])].map((c) => ({
      v: c.classList.contains('lap-time') ? '' : (c.querySelector('.lap-time') || c.childNodes[0] || {}).textContent || '',
      best: (c.className.match(/best-(all|session)/) || [])[1] || null, title: c.title, words: (c.querySelector('.sr') || {}).textContent || '',
      mark: !!c.querySelector('.best-mark'), weight: +getComputedStyle(c).fontWeight, colour: getComputedStyle(c).color })) })) }))"""

def seconds(t):
    m = re.match(r'(?:(\d+):)?([\d.]+)', t)
    return int(m.group(1) or 0) * 60 + float(m.group(2)) if m else None

def run(browser, work, name, size, scheme):
    print(name, scheme)
    wide = name == 'desktop'
    ctx = browser.new_context(viewport=dict(width=size[0], height=size[1]), color_scheme=scheme, timezone_id='UTC', is_mobile=not wide, has_touch=not wide)
    pg = ctx.new_page()
    errors = []
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
        if pg.locator('#batch-dismiss').is_visible(): pg.click('#batch-dismiss')
    press = lambda loc: loc.click() if wide else loc.tap()
    text = lambda sel: ' '.join((pg.text_content(sel) or '').split())
    value = lambda sel: pg.eval_on_selector(sel, 'e => e.value')
    stored = lambda: (settle(pg), pg.evaluate(PREFS))[1]
    frame = lambda: pg.evaluate('() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))')
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
    focused = lambda attr: pg.evaluate('a => document.activeElement.getAttribute(a)', attr)
    tables = lambda: pg.evaluate(ROWS)
    laps = lambda: [r for s in tables() for r in s['rows']]
    ticked = lambda: sorted(r['id'] for r in laps() if r['on'])
    session = lambda f: pg.locator('.session', has_text=f'{f}.ibt')
    row = lambda i: pg.locator(f'tr.lap:has(input[data-lap="{i}"])')
    of = lambda f: next(s for s in tables() if s['file'] == f'{f}.ibt')
    idof = lambda f, n: next(r['id'] for r in of(f)['rows'] if r['lap'] == f'lap {n}')

    # the best times, worked out from what the tables show: overall and in the session, of ticked laps only
    def marks():
        got = tables()
        every = [r for s in got for r in s['rows']]
        for i in range(len(every[0]['cells'])):
            num = lambda r: seconds(r['cells'][i]['v'])
            top = min((num(r) for r in every if r['on'] and num(r) is not None), default=None)
            for s in got:
                own = min((num(r) for r in s['rows'] if r['on'] and num(r) is not None), default=None)
                for r in s['rows']:
                    c = r['cells'][i]
                    want = 'all' if r['on'] and num(r) == top else 'session' if r['on'] and num(r) == own else None
                    if c['best'] != want: return f'{s["file"]} {r["lap"]} column {i}: {c["best"]}, not {want}'
                    words = {'all': ', overall best', 'session': ', session best', None: ''}[want]
                    if c['words'] != words or c['title'].lower() != words[2:] or c['mark'] != (want == 'all') or (want and c['weight'] < 600): return f'{s["file"]} {r["lap"]} column {i}: {c}'
        return None
    # which buttons each row offers
    def buttons():
        got = tables()
        top = min((r for s in got for r in s['rows'] if r['on']), key=lambda r: seconds(r['time']))
        for s in got:
            own = min((r for r in s['rows'] if r['on']), key=lambda r: seconds(r['time']), default=None)
            for r in s['rows']:
                if r['id'] == top['id'] or (not r['on'] and 'wet' in r['flags']): want = []
                elif own is None or own['id'] in (r['id'], top['id']): want = ['Overall best']
                else: want = ['Session best', 'Overall best']
                if r['buttons'] != want or (not want and r['compare'] != '—'): return f'{s["file"]} {r["lap"]}: {r["buttons"]}, not {want}'
        return None

    load()
    add('wet')
    show(pg, 'sessions')
    # a hand choice in the other group, to be left alone throughout
    pg.locator('tr.lap input').last.click()
    other = stored()['overrides']
    add('one', 'two', 'mixed')
    if not pg.inner_text('#title').endswith('Test Car lap analysis'): pick_group(pg, 'synthetic|Full|testcar')
    load()

    # nothing is prepared while the list is closed
    check(not pg.eval_on_selector('#sessions-card', 'e => e.open'), 'closed to start with')
    pg.evaluate("() => { const p = Analysis.prepare; window.prepared = 0; Analysis.prepare = (...a) => { window.prepared++; return p(...a); }; }")
    in_settings(pg, 'check', '#unit-mph'); in_settings(pg, 'check', '#unit-kmh')
    check(pg.evaluate('window.prepared') == 0, 'nothing prepared while closed')
    press(pg.locator('#sessions-card > summary'))
    unticked = pg.locator('tr.lap input:not(:checked)').count()
    expect(pg.locator('tr.lap:not(.on) td:nth-child(5)').first).not_to_be_empty()
    check(unticked >= 3 and pg.evaluate('window.prepared') == unticked, f'opened, the unticked laps are: {unticked}')
    # and the same when the tab is chosen with the list already open
    show(pg, 'traces'); load()
    pg.evaluate("() => { const p = Analysis.prepare; window.prepared = 0; Analysis.prepare = (...a) => { window.prepared++; return p(...a); }; }")
    in_settings(pg, 'check', '#unit-mph'); in_settings(pg, 'check', '#unit-kmh')
    check(pg.eval_on_selector('#sessions-card', 'e => e.open') and pg.evaluate('window.prepared') == 0, 'nor while another tab is on show')
    show(pg, 'sessions')
    check(pg.evaluate('window.prepared') == unticked and pg.locator('tr.lap:not(.on) td:nth-child(5)').first.inner_text() != '', 'filled in when the tab is chosen')

    # the tables
    got = tables()
    names = pg.eval_on_selector_all('#segments-table tbody th', 'e => e.map(x => x.textContent)')
    check([s['file'] for s in got] == ['one.ibt', 'two.ibt', 'mixed.ibt'], 'a table a session')
    check(all(s['head'] == ['Lap', 'Time', 'Compare', 'Flags', *names] for s in got), f'columns {got[0]["head"]}')
    check([r['lap'] for r in got[0]['rows']] == [f'lap {n}' for n in range(1, 7)], 'a row a lap, in lap order')
    check(all(r['on'] == r['marked'] for r in laps()), 'ticked rows are marked as such')
    check(all(re.fullmatch(r'\d+\.\d{3}', c['v']) for r in laps() for c in r['cells'][1:]), 'a time for every lap and segment, unticked too')
    check(pg.eval_on_selector('.lap-table td:nth-child(5)', 'e => [getComputedStyle(e).textAlign, getComputedStyle(e).fontVariantNumeric]') == ['right', 'tabular-nums'], 'numbers aligned')
    check(pg.get_by_role('region', name=re.compile(r'^Laps of .* one\.ibt$')).get_attribute('tabindex') == '0', 'a scrolling region with a name, that takes the focus')

    # best times
    check(marks() is None, f'best of all and of each session: {marks()}')
    every = laps()
    quickest = min(every, key=lambda r: seconds(r['time']))
    check(not quickest['on'] and quickest['cells'][0]['best'] is None, f'a quicker unticked lap is not marked: {quickest["lap"]} {quickest["time"]}')
    check(any(not r['on'] and seconds(r['cells'][i]['v']) < min(seconds(x['cells'][i]['v']) for x in every if x['on']) for r in every for i in range(1, len(names) + 1)), 'nor a quicker unticked segment')
    colours = {c['best']: c['colour'] for r in every for c in r['cells'] if c['best']}
    check(len(colours) == 2 and colours['all'] != colours['session'], f'two colours {colours}')
    check(pg.locator('#best-key').is_visible() and 'quickest of all ticked laps' in text('#best-key'), 'with a key')
    press(pg.locator('#best-key .term'))
    check('never a best' in text('#pop') or pg.locator('#pop .pop-more').count() == 1, 'and a definition')
    pg.keyboard.press('Escape')
    check(buttons() is None, f'buttons as they should be: {buttons()}')
    top = min((r for r in every if r['on']), key=lambda r: seconds(r['time']))
    check(all(r['buttons'] == ['Overall best'] for r in of('one')['rows'] if r['id'] != top['id']), 'one button where the session best is the overall best')
    own = min((r for r in of('two')['rows'] if r['on']), key=lambda r: seconds(r['time']))
    check(own['buttons'] == ['Overall best'] and top['compare'] == '—', 'none to itself')

    # sizes and widths
    least = 28 if wide else 40
    sizes = pg.locator('.lap-table td.compare button, .lap-table th label, #tick-by label, #tick-defaults').evaluate_all('e => e.map(b => b.getBoundingClientRect().height)')
    check(min(sizes) >= least, f'targets at least {least} px: {min(sizes)}')
    pg.locator('#sessions-card').screenshot(path=SHOTS / f'{name}-{scheme}.png')
    pg.screenshot(path=SHOTS / f'{name}-{scheme}-view.png')
    for w in (320, 360, 390, 1440):
        pg.set_viewport_size({'width': w, 'height': 844}); frame()
        check(overflow() <= 0, f'{w}: no sideways page overflow {overflow()}')
        check(pg.locator('#tick-by > *, #tick-types label').evaluate_all('e => e.every(x => x.getBoundingClientRect().right <= document.getElementById("sessions-card").getBoundingClientRect().right)'), f'{w}: the row wraps')
    pg.set_viewport_size({'width': 390, 'height': 844}); frame()
    seen = pg.locator('.lap-table .lap-time, .lap-table td.compare button').evaluate_all('e => e.every(x => x.getBoundingClientRect().right <= x.closest(".scroll").getBoundingClientRect().right)')
    check(seen and pg.locator('.lap-table').first.evaluate('e => e.parentNode.scrollWidth > e.parentNode.clientWidth'), '390: time and compare show without scrolling; the table scrolls')

    # focus and the place scrolled to are kept
    scroll = lambda f: session(f).locator('.scroll').evaluate('e => e.scrollLeft')
    session('one').locator('.scroll').evaluate('e => { e.scrollLeft = 120; }')
    session('two').locator('.scroll').evaluate('e => { e.scrollLeft = 60; }')
    sticky = session('one').locator('tbody th').first.bounding_box()['x'] - session('one').locator('.scroll').bounding_box()['x']
    check(abs(sticky) < 2, 'the lap column stays as the rest scrolls')
    box = row(idof('one', 2)).locator('input')
    box.focus(); pg.keyboard.press('Space')
    check(not box.is_checked() and focused('data-lap') == idof('one', 2), 'unticked by keyboard, keeping the focus')
    check((scroll('one'), scroll('two')) == (120, 60), f'and each table stays where it was: {scroll("one")} {scroll("two")}')
    show(pg, 'traces'); in_settings(pg, 'check', '#unit-mph'); in_settings(pg, 'check', '#unit-kmh'); show(pg, 'sessions')
    check((scroll('one'), scroll('two')) == (120, 60), 'also when built again out of sight')
    box.focus(); pg.keyboard.press('Space')
    check(box.is_checked(), 'ticked again')
    more = session('one').locator('.more-flags').first
    more.focus(); pg.keyboard.press('Enter')
    check(focused('data-more') == idof('one', 5) and more.get_attribute('aria-expanded') == 'true', '+n keeps the focus')
    press(more)
    pg.set_viewport_size(dict(width=size[0], height=size[1])); frame()

    # a segment's name leads to it
    press(session('two').locator('thead button.go').first)
    check(pg.get_attribute('#tab-compare', 'aria-selected') == 'true' and value('#zoom') == 'seg:0' and focused('id') == 'tab-compare', 'a segment name opens Compare zoomed there')

    # comparing: a ticked lap with its session's best, and an unticked one with the best of all
    def compare(lap, label, best, guest):
        show(pg, 'traces'); pg.select_option('#zoom', 'seg:1')
        check(pg.locator('#lap-chips li').count() > 0, 'other laps on the traces')
        show(pg, 'sessions')
        cells = {r['id']: [c['v'] for c in r['cells']] for r in laps()}
        press(row(lap).get_by_role('button', name=re.compile(f'^Compare .* with the {label}, ')))
        check(pg.get_attribute('#tab-compare', 'aria-selected') == 'true' and focused('id') == 'tab-compare', f'{label}: Compare opens, with the focus')
        check((value('#lapA'), value('#lapB'), value('#zoom')) == (best, lap, 'all') and pg.locator('#lap-chips li').count() == 0, f'{label}: A is the best, B the lap, the whole lap, no others')
        pair = pg.eval_on_selector_all('#pair-segments tbody tr:not(.total)', 'e => e.map(r => [r.cells[1].textContent, r.cells[2].textContent])')
        check(pair == [list(x) for x in zip(cells[best][1:], cells[lap][1:])], f'{label}: the table’s times are those of the two laps side by side')
        ids = [i for v in stored().get('guests', {}).values() for i in v]
        check(ids == ([lap] if guest else []), f'{label}: guests {ids}')
        show(pg, 'sessions')
        check(not row(lap).locator('input').is_checked() if guest else row(lap).locator('input').is_checked(), f'{label}: the tick is as it was')
    lap = next(r['id'] for r in of('two')['rows'] if r['on'] and r['id'] != own['id'])
    compare(lap, 'session best', own['id'], False)
    compare(idof('one', 4), 'overall best', top['id'], True)
    show(pg, 'traces'); pick = value('#lapB'); show(pg, 'sessions')
    # a reference chosen in Settings stays
    ref = idof('one', 1)
    in_settings(pg, 'select_option', '#ref', ref)
    press(row(lap).get_by_role('button', name=re.compile('with the overall best')))
    check(value('#ref') == ref and value('#lapA') == top['id'], 'a pinned reference stays')
    in_settings(pg, 'select_option', '#ref', '')

    # the marks move with the ticks
    show(pg, 'sessions')
    press(row(top['id']).locator('input'))
    check(marks() is None and row(top['id']).locator('[class*=best-]').count() == 0, f'unticked, the best loses its marks and others take them: {marks()}')
    check(buttons() is None, f'and the buttons follow: {buttons()}')
    press(row(top['id']).locator('input'))
    # a session with nothing ticked
    for r in of('two')['rows']:
        if r['on']: press(row(r['id']).locator('input'))
    check(all(r['buttons'] == ['Overall best'] for r in of('two')['rows']) and marks() is None and buttons() is None, 'no session best, one button')

    # tick by type
    press(pg.locator('#tick-defaults'))
    start = ticked()
    check(pg.locator('#tick-defaults').is_disabled() and focused('data-type') == 'clean', 'defaults; the button is off and the focus on the first box')
    check(stored()['overrides'] == other, f'only the other group’s choices are left {stored()["overrides"]}')
    def expand():
        for b in pg.locator('.more-flags[aria-expanded=false]').all(): b.click()
    expand()
    order = ['reset', 'pit', 'stop', 'invalid', 'incident', 'wet', 'dry', 'slow']
    members = {'clean': [r['id'] for r in laps() if not r['flags']]}
    for f in order:
        ids = [r['id'] for r in laps() if f in r['flags']]
        if ids: members[f] = ids
    boxes = lambda: pg.eval_on_selector_all('#tick-types input', 'e => e.map(x => [x.dataset.type, x.indeterminate ? "some" : x.checked ? "all" : "none", x.getAttribute("aria-label"), x.parentNode.textContent])')
    def right():
        on = set(ticked())
        for kind, state, label, said in boxes():
            ids = members[kind]; n = len(on & set(ids)); word = 'Clean' if kind == 'clean' else kind
            if state != ('all' if n == len(ids) else 'some' if n else 'none') or label != f'{word}, {n} of {len(ids)} ticked' or said != f'{word}{len(ids)}': return f'{kind}: {state} {label} {said}'
        return None
    check([b[0] for b in boxes()] == list(members) and right() is None, f'a box for each type there is, with its count: {[b[3] for b in boxes()]} {right()}')
    check(pg.get_by_role('group', name='Tick by type').count() == 1, 'a named group')
    multi = next(r for r in laps() if len(r['flags']) > 1)
    check(all(multi['id'] in members[f] for f in multi['flags']), f'a lap with several flags counts under each: {multi["flags"]}')
    state = lambda k: next(b[1] for b in boxes() if b[0] == k)
    kind = lambda k: pg.locator(f'#tick-types input[data-type="{k}"]')
    check(state('clean') == 'all' and state('incident') == 'none', 'clean ticked, flagged not')
    press(row(members['clean'][0]).locator('input'))
    check(state('clean') == 'some' and right() is None, 'some of them')
    # every press builds once
    pg.evaluate("() => { window.built = 0; new MutationObserver((m) => { window.built += m.length; }).observe(document.getElementById('sessions'), { childList: true }); }")
    def once(what, act):
        pg.evaluate('window.built = 0'); act(); frame()
        check(pg.evaluate('window.built') == 1 and right() is None, f'{what}: built once {right()}')
    once('mixed', lambda: press(kind('clean')))
    check(state('clean') == 'all' and focused('data-type') == 'clean', 'mixed, a press ticks all, and keeps the focus')
    once('ticked', lambda: press(kind('clean')))
    check(state('clean') == 'none' and not set(ticked()) & set(members['clean']), 'ticked, a press unticks all, in every session')
    check(len({i.split('#')[0] for i in members['clean']}) == 3, 'they are over three sessions')
    once('unticked', lambda: press(kind('clean')))
    check(set(members['clean']) <= set(ticked()), 'unticked, a press ticks all')
    kind('incident').focus()
    once('keyboard', lambda: pg.keyboard.press('Space'))
    check(set(members['incident']) <= set(ticked()) and len({i.split('#')[0] for i in members['incident']}) == 2 and focused('data-type') == 'incident', 'by keyboard, across two sessions')
    check(state('pit') in ('all', 'some'), 'the other types of those laps follow')
    press(kind('wet'))
    check(set(members['wet']) <= set(ticked()), 'a lap in the other condition can be ticked')
    press(kind('stop'))
    chosen, held = ticked(), stored()['overrides']
    check(all(held[k] == other[k] for k in other) and len(held) == len(other) + 3, 'the other group is not touched')
    load(); show(pg, 'sessions'); expand()
    check(ticked() == chosen and right() is None and not pg.locator('#tick-defaults').is_disabled(), 'kept over a reload')
    pg.evaluate("() => { window.built = 0; new MutationObserver((m) => { window.built += m.length; }).observe(document.getElementById('sessions'), { childList: true }); }")
    pg.locator('#tick-defaults').focus()
    once('defaults', lambda: pg.keyboard.press('Enter'))
    check(ticked() == start and stored()['overrides'] == other, 'back to defaults, exactly; the other group keeps its choices')
    check(pg.locator('#tick-defaults').is_disabled() and focused('data-type') == 'clean', 'and the focus moves to the first box')

    # everything unticked, and back
    for k in members:
        if state(k) != 'none':
            press(kind(k))
            if state(k) != 'none': press(kind(k))
    check(ticked() == [] and all(b[1] == 'none' for b in boxes()), 'all unticked')
    head = of('one')['head']
    check(head == ['Lap', 'Time', 'Flags'] and pg.locator('td.compare, td[class*=best-]').count() == 0 and pg.locator('#best-key').is_hidden(), f'no segments, comparing or bests without ticks {head}')
    check(all(re.match(r'\d:\d\d\.\d{3}', r['time']) for r in laps()) and overflow() <= 0, 'lap times still')
    check(pg.locator('#nolaps').is_visible() and pg.locator('#tab-compare').is_hidden(), 'nothing to compare')
    check(pg.locator('#tick-by').is_visible(), 'the row is still there')
    press(kind('clean'))
    check(set(ticked()) == set(members['clean']) and pg.locator('td.compare').count() > 0 and marks() is None, 'and works from there')
    one = members['clean'][0]
    press(kind('clean')); press(row(one).locator('input'))
    check(ticked() == [one] and marks() is None and row(one).locator('td.compare').inner_text() == '—', 'one lap ticked by itself')

    pg.set_viewport_size(dict(width=size[0], height=size[1]))
    check(not errors, f'no console errors or warnings {errors}')
    ctx.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    opts = {}
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    browser = p.chromium.launch(**opts)
    for scheme in ('light', 'dark'):
        run(browser, work, 'desktop', (1440, 900), scheme)
        run(browser, work, 'phone', (390, 844), scheme)
    browser.close()
    shutil.rmtree(work)
    print('PASS screenshots in', SHOTS)

#!/usr/bin/env python3
"""The five quickest through a stretch in dist/lap-analysis.html, on a desktop and on a phone, using synthetic files only: the list
for a corner, a segment and a section, unticked laps as guests on the traces, and the Corners tab for a segment.
usage: python3 test/quickest.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, pick_group, remove_all

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-quickest-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
# Laps 1-3 and 7 of 'one' are clean and ticked. The quickest, 4, had an incident at 1700 m, and 5, the next quickest, one in the
# first bends; both start unticked. 6 all but stopped at 1500 m. 'two' is a later session with one more unticked lap, the quickest
FILES = {
    'one': dict(startDate=START, laps=7, pace=[.955, .96, .965, 1, .99, .95, .945], inc=[[3, 1700], [4, 500]], stop=[5, 1500]),
    'two': dict(startDate=START + 7200, laps=2, pace=[.94, 1.005], inc=[[1, 1300]]),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  o.mutate = (row, { lap, s, L }) => {
    const m = s - lap * L;
    row.PlayerCarMyIncidentCount = (o.inc || []).filter(([k, at]) => s >= k * L + at).length;
    if (o.stop && lap === o.stop[0] && m > o.stop[1] && m < o.stop[1] + 4) row.Speed = 4;
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""
PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(q.result || {}); }; }; })"""

def run(p, work, name, view):
    print(name)
    wide = name == 'desktop'
    opts = dict(timezone_id='UTC', color_scheme='light', **view)
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors = []
    ctx = p.chromium.launch_persistent_context(str(work / ('profile-' + name)), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
        if pg.locator('#batch-dismiss').is_visible(): pg.click('#batch-dismiss')
    press = lambda loc: loc.tap() if not wide else loc.click()
    text = lambda sel: ' '.join((pg.text_content(sel) or '').split())
    value = lambda sel: pg.eval_on_selector(sel, 'e => e.value')
    labels = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.textContent)')
    rows = lambda sel: [[c.strip() for c in r] for r in pg.eval_on_selector_all(sel + ' tbody tr', 'e => e.map(r => [...r.cells].map(c => c.textContent))')]
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    frame = lambda: pg.evaluate('() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))')
    stored = lambda: (settle(pg), pg.evaluate(PREFS))[1]
    guests = lambda: [i.split('#')[1] for ids in stored().get('guests', {}).values() for i in ids]
    names = lambda: pg.locator('#through-table .through-name').all_inner_texts()
    num = lambda n: int(n.split()[-1])
    # the list as {lap number: its row}; the lap's name, the reason if unticked, time, gap, lap time, min, exit
    def listed():
        return pg.eval_on_selector_all('#through-table tbody tr', """e => e.map(r => ({ name: r.querySelector('.through-name').textContent,
          why: (r.querySelector('.unticked') || {}).textContent || null, title: (r.querySelector('.unticked') || {}).title || '',
          time: r.cells[1].textContent, gap: r.cells[2].textContent, lap: r.cells[3].textContent, min: r.cells[4].textContent, exit: r.cells[5].textContent,
          h: r.offsetHeight }))""")
    def button(lap, which):
        label = {'A': 'Use {} as lap A', 'B': 'Use {} as lap B', '+': 'Add {} to the traces'}[which]
        return pg.get_by_role('button', name=label.format(lap), exact=True)
    pressed = lambda loc: loc.get_attribute('aria-pressed') == 'true'
    # every panel that a guest has no business changing
    def others():
        out = {s: text(s) for s in ('#usage', '#lead', '#subnote', '#segments-table', '#segments-note', '#sessions', '#stint-table', '#race-out', '#consist-lead', '#consist-segments', '#consist-corners', '#def-laps', '#def-conditions',
                                    '#corners-table', '#corner-best', '#corner-typical', '#corners-note', '#corner-unticked', '#slip-over', '#shift-summary')}
        out['ref'] = labels('#ref')
        return out
    same = lambda a, b: [k for k in a if a[k] != b[k]]

    load()
    add('one')
    show(pg, 'traces')
    check(pg.locator('#through').is_hidden() and pg.inner_text('#quickest').startswith('Add ') and 'here' not in pg.inner_text('#quickest'), f'no list for the whole lap: {pg.inner_text("#quickest")}')

    # a corner
    corners = pg.eval_on_selector_all('#zoom optgroup[label="Detected corners"] option', 'e => e.map(o => [o.value, o.textContent])')
    turn, label = corners[-1]
    pg.select_option('#zoom', turn)
    check(pg.locator('#through').is_visible() and pg.eval_on_selector('#through', 'e => e.open'), 'a list, open')
    got = listed()
    check(len(got) == 5, f'five at most: {[g["name"] for g in got]}')
    check(text('#through-title') == f'Quickest through {label} · {got[0]["name"]}, {got[0]["time"]} s', text('#through-title'))
    check([float(g['time']) for g in got] == sorted(float(g['time']) for g in got) and got[0]['gap'] == '0.000', 'quickest first')
    check(all(abs(float(g['time']) - float(got[0]['time']) - float(g['gap'])) < 0.0015 for g in got), 'gaps to the quickest there')
    by = {num(g['name']): g for g in got}
    check(re.fullmatch(r'unticked: incident at C\d', by[4]['why']), f'an unticked lap says why: {by[4]["why"]}')
    check(by[4]['why'] in by[4]['title'], 'in its title too')
    check(all(by[n]['why'] is None for n in by if n in (1, 2, 3, 7)), 'ticked laps carry no mark')
    check(re.fullmatch(r'\d:\d\d\.\d{3} · 1st', by[4]['lap']) and re.fullmatch(r'\d:\d\d\.\d{3} · 2nd', by[5]['lap']), f'lap time and place: {by[4]["lap"]} {by[5]["lap"]}')
    check('doesn’t tick it' in text('#through-note'), 'and what that means')
    # 6 is slow only where it all but stopped, and the list for another corner says where that was
    whys = []
    for corner, _ in corners:
        pg.select_option('#zoom', corner)
        whys += [g['why'] for g in listed() if num(g['name']) == 6]
    check(whys and all(re.fullmatch(r'unticked: stopped at C\d', w) for w in whys), f'and where a lap stopped: {whys}')
    pg.select_option('#zoom', turn)
    check(pg.evaluate("document.getElementById('section-strip').compareDocumentPosition(document.getElementById('through')) & 4") and pg.locator('#through').bounding_box()['y'] < pg.locator('#traces').bounding_box()['y'], 'above the traces')
    if wide: check(all(g['h'] <= 33 for g in got), f'32 px rows: {[g["h"] for g in got]}')

    # the same figures as the Corners tab and the A/B table, for ticked laps
    show(pg, 'corners')
    table = {num(r[0]): r for r in rows('#corners-table')}
    heads = pg.eval_on_selector('#corners-table thead tr', 'e => [...e.cells].map(c => c.textContent)')
    col = lambda n: next(i for i, h in enumerate(heads) if h.startswith(n))
    for n, g in by.items():
        if g['why'] is None and n in table:
            r = table[n]
            check([r[1].replace('best', ''), r[col('Min speed')], r[col('Exit speed')]] == [g['time'], g['min'], g['exit']], f'lap {n} as on the Corners tab: {g["time"]} {g["min"]} {g["exit"]}')
    quickest = got[0]
    check(text('#corner-unticked') == f'{quickest["name"]}, unticked, was quicker here: {quickest["time"]} s.', text('#corner-unticked'))
    press(pg.locator('#corner-unticked button'))
    check(pg.get_attribute('#tab-compare', 'aria-selected') == 'true' and value('#zoom') == turn, 'its name opens Compare zoomed there')

    # a segment and a section: laps that weren't clean there are left out
    seg = next(v for v in pg.eval_on_selector_all('#zoom option', 'e => e.map(o => o.value)') if v.startswith('seg:'))
    segs = pg.eval_on_selector_all('#zoom option', 'e => e.filter(o => o.value.startsWith("seg:")).map(o => o.value)')
    seen = {}
    for s in segs:
        pg.select_option('#zoom', s)
        seen[s] = listed()
    check(any(5 not in [num(g['name']) for g in l] for l in seen.values()) and any(5 in [num(g['name']) for g in l] for l in seen.values()), 'a lap is listed only where it was clean')
    index = int(seg[4:])
    pg.select_option('#zoom', seg)
    got = listed()
    segments = {num(r[0]): r for r in rows('#pair-segments') if r[0].startswith('lap')}
    show(pg, 'corners')
    check(value('#turn') == seg and text('#corners-title') == 'Segment ' + pg.eval_on_selector('#turn', 'e => e.options[e.selectedIndex].textContent'), text('#corners-title'))
    check(pg.eval_on_selector_all('#turn optgroup', 'e => e.map(g => g.label)') == ['Corners', 'Segments'], 'corners and segments to choose from')
    table = {num(r[0]): r for r in rows('#corners-table')}
    heads = pg.eval_on_selector('#corners-table thead tr', 'e => [...e.cells].map(c => c.textContent)')
    for g in got:
        if g['why'] is None:
            r = table[num(g['name'])]
            check([r[1].replace('best', ''), r[col('Min speed')], r[col('Exit speed')]] == [g['time'], g['min'], g['exit']], f'segment time as in the table: {g["time"]}')
    check(heads[1] == 'Segment time (s)' and text('#corner-best').startswith('Quickest through this segment: ') and text('#slip-title').count('lap by lap') == 1
          and 'segment' in text('#shift-title') and 'segment runs from' in text('#corners-note') and pg.locator('#rename-corners').is_hidden(), 'the same detail as for a section, in its words')
    check(re.fullmatch(r'Typical \d+\.\d\d s, spread \d+\.\d\d s over 4 laps\.', text('#corner-typical')), text('#corner-typical'))
    pg.screenshot(path=SHOTS / f'{name}-corners-segment.png', full_page=True)
    show(pg, 'segments')
    head = pg.eval_on_selector_all('#segments-table thead tr:last-child th', 'e => e.map(c => c.textContent)')
    row = rows('#segments-table')[index]
    ref = float(row[3])
    for g in got:
        if g['why'] is None: check(abs(ref + float(row[4 + head.index(f'Lap {num(g["name"])}')]) - float(g['time'])) < 0.006, f'and in Where the time is: lap {num(g["name"])}')
    show(pg, 'traces'); pg.click('#reset-zoom')
    show(pg, 'corners')
    check(value('#turn') == turn[5:] and text('#corners-title') == 'Corner by corner', 'the whole lap goes back to the corner')
    pg.select_option('#turn', seg)
    check(text('#corners-title').startswith('Segment '), 'choosing a segment there zooms to it')
    press(pg.locator('#turn-show'))
    check(value('#zoom') == seg, 'Show on traces keeps it')
    pg.select_option('#zoom', 'custom')
    check(listed()[0]['time'] == got[0]['time'] and text('#through-title').startswith('Quickest through this section · '), 'a section the size of a segment lists the same')
    show(pg, 'corners')
    check(text('#corner-unticked') == '' or 'unticked, was quicker here' in text('#corner-unticked'), 'the sentence for a section')
    show(pg, 'traces')
    # the list waits for the strip to be let go
    before = text('#through')
    pg.focus('#strip-end'); pg.keyboard.press('Shift+ArrowRight'); pg.keyboard.press('Shift+ArrowRight')
    check(text('#through') == before, 'not worked out again while the section is being moved')
    expect(pg.locator('#through-table tbody tr').first).not_to_contain_text(got[0]['time'])
    check(text('#through') != before, 'then it is')

    # nothing of this changes anything else: one guest as an extra, as B, as A
    pg.select_option('#zoom', turn); pg.click('#clear-laps')
    whole = lambda: (others(), value('#lapA'), value('#lapB'))
    before, a0, b0 = whole()
    got = listed(); q = next(g['name'] for g in got if g['why']); assert num(q) == 4
    plus = button(q, '+')
    press(plus)
    check(guests() == ['4'] and pressed(plus) and plus.inner_text() == 'C', f'added: its button is pressed and shows its letter: {plus.inner_text()}')
    check(pg.evaluate('document.activeElement.getAttribute("aria-label")') == f'Add {q} to the traces', 'and keeps the focus')
    check(q + ' · unticked' in text('#lap-chips'), text('#lap-chips'))
    check(any(o.endswith('· unticked') for o in labels('#lapA')) and any(o.endswith('· unticked') for o in labels('#lapB')), 'marked in the choices of A and B')
    check(pg.locator('.sf-plot path.series[data-lap="C"]').count() >= 4, 'drawn on the traces')
    check(same(before, others()) == [], f'nothing else changes with an extra: {same(before, others())}')
    check(listed()[0]['time'] == got[0]['time'] and pg.inner_text('#usage').startswith('4 of 7'), 'still unticked')
    pg.screenshot(path=SHOTS / f'{name}-guest.png', full_page=True)
    press(plus)
    check(guests() == [] and not pressed(plus) and not any('unticked' in o for o in labels('#lapA')), 'pressed again it is gone')

    press(button(q, 'B'))
    check(pressed(button(q, 'B')) and button(q, '+').is_disabled() and guests() == ['4'] and value('#lapB').endswith('#4'), 'as B')
    check(pg.evaluate('document.activeElement.getAttribute("aria-label")') == f'Use {q} as lap B', 'focus stays')
    now = others()
    check(same(before, now) == [], f'nothing else changes with a guest as B: {same(before, now)}')
    ab = rows('#pair-corners'); r = next(r for r in ab if r[0] == label)
    check(r[2] == got[0]['time'], f'in the A against B table: {r[:4]}')
    check(all('—' not in c for c in rows('#pair-segments')[0]), 'and the segment times')
    press(button(q, 'A'))
    check(pressed(button(q, 'A')) and value('#lapA').endswith('#4') and value('#lapB').endswith('#4'), 'as A')
    pg.select_option('#lapB', b0)
    check(same(before, others()) == [], f'the reference doesn’t follow a guest: {same(before, others())}')
    show(pg, 'segments')
    check(pg.eval_on_selector('#segments-note', 'e => e.textContent').startswith('Lap columns are seconds against the reference lap, ') and q not in text('#segments-note'), 'the reference is a ticked lap')
    show(pg, 'traces')
    check(pg.locator('#pair-corners tbody tr').count() == len(corners), 'every corner for a guest')

    # over a reload
    load(); show(pg, 'traces')
    check(value('#lapA').endswith('#4') and guests() == ['4'] and pg.eval_on_selector('#lapA', 'e => e.options[e.selectedIndex].textContent').endswith('· unticked'), 'kept over a reload')
    # it goes when it is on neither A, B nor an extra
    pg.select_option('#lapA', a0)
    check(guests() == [] and not any('unticked' in o for o in labels('#lapA')), 'gone once it is off the traces')
    # ticking it
    press(button(q, 'A')); show(pg, 'sessions')
    tick = pg.locator('.lap input[data-lap$="#4"]'); tick.check()
    check(guests() == [] and value('#lapA').endswith('#4') and not any('unticked' in o for o in labels('#lapA')), 'ticked, it is a lap like the others')
    tick.uncheck()
    check(guests() == [] and not value('#lapA').endswith('#4'), 'a lap only unticked is no guest: A moves off it')
    show(pg, 'traces')
    check(next(g for g in listed() if g['name'] == q)['why'] == 'unticked by you', 'and the list says who unticked it')

    # removal and undo, of another session's guest
    add('two'); show(pg, 'traces'); pg.select_option('#zoom', turn)
    # the quickest lap there is now the later session's
    other = listed()[0]['name']
    sid = lambda: [i for ids in stored().get('guests', {}).values() for i in ids]
    press(button(other, '+'))
    check(len(sid()) == 1 and pg.locator('#lap-chips li').count() == 1, f'a guest from the later session: {other}')
    gone = sid()[0].split('#')[0]
    show(pg, 'sessions')
    pg.locator(f'.session[data-session="{gone}"] button.remove').click()
    show(pg, 'traces')
    check(sid() == [] and pg.locator('#lap-chips li').count() == 0, 'its session removed, it goes')
    pg.click('#undo'); show(pg, 'traces')
    check(len(sid()) == 1 and sid()[0].startswith(gone) and pg.locator('#lap-chips li').count() == 1, 'and undo brings it back')

    # add 3 quickest here
    pg.click('#clear-laps'); pg.select_option('#zoom', turn)
    check(sid() == [] and pg.inner_text('#quickest') == 'Add 3 quickest here', pg.inner_text('#quickest'))
    want = [n for n in names() if not pressed(button(n, 'A')) and not pressed(button(n, 'B'))][:3]
    press(pg.locator('#quickest'))
    check([n for n in names() if pressed(button(n, '+'))] == want and pg.locator('#lap-chips li').count() == 3, f'the quickest in the list, guests included: {want}')
    check(len(sid()) >= 1 and pg.locator('#quickest').is_disabled(), 'and no room for more')
    free = [n for n in names() if not pressed(button(n, '+')) and not pressed(button(n, 'A')) and not pressed(button(n, 'B'))]
    check(all(button(n, '+').is_disabled() for n in free), '+ is off with no room')
    pg.click('#reset-zoom')
    check('here' not in pg.inner_text('#quickest'), 'as before for the whole lap')
    pg.click('#clear-laps')

    # choosing a corner or segment brings its three quickest
    extras = lambda: [t.split(' · unticked')[0] for t in pg.locator('#lap-chips .chip > span').all_inner_texts()]
    due = lambda: [n for n in names() if not pressed(button(n, 'A')) and not pressed(button(n, 'B'))][:3]
    unticked = lambda: sorted(t.split(' · unticked')[0] for t in pg.locator('#lap-chips .chip > span').all_inner_texts() if t.endswith(' · unticked'))
    zooms = [v for v in pg.eval_on_selector_all('#zoom option', 'e => e.map(o => o.value)') if v.startswith(('seg:', 'turn:'))]
    sets, with_guest = {}, []
    for z in zooms + [turn]:
        pg.focus('#zoom'); pg.select_option('#zoom', z)
        got, want = extras(), due()
        check(got == want and len(got) == 3, f'{z}: the three quickest, quickest first, not A or B: {got}')
        check(pg.evaluate('document.activeElement.id') == 'zoom', f'{z}: the focus stays on the choice')
        check(len(sid()) == len(unticked()), f'{z}: the unticked among them are guests, and no others: {unticked()} {sid()}')
        sets[z] = got; with_guest += unticked()
    check(with_guest, 'guests included')
    check(len({tuple(v) for z, v in sets.items() if z.startswith('turn:')}) > 1 and len({tuple(v) for z, v in sets.items() if z.startswith('seg:')}) > 1, f'another corner or segment, its own: {sets}')
    other = next(z for z in zooms if z.startswith('turn:') and sets[z] != sets[turn])
    # what was removed stays so until another is chosen
    press(pg.locator('#lap-chips button').first)
    left = extras()
    pg.select_option('#zoom', turn); pg.select_option('#lapB', value('#lapB'))
    check(len(left) == 2 and extras() == left, f'the same one again, or B, leaves them: {extras()}')
    pg.click('#clear-laps')
    pg.select_option('#zoom', turn); pg.select_option('#lapB', value('#lapB'))
    show(pg, 'corners'); show(pg, 'traces')
    check(extras() == [] and sid() == [], 'cleared, they stay off as all is drawn again')
    load(); show(pg, 'traces')
    check(value('#zoom') == turn and extras() == [], 'and over a reload')
    # only a corner or a segment does it
    pg.select_option('#zoom', other); pg.select_option('#zoom', turn)
    had = extras()
    check(had == sets[turn], 'back again')
    pg.select_option('#zoom', 'custom')
    check(value('#zoom') == 'range' and extras() == had, 'a custom section leaves them')
    pg.click('#reset-zoom')
    check(value('#zoom') == 'all' and extras() == had, 'so does the whole lap')
    # chosen while the traces are out of sight
    pg.select_option('#zoom', turn)
    show(pg, 'corners'); pg.focus('#turn'); pg.select_option('#turn', other[5:])
    check(pg.evaluate('document.activeElement.id') == 'turn', 'the focus stays there too')
    show(pg, 'traces')
    check(value('#zoom') == other and extras() == sets[other] == due(), f'chosen on the Corners tab, the right ones: {extras()}')
    pg.click('#clear-laps')

    # the keyboard
    pg.select_option('#zoom', turn); pg.click('#clear-laps')
    n = next(n for n in names() if not pressed(button(n, 'A')) and not pressed(button(n, 'B')))
    button(n, '+').focus(); pg.keyboard.press('Enter')
    check(pressed(button(n, '+')) and pg.evaluate('document.activeElement.getAttribute("aria-label")') == f'Add {n} to the traces', 'by keyboard, keeping the focus')
    pg.keyboard.press('Space')
    check(not pressed(button(n, '+')), 'and back')

    # closed is remembered
    pg.click('#through summary')
    check(stored()['throughOpen'] is False, 'closed')
    load(); show(pg, 'traces')
    check(not pg.eval_on_selector('#through', 'e => e.open') and text('#through-title').startswith('Quickest through '), 'closed over a reload, the quickest still named')
    pg.click('#through summary')

    if not wide:
        pg.select_option('#zoom', turn)
        check(not pg.locator('#through-table .through-min').first.is_visible(), 'speeds wait behind More columns')
        for w in (320, 360, 390):
            pg.set_viewport_size({'width': w, 'height': 844}); frame()
            for more in (False, True):
                if more: pg.click('#through .more-cols')
                inner = pg.eval_on_selector('#through .scroll', 'e => e.scrollWidth - e.clientWidth')
                check(overflow() <= 0 and inner <= 0, f'{w}{", all columns" if more else ""}: no sideways scroll {overflow()} {inner}')
                check(pg.locator('.through-use button').evaluate_all('b => b.every((e) => e.offsetWidth >= 40 && e.offsetHeight >= 40)'), f'{w}: buttons big enough to touch')
                check(pg.locator('#through-table .through-min').first.is_visible() == more, 'speeds as asked')
                pg.locator('#through').screenshot(path=SHOTS / f'{name}-list-{w}{"-all" if more else ""}.png')
            pg.click('#through .more-cols')
        pg.set_viewport_size(view['viewport']); frame()

    show(pg, 'traces'); pg.select_option('#zoom', turn); press(button(next(g['name'] for g in listed() if g['why']), '+'))
    check(sid() != [], 'a guest')
    remove_all(pg)
    check(not any(stored().get('guests', {}).values()), 'Remove all forgets guests')
    check(not errors, f'no console errors or warnings {errors}')
    ctx.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    run(p, work, 'desktop', dict(viewport={'width': 1440, 'height': 900}))
    run(p, work, 'phone', dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True))
    print('PASS screenshots in', SHOTS)

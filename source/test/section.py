#!/usr/bin/env python3
"""A section picked by hand in dist/lap-analysis.html, on a desktop and on a phone, using synthetic files only: picking it by the
list, by dragging a trace, by the handles of the strip with mouse, finger and keyboard, and the figures shown for it.
usage: python3 test/section.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, re, json, pathlib, tempfile, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, pick_group

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-section-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
FILES = {
    'one': dict(startDate=START, laps=4, pace=[1, .99, .98, .985], accel=True, slip=True, wiggle=1, lock=True),
    'car': dict(startDate=START + 7200, laps=3, pace=[.98, .99, .97], carPath='other', car='Other Car'),
    # no complete lap: two towed home, at 65% and 80% of the way round
    'cut': dict(startDate=START + 10800, laps=1, tow=[0, .65], carPath='cut', car='Cut Car'),
    'cut2': dict(startDate=START + 14400, laps=1, tow=[0, .8], pace=[.97], carPath='cut', car='Cut Car'),
}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
  o.offset = o.wiggle ? (at, lap) => 2 * Math.sin(at / 90 + lap) : 0;
  o.mutate = (row, { lap, s, L }) => {
    const m = s - lap * L;
    /* the left front locks on the way into the first bend */
    if (o.lock && m > 440 && m < 500 && row.Brake > 0.05) row.LFspeed *= 0.6;
    if (o.tow && s >= (o.tow[0] + o.tow[1]) * L) Object.assign(row, { LapDistPct: 0.03, OnPitRoad: 1, PlayerTrackSurface: 1 });
  };
  fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.chicane, o).buffer);
}"""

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
        # the summary goes by itself after a while, which on a slow run would shift the page in the middle of a drag
        if pg.locator('#batch-dismiss').is_visible(): pg.click('#batch-dismiss')
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    value = lambda sel: pg.eval_on_selector(sel, 'e => e.value')
    chosen = lambda sel: pg.eval_on_selector(sel, 'e => e.options[e.selectedIndex].textContent')
    labels = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.textContent)')
    options = lambda sel: pg.eval_on_selector(sel, 'e => [...e.options].map(o => o.value)')
    rows = lambda sel: [[c.strip() for c in r] for r in pg.eval_on_selector_all(sel + ' tbody tr', 'e => e.map(r => [...r.cells].map(c => c.textContent))')]
    heads = lambda sel: pg.eval_on_selector(sel + ' thead tr', 'e => [...e.cells].map(c => c.textContent)')
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    focused = lambda: pg.evaluate('document.activeElement.id')
    frame = lambda: pg.evaluate('() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))')
    box = lambda sel: pg.locator(sel).bounding_box()
    at = lambda part: int(pg.get_attribute('#strip-' + part, 'aria-valuenow'))
    ends = lambda: [at('start'), at('end')]
    entry = lambda: chosen('#zoom')
    def section():
        m = re.fullmatch(r'Section (\d+)–(\d+) m', entry())
        return m and [int(m[1]), int(m[2])]
    def group(car):
        pick_group(pg, next(v for v in options('#group') if car in v))
    centre = lambda sel: (lambda b: (b['x'] + b['width'] / 2, b['y'] + b['height'] / 2))(box(sel))
    # the strip in the middle of the window
    def into_view():
        pg.eval_on_selector('#section-strip', "e => e.scrollIntoView({ block: 'center' })"); frame()
    per_metre = lambda: box('#strip-bar')['width'] / length
    cdp = ctx.new_cdp_session(pg)
    def touch(kind, points):
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y} for x, y in points]})

    load()
    add('one', 'car')
    group('testcar')
    show(pg, 'traces')

    # the entry in the list
    check(labels('#zoom')[:2] == ['Whole lap', 'Custom section…'] and pg.locator('#section-strip').is_hidden(), f'{labels("#zoom")[:3]}')
    selected = value('#turn')
    pg.select_option('#zoom', 'turn:' + selected); corner_title = pg.text_content('.sf-plot')
    check(pg.locator('#section-strip').is_hidden(), 'no strip for a corner')
    pg.select_option('#zoom', 'all')
    pg.select_option('#zoom', 'custom')
    first = section()
    check(value('#zoom') == 'range' and first and first[1] - first[0] >= 30 and pg.locator('#section-strip').is_visible(), f'a section: {entry()}')
    check(pg.text_content('.sf-plot') == corner_title, 'from the whole lap, the selected corner’s stretch')
    check(ends() == first and labels('#zoom')[1] == entry(), f'the strip agrees {ends()}')
    length = int(pg.get_attribute('#strip-end', 'aria-valuemax'))
    for part, label in (('start', 'Start of section'), ('end', 'End of section')):
        h = pg.locator('#strip-' + part)
        check(h.get_attribute('role') == 'slider' and h.get_attribute('aria-label') == label and re.fullmatch(r'\d+ m, (before|after) C\d', h.get_attribute('aria-valuetext')), h.get_attribute('aria-valuetext'))
        b = h.bounding_box(); least = 24 if wide else 44
        check(b['width'] >= least and b['height'] >= least, f'{part} handle {b["width"]}x{b["height"]}')
    check(re.fullmatch(f'Custom section {first[0]}–{first[1]} m · {first[1] - first[0]} m · C\\d(, C\\d)*', text('.strip-text')), text('.strip-text'))
    check(box('#section-strip')['y'] < box('#traces')['y'], 'above the traces')

    # a segment's stretch is that segment's
    seg = pg.eval_on_selector('#zoom', 'e => [...e.options].find(o => o.value.startsWith("seg:")).value')
    index = int(seg[4:]) + 1
    pg.select_option('#zoom', seg)
    check(pg.locator('#section-strip').is_hidden(), 'no strip for a segment')
    pg.select_option('#zoom', 'custom')
    pair = rows('#pair-segments')
    check(pair[0][0] == 'Section' and pair[0][1:] == pair[index][1:] and pg.eval_on_selector('#pair-segments tbody tr', 'e => e.classList.contains("sf-ref")'), f'the segment’s times, first and highlighted: {pair[0]} {pair[index]}')
    corners = rows('#pair-corners')
    names = heads('#pair-corners')
    check(corners[0][0] == 'Section' and corners[0][1:4] == pair[0][1:], 'and in the corner table')
    column = lambda n: 4 + 2 * next(i for i, h in enumerate(names[2:]) if h.startswith(n))
    check(corners[0][column('Brake board'):column('Brake board') + 2] == ['—', '—'] and corners[0][column('Turn-in')] == '—' and corners[0][column('Entry speed')] != '—', 'with — for what only a corner has')

    # the corners tab
    show(pg, 'corners')
    sec = section_text = chosen('#turn')
    check(value('#turn') == 'section' and sec.startswith('Section ') and pg.eval_on_selector('#turn', 'e => e.options[e.selectedIndex].parentNode.label') == 'Picked on the traces', sec)
    head = heads('#corners-table')
    check(head == ['Lap', 'Section time (s)', 'Gap to best (s)', 'Lap time (s)', 'Brake point (m)', 'Peak brake (%)', 'Brake release (m)', 'Entry speed (km/h)', 'Min speed (km/h)', 'Exit speed (km/h)',
                   'Throttle pickup (m)', 'Full throttle (m)', 'Braking (s)', 'Coasting (s)', 'Grip used (%)', 'Peak lateral g'], f'{head}')
    check(text('#corner-best').startswith('Quickest through this section: '), text('#corner-best'))
    check(re.fullmatch(r'Typical \d+\.\d\d s, spread \d+\.\d\d s over 4 laps\.', text('#corner-typical')), text('#corner-typical'))
    table = rows('#corners-table')
    # the A/B row and this table say the same of lap A, the reference lap
    mine = pg.eval_on_selector('#corners-table tr.sf-ref', 'e => [...e.cells].map(c => c.textContent)')
    check(mine[1].replace('best', '') == pair[0][1], f'time as in the A row: {mine[1]} {pair[0][1]}')
    for n in ('Brake point', 'Peak brake', 'Brake release', 'Entry speed', 'Min speed', 'Throttle pickup', 'Full throttle', 'Exit speed', 'Grip used', 'Peak lateral g'):
        i = next(i for i, h in enumerate(head) if h.startswith(n))
        check(mine[i] == corners[0][column(n)], f'{n}: {mine[i]}')
    check([r[1].replace('best', '') for r in table] == sorted((r[1].replace('best', '') for r in table), key=float), 'quickest first')
    pg.check('#sort-lap')
    check([r[3] for r in rows('#corners-table')] == sorted((r[3] for r in table), key=float) and 'lap time' in text('#corners-note'), 'or by lap time')
    pg.check('#sort-corner')
    check(text('#corners-title') == 'Picked section' and 'section' in text('#corners-note') and 'heaviest braking' in text('#corners-note') and pg.locator('#rename-corners').is_hidden(), 'titles and notes say section')
    check(rows('#slip-over')[0][0] == 'Section' and text('#slip-title').startswith('Section ') and ', lap by lap · ' in text('#slip-title'), f'locks and slides: {rows("#slip-over")[0]}')
    check(text('#shift-title').startswith('Downshifts, section ') and not any(h.startswith('Board') for h in pg.eval_on_selector_all('#shift-table th[scope=col]', 'e => e.map(c => c.textContent)')), 'downshifts, without boards')
    check(overflow() <= 0, 'no sideways overflow')
    pg.screenshot(path=SHOTS / f'{name}-corners.png', full_page=True)
    pg.click('#turn-show')
    check(value('#zoom') == 'range' and chosen('#zoom') == sec, 'Show on traces keeps the section')
    show(pg, 'corners'); pg.select_option('#turn', selected)
    check(value('#turn') == selected and heads('#corners-table')[1] == 'Corner time (s)' and text('#corners-title') == 'Corner by corner' and pg.locator('#rename-corners').is_visible() and 'Section' not in ' '.join(labels('#turn')), 'choosing a corner goes to it')
    show(pg, 'traces')
    check(value('#zoom') == 'turn:' + selected and rows('#pair-segments')[0][0] != 'Section', 'and the section is gone')
    pg.select_option('#zoom', 'seg:0')
    check(value('#turn') == 'seg:0', 'the Corners tab shows the segment zoomed to')
    pg.select_option('#zoom', 'all'); chosen_turn = value('#turn')
    pg.select_option('#zoom', 'seg:0'); pg.select_option('#zoom', 'custom'); pg.select_option('#zoom', 'all')
    check(value('#turn') == chosen_turn, 'the selected corner is kept through a section')

    # the mouse drags across a trace
    plot = box('.sf-plot')
    if wide:
        pg.eval_on_selector('.sf-plot', "e => e.scrollIntoView({ block: 'start' })"); frame(); plot = box('.sf-plot'); y = plot['y'] + 120
        pg.mouse.move(plot['x'] + plot['width'] * .25, y); pg.mouse.down(); pg.mouse.move(plot['x'] + plot['width'] * .45, y, steps=5); pg.mouse.up()
        check(value('#zoom') == 'range' and pg.locator('#section-strip').is_visible() and ends() == section(), f'a drag on a trace: {entry()}')
    else:
        pg.select_option('#zoom', 'custom')

    # the handles, with the mouse
    def fit(a, b):
        """Puts the section there by the keyboard."""
        pg.focus('#strip-start'); pg.keyboard.press('Home'); pg.focus('#strip-end'); pg.keyboard.press('End')
        pg.keyboard.press('Home')
        for _ in range((b - 30) // 25): pg.keyboard.press('PageUp')
        for _ in range((b - 30) % 25): pg.keyboard.press('ArrowRight')
        pg.focus('#strip-start')
        for _ in range(a // 25): pg.keyboard.press('PageUp')
        for _ in range(a % 25): pg.keyboard.press('ArrowRight')
        expect(pg.locator('#zoom option:checked')).to_have_text(f'Section {a}–{b} m')
    fit(400, 800)
    check(ends() == [400, 800] and focused() == 'strip-start', 'the keyboard puts it anywhere, and the focus stays')

    # the keyboard
    pg.focus('#strip-end')
    for key, want in (('ArrowRight', 801), ('ArrowLeft', 800), ('ArrowUp', 801), ('ArrowDown', 800), ('Shift+ArrowRight', 825), ('Shift+ArrowLeft', 800), ('PageUp', 825), ('PageDown', 800),
                      ('End', length), ('Home', 430)):
        pg.keyboard.press(key)
        check(at('end') == want, f'{key}: {at("end")}')
    expect(pg.locator('#zoom option:checked')).to_have_text('Section 400–430 m')
    check(focused() == 'strip-end' and pg.get_attribute('#strip-end', 'aria-valuemin') == '430', 'zoomed after a moment, focus still on the handle')
    before = pg.text_content('.sf-plot')
    pg.keyboard.press('Shift+ArrowRight'); pg.keyboard.press('Shift+ArrowRight')
    check(at('end') == 480 and entry() == 'Section 400–430 m' and pg.text_content('.sf-plot') == before, 'only the strip moves while keys are coming')
    expect(pg.locator('#zoom option:checked')).to_have_text('Section 400–480 m')
    check(focused() == 'strip-end' and pg.text_content('.sf-plot') != before, 'then the traces follow')
    pg.focus('#strip-start'); pg.keyboard.press('End')
    expect(pg.locator('#zoom option:checked')).to_have_text('Section 450–480 m')
    check(at('start') == 450 and focused() == 'strip-start', 'End stops 30 m short of the other end')
    # two handles at their closest are both there to be taken
    into_view()
    for part in ('start', 'end'):
        x, y = centre('#strip-' + part)
        check(pg.evaluate('([x, y]) => document.elementFromPoint(x, y).id', [x, y]) == 'strip-' + part, f'{part} can be reached at 30 m')
    check(box('#strip-start')['x'] + box('#strip-start')['width'] <= box('#strip-end')['x'], 'they don’t overlap')

    # by mouse and by finger
    fit(300, 900)
    def drag_mouse(sel, metres):
        into_view()
        x, y = centre(sel); old = pg.text_content('.sf-plot')
        pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + metres * per_metre(), y, steps=6); frame()
        held = (ends(), pg.text_content('.sf-plot') == old)
        pg.mouse.up(); frame()
        return held
    def drag_touch(sel, metres):
        into_view()
        x, y = centre(sel); old = pg.text_content('.sf-plot'); top = pg.evaluate('scrollY')
        touch('touchStart', [(x, y)])
        for i in range(1, 7): touch('touchMove', [(x + metres * per_metre() * i / 6, y + 3 * i)]); pg.wait_for_timeout(16)
        frame(); held = (ends(), pg.text_content('.sf-plot') == old)
        touch('touchEnd', []); pg.wait_for_timeout(100); frame()
        check(pg.evaluate('scrollY') == top, 'the page stays put under a finger on the strip’s section')
        return held
    close = lambda got, want: all(abs(g - w) <= 12 for g, w in zip(got, want))
    for how, drag in [('mouse', drag_mouse)] + ([] if wide else [('finger', drag_touch)]):
        fit(300, 900)
        held, unchanged = drag('#strip-end', 300)
        check(close(ends(), [300, 1200]) and held == ends() and unchanged and section() == ends() and focused() == 'strip-end', f'{how}: the end, zoomed on letting go {ends()}')
        held, unchanged = drag('#strip-start', 200)
        check(close(ends(), [500, 1200]) and unchanged and section() == ends(), f'{how}: the start {ends()}')
        a, b = ends()
        held, unchanged = drag('#strip-fill', -200)
        check(close(ends(), [a - 200, b - 200]) and at('end') - at('start') == b - a and unchanged and section() == ends(), f'{how}: the whole section {ends()}')
        drag('#strip-fill', -5000)
        check(at('start') == 0 and at('end') == b - a, f'{how}: stops at the start of the lap')
        drag('#strip-fill', 50000)
        check(at('end') == length and at('start') == length - (b - a), f'{how}: and at its end')
        drag('#strip-start', 5000)
        check(at('end') - at('start') == 30, f'{how}: never shorter than 30 m')
    # handles at the ends of the lap stay inside the page
    for a, b in ((0, 30), (length - 30, length)):
        fit(a, b); into_view()
        inside = all(box('#strip-' + s)['x'] >= 0 and box('#strip-' + s)['x'] + box('#strip-' + s)['width'] <= pg.viewport_size['width'] for s in ('start', 'end'))
        check(inside and overflow() <= 0, f'{a}–{b}: both handles in the window')
        pg.screenshot(path=SHOTS / f'{name}-strip-{a}.png')
    if not wide:
        fit(600, 700); into_view()
        bar = box('#strip-bar'); top = pg.evaluate('scrollY')
        def gesture(x, y):
            touch('touchStart', [(x, y)])
            for i in range(1, 11): touch('touchMove', [(x, y - 20 * i)]); pg.wait_for_timeout(20)
            touch('touchEnd', []); pg.wait_for_timeout(400); frame()
        gesture(bar['x'] + bar['width'] * .85, bar['y'] + bar['height'] / 2)
        check(pg.evaluate('scrollY') > top + 50 and ends() == [600, 700], f'a swipe from the strip away from the handles scrolls the page: {top} {pg.evaluate("scrollY")}')
        into_view(); top = pg.evaluate('scrollY')
        gesture(*centre('#strip-fill'))
        check(pg.evaluate('scrollY') == top, 'one from the section does not')
        for w in (320, 390):
            pg.set_viewport_size({'width': w, 'height': 844}); frame()
            check(overflow() <= 0, f'{w}: no sideways overflow')
        pg.set_viewport_size(view['viewport']); frame()
    pg.click('#reset-zoom')
    check(value('#zoom') == 'all' and pg.locator('#section-strip').is_hidden() and labels('#zoom')[1] == 'Custom section…', 'Reset zoom goes back to the whole lap')

    # buttons for a finger, which can't place an end to the metre
    steps = pg.locator('.strip-steps')
    pg.select_option('#zoom', 'custom')
    check(steps.is_visible() != wide, 'step buttons on touch only')
    if not wide:
        fit(350, 650)
        for name, n in (('Start 5 m later', 3), ('End 5 m earlier', 2)):
            for _ in range(n): pg.get_by_role('button', name=name, exact=True).tap()
        pg.wait_for_timeout(400); frame()
        check(section() == [365, 640] and ends() == [365, 640], f'steps of 5 m: {entry()}')
        check(pg.locator('.strip-steps button').evaluate_all('b => b.every((e) => e.offsetHeight >= 40)') and pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0, 'big enough, and no sideways scroll')
    pg.select_option('#zoom', 'all')

    # kept over a reload and another group
    pg.select_option('#zoom', 'custom'); fit(350, 650)
    load(); show(pg, 'traces')
    check(section() == [350, 650] and ends() == [350, 650], f'over a reload: {entry()}')
    group('other')
    check(value('#zoom') == 'all' and pg.locator('#section-strip').is_hidden(), 'another car has none')
    group('testcar')
    check(section() == [350, 650], 'and coming back finds it')

    # incomplete laps only
    add('cut', 'cut2'); group('cut'); show(pg, 'traces')
    check(labels('#zoom') == ['Whole lap', 'Custom section…'], f'{labels("#zoom")}')
    pg.select_option('#zoom', 'custom')
    check(section() and pg.locator('#section-strip').is_visible() and pg.locator('#tab-corners').is_hidden(), f'picked: {entry()}')
    middle = rows('#pair-segments')
    check(len(middle) == 1 and middle[0][0] == 'Section' and '—' not in middle[0] and pg.locator('#pair-corners-wrap').is_hidden(), f'both laps cover the middle fifth: {middle}')
    check('·' in text('.strip-text') and 'corner' not in text('.strip-text'), text('.strip-text'))
    pg.focus('#strip-end'); pg.keyboard.press('End')
    expect(pg.locator('#pair-segments-wrap')).to_be_hidden()
    check(focused() == 'strip-end', 'past what a lap covers there is no row for it')

    check(not errors, f'no console errors or warnings {errors}')
    ctx.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES)], check=True)
    run(p, work, 'desktop', dict(viewport={'width': 1440, 'height': 900}))
    run(p, work, 'phone', dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True))
    print('PASS screenshots in', SHOTS)

#!/usr/bin/env python3
"""Laps played beside a video in dist/lap-analysis.html, on a desktop and on a phone, using synthetic files only: choosing and
lining up a video, both videos after a seek in each way of comparing, playing with the traces, and what is kept.
usage: python3 test/video.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)

fixtures/clock.webm is 150 s of ffmpeg's test picture, small and slow, with a key frame every second, made with
  ffmpeg -f lavfi -i testsrc=size=80x44:rate=2:duration=150 -c:v libvpx -b:v 4k -qmin 30 -qmax 63 -g 2 -keyint_min 2
         -auto-alt-ref 0 -deadline best -pix_fmt yuv420p clock.webm
It is in the repository because the machines that run the tests have no ffmpeg."""
import os, re, json, time, pathlib, tempfile, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, pick_group, pick_lap

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
CLIP = APP / 'test' / 'fixtures' / 'clock.webm'
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-video-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

START = 1772359200
FILES = {'one': dict(startDate=START, laps=3, pace=[1, .97, .985]), 'other': dict(startDate=START + 7200, laps=2, carPath='other', car='Other Car')}
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]), { parse } = require(process.argv[4]);
(async () => {
  const clocks = {};
  for (const [n, o] of Object.entries(JSON.parse(process.argv[3]))) {
    const made = makeIbt(TRACKS.chicane, o).buffer;
    fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, made);
    clocks[n] = (await parse(new Blob([made]))).laps.map((l) => l.clock);
  }
  console.log(JSON.stringify(clocks));
})();"""
# the video is taken to have started this long before the recording's clock read 100
OFFSET = -95

def run(p, work, clocks, name, view, scheme='light'):
    print(name)
    wide = name != 'phone'
    opts = dict(timezone_id='UTC', color_scheme=scheme, **view)
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors = []
    ctx = p.chromium.launch_persistent_context(str(work / ('profile-' + name)), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    clock = clocks['one']

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
        expect(pg.locator('.job.done')).to_have_count(len(names), timeout=30000)
        if pg.locator('#batch-dismiss').is_visible(): pg.click('#batch-dismiss')
    text = lambda sel: ' '.join(pg.inner_text(sel).split())
    pane = lambda k: pg.locator('.video-pane').nth(k)
    note = lambda k: ' '.join(pane(k).locator('.video-note').inner_text().split()) if pane(k).locator('.video-note').is_visible() else ''
    button = lambda k, label: pane(k).get_by_role('button', name=label, exact=True)
    press = lambda loc: loc.click() if wide else loc.tap()
    # wait_for_function builds its check from a string, which the page's content policy forbids
    def until(expression, timeout=30):
        end = time.time() + timeout
        while not pg.evaluate(expression):
            if time.time() > end: raise AssertionError('never: ' + expression)
            pg.wait_for_timeout(40)
    frame = lambda: pg.evaluate('() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))')
    def settled():
        frame()
        until("[...document.querySelectorAll('.video-pane video')].every((v) => !v.getAttribute('src') || (v.readyState >= 2 && !v.seeking))")
        frame()
    times = lambda: (settled(), pg.eval_on_selector_all('.video-pane video', 'v => v.map((x) => x.currentTime)'))[1]
    sources = lambda: pg.eval_on_selector_all('.video-pane video', 'v => v.map((x) => x.getAttribute("src"))')
    def choose(k, path=CLIP):
        pane(k).locator('input[type=file]').set_input_files(str(path))
    def seek(k, t):
        settled()
        pg.eval_on_selector_all('.video-pane video', '(v, [k, t]) => { v[k].currentTime = t; }', [k, t])
        settled()
    def scrub(share):
        pg.eval_on_selector('#video-scrub', '(e, share) => { e.value = share * e.max; e.dispatchEvent(new Event("input", { bubbles: true })); }', share)
        settled()
    length = lambda: float(pg.eval_on_selector('#video-scrub', 'e => e.max'))
    cross = lambda: pg.eval_on_selector('.sf-plot line.cross', 'e => (e.style.display === "none" ? null : +e.getAttribute("x1"))')
    cross_b = lambda: pg.eval_on_selector('.sf-plot line.cross-b', 'e => (e.style.display === "none" ? null : +e.getAttribute("x1"))')
    playing = lambda: pg.inner_text('#video-play') == 'Pause'
    overflow = lambda: pg.evaluate('document.documentElement.scrollWidth - innerWidth')
    near = lambda a, b, within=0.1: abs(a - b) <= within
    def plot_point(share):
        pg.eval_on_selector('.sf-plot', 'e => e.scrollIntoView({ block: "start" })'); pg.evaluate('window.scrollBy(0, -140)'); frame()
        b = pg.locator('.sf-plot').bounding_box()
        return b['x'] + 38 + (b['width'] - 46) * share, b['y'] + 90
    def touch_plot(share):
        x, y = plot_point(share)
        if wide: pg.mouse.click(x, y)
        else: pg.touchscreen.tap(x, y)
        settled()

    load()
    add('one', 'other')
    pick_group(pg, next(v for v in pg.eval_on_selector('#group', 'e => [...e.options].map(o => o.value)') if 'testcar' in v))
    show(pg, 'traces')
    pick_lap(pg, '#lapA', 'lap 1'); pick_lap(pg, '#lapB', 'lap 2')

    # closed until opened, and nothing is any different while it is
    check(not pg.eval_on_selector('#videos', 'e => e.open') and pg.locator('#video-stage').is_hidden() and text('#videos summary') == 'Play laps and videos', 'closed to begin with')
    if wide:
        x, y = plot_point(0.5); pg.mouse.move(x, y)
        check(cross() is not None and cross_b() is None, 'pointing reads the laps')
        pg.mouse.move(5, 5)
        check(cross() is None, 'and leaving lets go')
    press(pg.locator('#videos summary'))
    expect(pane(0).locator('.video-name')).to_contain_text('lap 1')
    check(pane(0).locator('b').inner_text() == 'Lap A' and 'lap 1' in pane(0).locator('.video-name').inner_text() and 'lap 2' in pane(1).locator('.video-name').inner_text(), 'a pane each for A and B, named')
    check(note(0) == 'Choose a video of this session to see it beside the traces.' and pane(0).locator('video').is_hidden() and button(0, 'Line up the video for lap A').is_hidden(), note(0))
    a, b = pane(0).bounding_box(), pane(1).bounding_box()
    check((a['y'] == b['y'] and b['x'] > a['x']) if wide else (b['y'] > a['y'] + a['height'] - 1 and a['x'] == b['x']), 'side by side when wide, else one over the other')

    # the clock alone moves the reading, with no video
    press(pg.locator('#video-play'))
    until("+document.querySelector('#video-scrub').value > 0.4")
    check(playing() and cross() is not None, 'plays without a video')
    press(pg.locator('#video-play'))

    # choose and line up: a new file asks to be lined up
    choose(0)
    settled()
    v = pane(0).locator('video')
    check(v.evaluate('v => v.controls && v.muted && v.playsInline && v.src.startsWith("blob:")') and button(0, 'Crosses the line here').is_visible(), 'a new file opens alignment, with its own controls')
    check(button(0, 'Is at the crosshair here').is_visible() and pane(0).get_by_role('button', name='Later 0.1 s').is_hidden(), 'no fine adjustment before it is lined up')
    seek(0, 20)
    for label, to in (('+1 s', 21), ('+1/30 s', 21 + 1 / 30), ('−1/30 s', 21), ('−1 s', 20)):
        press(button(0, label)); settled()
        check(near(v.evaluate('v => v.currentTime'), to, 0.002), f'step {label}')
    seek(0, clock[0] + OFFSET)
    press(button(0, 'Crosses the line here'))
    check('also covers the other laps of this session' in text('.video-pane[data-lap=A] .video-done') and pane(0).get_by_role('button', name='Later 0.1 s').is_visible(), 'lined up')
    press(button(0, 'Done'))
    settled()
    check(not v.evaluate('v => v.controls') and sources()[0] == sources()[1] and sources()[0], 'one file serves both laps')
    check(note(0) == '' and note(1) == '', f'{note(0)} {note(1)}')

    # a segment: both videos at its start, as the table of segment times has it
    segments = pg.eval_on_selector('#zoom', 'e => [...e.options].filter(o => o.value.startsWith("seg:")).map(o => o.value)')
    index = 1
    pg.select_option('#zoom', segments[index])
    settled()
    rows = pg.eval_on_selector_all('#pair-segments tbody tr', 'e => e.map(r => [...r.cells].map(c => c.textContent))')
    seg_a, seg_b = (float(rows[index][c]) for c in (1, 2))
    before_a, before_b = (sum(float(r[c]) for r in rows[:index]) for c in (1, 2))
    start_a, start_b = clock[0] + OFFSET + before_a, clock[1] + OFFSET + before_b
    check(seg_b > seg_a + 0.1 and before_a > 1, f'segment {rows[index][0]}: {seg_a} and {seg_b}')
    t = times()
    check(not playing() and near(t[0], start_a) and near(t[1], start_b), f'paused at the start: {t} for {start_a:.2f} {start_b:.2f}')
    check(near(length(), seg_a), f'level on track it lasts as long as A takes: {length()}')
    scrub(1); t = times()
    check(near(t[0], start_a + seg_a) and near(t[1], start_b + seg_b), f'level on track, both at the end: {t}')
    check(re.search(r'B is \d+\.\d\d s behind A here$', text('#video-status')) and cross_b() is None, text('#video-status'))
    scrub(0.5); t = times()
    check(start_a < t[0] < start_a + seg_a and start_b < t[1] < start_b + seg_b, f'half way: {t}')

    # playing level on track: each video is where its lap was at A's place, and not simply as far on as the clock. At the lowest
    # speed with B standing still beside A, the rate would be under what a browser takes
    scrub(0)
    pg.select_option('#video-speed', '0.25')
    pg.evaluate("() => { window.rateAt = Sync.positions; Sync.positions = (...a) => Object.assign(rateAt(...a), { rateB: 0.2 }); }")
    press(pg.locator('#video-play'))
    until("+document.querySelector('#video-scrub').value > 0.3")
    check(playing(), 'the lowest rate does not stop it')
    pg.evaluate("() => { Sync.positions = window.rateAt; }")
    pg.select_option('#video-speed', '1')
    until("+document.querySelector('#video-scrub').value > 1.5")
    live = pg.evaluate("() => ({ at: +document.querySelector('#video-scrub').value, t: [...document.querySelectorAll('.video-pane video')].map((x) => x.currentTime) })")
    press(pg.locator('#video-play'))
    scrub(live['at'] / length()); t = times()
    check(near(live['t'][0], t[0], 0.25) and near(live['t'][1], t[1], 0.25), f'level on track while playing: {live} for {t}')

    pg.select_option('#video-mode', 'time')
    scrub(0); t = times()
    check(near(t[0], start_a) and near(t[1], start_b), f'by time, together at the start of the segment: {t}')
    check(text('#video-status') == 'A 0.00 s · B 0.00 s · B is level with A', text('#video-status'))
    check(near(length(), seg_b), f'until the slower lap gets there: {length()}')
    scrub(0.5); t = times()
    check(near(t[0], start_a + seg_b / 2) and near(t[1], start_b + seg_b / 2), f'both run in real time: {t}')
    check(re.search(r'B is \d+\.\d\d s and \d+ m behind A$', text('#video-status')) and cross_b() is not None and cross_b() < cross(), text('#video-status'))
    dot = pg.eval_on_selector('.map-dot-b', 'e => e.style.display !== "none"')
    check(dot, 'and B has a dot of its own on the map')
    scrub(1); t = times()
    gap = float(re.search(r'B is (\d+\.\d\d) s behind A', text('#video-status'))[1])
    check(near(t[0], start_a + seg_b) and near(t[1], start_b + seg_b) and near(gap, seg_b - seg_a, 0.03), f'at the end the gap is the difference of the segment times: {gap} for {seg_b - seg_a:.3f}')
    if wide: pg.set_viewport_size({'width': 1200, 'height': 900})
    else: pg.set_viewport_size({'width': 360, 'height': 740})
    pg.wait_for_timeout(200); settled()
    check(cross_b() is not None and cross() is not None, 'the second line survives the traces being drawn again')
    pg.set_viewport_size(view['viewport']); pg.wait_for_timeout(200); settled()

    # playing: the reading moves, the videos keep step, a passing pointer doesn't take it
    scrub(0)
    pg.select_option('#video-speed', '0.5')
    press(pg.locator('#video-play'))
    until("+document.querySelector('#video-scrub').value > 0.5")
    first = cross()
    if wide:
        x, y = plot_point(0.95); pg.mouse.move(x, y)
    until("+document.querySelector('#video-scrub').value > 1.5")
    live = pg.evaluate("""() => { const v = [...document.querySelectorAll('.video-pane video')];
      return { at: +document.querySelector('#video-scrub').value, t: v.map((x) => x.currentTime), paused: v.map((x) => x.paused), muted: v.map((x) => x.muted) }; }""")
    check(playing() and cross() > first and live['paused'] == [False, False] and live['muted'] == [True, True], f'playing: {live}')
    check(all(near(live['t'][k] - s, live['at'], 0.25) for k, s in enumerate((start_a, start_b))), f'the videos keep step with the clock: {live}')
    if wide:
        x, y = plot_point(0.95); pg.mouse.move(x + 1, y); frame()
        check(cross() < plot_point(0.9)[0] - pg.locator('.sf-plot').bounding_box()['x'], 'pointing does not move it')
    for value, muted in (('A', [False, True]), ('B', [True, False]), ('', [True, True])):
        pg.select_option('#video-sound', value)
        check(pg.eval_on_selector_all('.video-pane video', 'v => v.map((x) => x.muted)') == muted, f'sound {value or "off"}')
    press(pg.locator('#video-play'))
    t = times()
    check(not playing() and pg.eval_on_selector_all('.video-pane video', 'v => v.every((x) => x.paused)'), 'paused')
    at = float(pg.eval_on_selector('#video-scrub', 'e => e.value'))
    check(near(t[0], start_a + at, 0.05) and near(t[1], start_b + at, 0.05) and cross() is not None, f'exactly where the clock stopped: {t}')
    held = cross()
    if wide:
        check(pg.get_by_role('button', name='Unlock').is_visible(), 'the reading is left held')
        x, y = plot_point(0.9); pg.mouse.move(x, y); frame()
        check(cross() == held and times() == t, 'pointing moves neither')

    # a click or an arrow key takes the videos there
    touch_plot(0.85)
    clicked = times()
    check(clicked != t and clicked[0] > t[0] - seg_b and near(clicked[0] - start_a, clicked[1] - start_b, 0.05), f'a click: {clicked}')
    if wide:
        pg.keyboard.press('Escape')
        x, y = plot_point(0.8); pg.mouse.move(x, y); frame()
        check(cross() is not None and times() == clicked, 'pointing after it leaves the videos alone')
        pg.focus('.sf-plot')
        pg.keyboard.press('Shift+ArrowLeft'); moved = times()
        check(moved[0] < clicked[0] - 0.05 or moved[0] > clicked[0] + 0.05, f'an arrow key: {moved}')
    else:
        touch_plot(0.95)
        check(times()[0] > clicked[0], 'and another tap')
    scrub(0.5)

    # stop at the end, and Repeat
    pg.select_option('#video-speed', '2')
    scrub(0.8)
    press(pg.locator('#video-play'))
    until("document.querySelector('#video-play').textContent === 'Play'")
    t = times()
    check(near(float(pg.eval_on_selector('#video-scrub', 'e => e.value')), seg_b, 0.02) and near(t[0], start_a + seg_b) and near(t[1], start_b + seg_b), f'stops on the last frame: {t}')
    press(pg.locator('#video-play'))
    until(f"+document.querySelector('#video-scrub').value < {seg_b / 2}")
    check(playing(), 'Play again starts over')
    press(pg.locator('#video-play'))
    pg.check('#video-repeat')
    scrub(0.9)
    press(pg.locator('#video-play'))
    until(f"+document.querySelector('#video-scrub').value < {seg_b / 2}")
    check(playing(), 'repeats')
    pg.uncheck('#video-repeat')
    press(pg.locator('#video-start'))
    check(float(pg.eval_on_selector('#video-scrub', 'e => e.value')) < 1, 'back to start')

    # what pauses it
    def play():
        if not playing():
            scrub(0); press(pg.locator('#video-play'))
        check(playing(), 'playing')
    pg.select_option('#video-speed', '0.25')
    play(); press(pg.locator('#tab-laps')); press(pg.locator('#tab-compare'))
    check(not playing() and pg.eval_on_selector_all('.video-pane video', 'v => v.every((x) => x.paused)'), 'leaving the tab pauses')
    play(); press(pg.locator('#videos summary')); frame()
    check(pg.eval_on_selector_all('.video-pane video', 'v => v.every((x) => x.paused)') and pg.locator('.sf-plot line.cross-b').evaluate('e => e.style.display') == 'none', 'closing pauses')
    press(pg.locator('#videos summary'))
    check(not playing(), 'and stays paused')
    play()
    pg.evaluate("() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.hidden; }")
    check(not playing(), 'hiding the page pauses')
    play(); pick_lap(pg, '#lapB', 'lap 3'); settled()
    check(not playing() and 'lap 3' in pane(1).locator('.video-name').inner_text() and near(times()[1] - clock[2] - OFFSET, times()[0] - clock[0] - OFFSET, 0.6), 'another lap: to the start, paused')
    pick_lap(pg, '#lapB', 'lap 2'); settled()
    play(); pg.select_option('#zoom', segments[0]); settled()
    t = times()
    check(not playing() and near(t[0], clock[0] + OFFSET) and near(t[1], clock[1] + OFFSET), f'another stretch: to its start, paused: {t}')
    pg.select_option('#zoom', segments[index]); settled()
    pg.select_option('#video-speed', '1')

    # fine adjustment, and lining up from the crosshair
    t = times()
    press(button(0, 'Line up the video for lap A'))
    check(button(0, 'Line up the video for lap A').get_attribute('aria-expanded') == 'true', 'line up again')
    press(pane(0).get_by_role('button', name='Later 0.1 s'))
    moved = times()
    check(near(moved[0], t[0] + 0.1, 0.002) and near(moved[1], t[1] + 0.1, 0.002), f'both pictures at once: {moved}')
    press(pane(0).get_by_role('button', name='Earlier 0.02 s'))
    check(near(times()[1], t[1] + 0.08, 0.002), 'by 0.02 s')
    press(pane(0).get_by_role('button', name='Earlier 0.1 s')); press(pane(0).get_by_role('button', name='Later 0.02 s'))
    press(button(0, 'Done'))
    t = times()
    touch_plot(0.75)
    if not wide: press(pg.get_by_role('button', name='Lock', exact=True))
    clicked = times()
    press(button(0, 'Line up the video for lap A'))
    check(button(0, 'Is at the crosshair here').is_enabled(), 'a held reading can be used')
    seek(0, clicked[0] + 1)
    press(button(0, 'Is at the crosshair here'))
    press(button(0, 'Done'))
    after = times()
    check(near(after[1], clicked[1] + 1, 0.05) and near(after[0], clicked[0] + 1, 0.05), f'lined up by the crosshair: {clicked} then {after}')
    pg.keyboard.press('Escape')
    if not wide and pg.get_by_role('button', name='Unlock').is_visible(): press(pg.get_by_role('button', name='Unlock'))
    press(button(0, 'Line up the video for lap A'))
    check(button(0, 'Is at the crosshair here').is_disabled(), 'not without a held reading')

    # a lap the video doesn't cover
    seek(0, 148)
    press(button(0, 'Crosses the line here'))
    press(button(0, 'Done')); settled()
    check(note(1) == 'This video doesn’t cover this lap.' and note(0) == 'The video doesn’t show this moment of the lap.', f'{note(0)} / {note(1)}')
    press(pg.locator('#video-play'))
    until("+document.querySelector('#video-scrub').value > 0.5")
    check(playing() and cross() is not None, 'and it plays on')
    press(pg.locator('#video-play'))
    press(button(0, 'Line up the video for lap A'))
    seek(0, clock[0] + OFFSET)
    press(button(0, 'Crosses the line here'))
    press(button(0, 'Done')); settled()
    check(note(0) == note(1) == '', 'lined up again')

    # a file the browser can't play
    bad = work / 'bad.mkv'; bad.write_text('not a video')
    choose(1, bad)
    expect(pane(1).locator('.video-note')).to_contain_text('can’t play bad.mkv')
    check('Remux Recordings' in note(1) and pane(1).locator('video').is_hidden() and button(1, 'Line up the video for lap B').is_hidden(), note(1))
    choose(1)
    settled()
    check(note(1) == '' and pane(1).locator('.video-align').is_hidden() and sources()[0] == sources()[1], 'a known file keeps its place')

    if overflow() > 0: raise AssertionError(f'overflow {overflow()}')
    check(True, 'no sideways scroll')
    pg.select_option('#video-mode', 'time'); scrub(0.6)
    pg.eval_on_selector('#videos', 'e => e.scrollIntoView({ block: "start" })'); pg.evaluate('window.scrollBy(0, -110)'); frame()
    pg.screenshot(path=str(SHOTS / f'{name}.png'))
    pg.screenshot(path=str(SHOTS / f'{name}-page.png'), full_page=True)
    press(button(0, 'Line up the video for lap A')); settled()
    pg.eval_on_selector('#videos', 'e => e.scrollIntoView({ block: "start" })'); pg.evaluate('window.scrollBy(0, -110)'); frame()
    check(overflow() <= 0, 'nor while lining up')
    pg.screenshot(path=str(SHOTS / f'{name}-lineup.png'))
    press(button(0, 'Done'))

    # kept over a reload: the file has to be chosen again, and is still lined up
    pg.select_option('#video-speed', '0.5')
    load(); show(pg, 'traces'); frame()
    check(pg.eval_on_selector('#videos', 'e => e.open') and pg.eval_on_selector('#video-mode', 'e => e.value') == 'time' and pg.eval_on_selector('#video-speed', 'e => e.value') == '0.5', 'the choices are kept')
    check(note(0) == note(1) == 'Choose clock.webm again. It stays lined up.', note(0))
    choose(1)
    settled()
    t = times()
    check(note(0) == '' and pane(1).locator('.video-align').is_hidden() and near(t[0], start_a) and near(t[1], start_b), f'without lining up again: {t}')

    # removing a session drops its alignments, and Undo brings them back
    show(pg, 'sessions')
    press(pg.locator('.session', has_text='one.ibt').get_by_role('button', name=re.compile('Remove')))
    press(pg.locator('#undo'))
    show(pg, 'traces'); settled()
    check(note(0) == '' and sources()[0], f'undo: {note(0)}')
    pg.select_option('#zoom', segments[index]); settled()
    check(near(times()[0], start_a), 'where it was')
    show(pg, 'sessions')
    press(pg.locator('.session', has_text='one.ibt').get_by_role('button', name=re.compile('Remove')))
    press(pg.locator('#toast-dismiss'))
    add('one'); pick_group(pg, next(v for v in pg.eval_on_selector('#group', 'e => [...e.options].map(o => o.value)') if 'testcar' in v)); show(pg, 'traces')
    check(note(0).startswith('Choose a video'), f'gone with the session: {note(0)}')

    # a session stored before the laps said when they began
    choose(0); settled()
    pg.evaluate("""() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
      const t = r.result.transaction('sessions', 'readwrite'), st = t.objectStore('sessions');
      st.getAll().onsuccess = (e) => { for (const s of e.target.result) if (s.fileName === 'one.ibt') { for (const l of [...s.laps, ...s.partials]) delete l.clock; s.dataVersion = 5; st.put(s); } };
      t.oncomplete = () => { r.result.close(); ok(); }; }; })""")
    load(); show(pg, 'traces'); frame()
    check(note(0) == 'Import this session again to play a video with it.' and pane(0).locator('.video-row button').first.is_disabled(), note(0))
    check('to see lap videos, ' in text('#stale-text'), text('#stale-text'))
    # the traces may be drawn again, as on a change of width, before storage has finished removing everything
    pg.evaluate("""() => { const b = document.getElementById('remove-all'); b.click(); b.click();
      document.getElementById('mapColor').dispatchEvent(new Event('change')); }""")
    expect(pg.locator('#loaded')).to_be_hidden()

    check(not errors, f'no console errors or warnings {errors}')
    ctx.close()

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    made = subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work), json.dumps(FILES), str(APP / 'src' / 'ibt.js')], check=True, capture_output=True, text=True)
    clocks = json.loads(made.stdout)
    run(p, work, clocks, 'desktop', dict(viewport={'width': 1440, 'height': 900}))
    run(p, work, clocks, 'phone', dict(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True))
    run(p, work, clocks, 'dark', dict(viewport={'width': 1000, 'height': 800}), 'dark')
    print('PASS screenshots in', SHOTS)

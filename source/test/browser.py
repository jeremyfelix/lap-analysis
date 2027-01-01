#!/usr/bin/env python3
"""End-to-end check of dist/lap-analysis.html opened from file://.
usage: python3 test/browser.py [chromium|chrome|firefox|webkit]   (IBT_DIR, SHOTS override paths)"""
import os, sys, time, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, in_settings, remove_all, pick_group, lap_names, pick_lap

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
UP = pathlib.Path(os.environ.get('IBT_DIR', '/mnt/user-data/uploads'))
# as iRacing names them, or with underscores for the spaces
FILES = [str(next((f for f in UP.glob(f'formulair04_sebring?international?2026-12-26?{t}.ibt')), UP / f'{t}.ibt')) for t in ('15-00-16', '15-13-14')]
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-shots')); SHOTS.mkdir(exist_ok=True)
NAME = sys.argv[1] if len(sys.argv) > 1 else 'chromium'

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

with sync_playwright() as p:
    profile = tempfile.mkdtemp()
    engine = p.chromium if NAME in ('chromium', 'chrome') else getattr(p, NAME)
    opts = dict(viewport={'width': 1200, 'height': 900}, color_scheme='light', timezone_id='America/Los_Angeles')
    if NAME == 'chrome': opts['channel'] = 'chrome'
    if NAME == 'chromium' and os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors, requests = [], []

    def launch():
        ctx = engine.launch_persistent_context(profile, **opts)
        pg = ctx.pages[0] if ctx.pages else ctx.new_page()
        pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        ctx.on('request', lambda r: requests.append(r.url))
        pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
        return ctx, pg

    PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
      const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(JSON.stringify((q.result || {}).names || {})); }; }; })"""
    def stored_name(name, gone=False):
        """waits for a rename, or its removal, to be in IndexedDB, so that a reload can't overtake the write"""
        for _ in range(300):
            if (name in pg.evaluate(PREFS)) != gone: return
            pg.wait_for_timeout(100)
        raise AssertionError(f'{name!r} {"still" if gone else "not"} stored')
    def imported(pg, n):
        expect(pg.locator('.job.done, .job.failed')).to_have_count(n, timeout=60000)

    ctx, pg = launch()
    print(NAME, ctx.browser.version if ctx.browser else '')
    pg.screenshot(path=SHOTS / f'{NAME}-empty.png')
    check(pg.locator('#empty').is_visible(), 'empty state on first run')
    for f in FILES:
        before = pg.locator('.job.done').count()
        t = time.time(); pg.set_input_files('#file', f); imported(pg, before + 1)
        print(f'  import via input, {os.path.getsize(f) / 1e6:.0f} MB: {time.time() - t:.2f} s')
    check(pg.locator('.job.failed').count() == 0, 'both files imported')
    show(pg, 'sessions')
    in_settings(pg, 'check', '#incidents')  # the figures below include incident laps that are on the pace; the choice is saved
    check(pg.locator('#title').inner_text() == 'Sebring FIA F4 lap analysis', 'title from the data')
    print('  lead:', pg.inner_text('#lead')); print('  sub:', pg.inner_text('#subnote'))
    ticked = pg.eval_on_selector_all('.lap', 'e => e.map(l => l.querySelector("input").checked + " " + l.innerText.replace(/\\s+/g, " "))')
    print('  laps:', ticked)
    pg.screenshot(path=SHOTS / f'{NAME}-1200-light-default.png', full_page=True)
    boxes = pg.locator('.lap input')
    check(boxes.count() == 17, '17 complete laps listed')
    # the laps of the original page: untick 15:13 laps 1, 9-13
    for i in [4, 12, 13, 14, 15, 16]:
        if pg.locator('.lap input').nth(i).is_checked(): pg.locator('.lap input').nth(i).click()
    lead = pg.inner_text('#lead')
    check('15:00 lap 2' in lead and '2:07.243' in lead and '126.41' in lead and '0.84' in lead, 'lead sentence equals the original page: ' + lead)

    # persistence across a browser restart, and duplicates
    settle(pg); ctx.close(); ctx, pg = launch()
    check(pg.inner_text('#lead') == lead and pg.locator('.lap input').count() == 17, 'sessions and ticks persist after restart')
    show(pg, 'sessions')
    settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]')
    check(pg.inner_text('#lead') == lead, 'and after reload')
    pg.set_input_files('#file', FILES[0]); imported(pg, 1)
    check('replaced' in pg.text_content('#jobs') and pg.locator('.session').count() == 2 and pg.inner_text('#lead') == lead, 'same file again is replaced, not doubled')

    # remove all (in the session navigator, open at this width), then drag and drop
    check(pg.locator('#nav').get_attribute('open') is not None and pg.locator('.nav-session').count() == 2, 'navigator lists both sessions')
    remove_all(pg)
    expect(pg.locator('#empty')).to_be_visible()
    settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]')
    check(pg.locator('#empty').is_visible(), 'remove all persists')
    pg.evaluate("() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'tmp'; i.hidden = true; document.body.append(i); }")
    pg.set_input_files('#tmp', FILES)
    drop = """type => { const dt = new DataTransfer(); for (const f of document.getElementById('tmp').files) dt.items.add(f);
        document.body.dispatchEvent(new DragEvent(type, {dataTransfer: dt, bubbles: true, cancelable: true})); }"""
    pg.evaluate(drop, 'dragenter'); check(pg.locator('#drop').is_visible(), 'drop overlay shows')
    t = time.time(); pg.evaluate(drop, 'drop'); imported(pg, 2)
    print(f'  import of both by drop: {time.time() - t:.2f} s')
    check(pg.locator('.lap input').count() == 17 and pg.locator('#drop').is_hidden(), 'drop imports both')
    show(pg, 'sessions')
    for i in [4, 12, 13, 14, 15, 16]:
        if pg.locator('.lap input').nth(i).is_checked(): pg.locator('.lap input').nth(i).click()
    check(pg.inner_text('#lead') == lead, 'same result by drop')

    opt = lambda sel: pg.eval_on_selector(sel, 'e => e.options[e.selectedIndex].text')
    named = lambda sel: lap_names(pg, sel)[pg.eval_on_selector(sel, 'e => e.selectedIndex')]
    check(named('#lapA').startswith('15:00 lap 2') and named('#lapB').startswith('15:13 lap 6'), 'default A/B as on the original page')
    check(opt('#turn') == 'T7', 'default corner T7')
    show(pg, 'corners')
    pg.check('#sort-lap')  # the corner table starts sorted by corner time
    row = pg.inner_text('#corners-table tbody tr:first-child').split()
    check('1840.2' in row and '95.6' in row and '1954.1' in row and '83.0' in row and '150.7' in row, 'T7 reference row: ' + ' '.join(row))
    show(pg, 'segments')
    segs = pg.inner_text('#segments-table tbody')
    check('T7-9' in segs and '+1.01' in segs and '18.983' in segs, 'segment table values: ' + ' '.join(segs.split()))

    pg.select_option('#lapA', index=2); pg.select_option('#lapB', index=0)
    check(named('#lapA').startswith('15:00 lap 3'), 'lap selects')
    in_settings(pg, 'select_option', '#ref', index=4)
    check('15:00 lap 4' in pg.inner_text('#segments-note'), 'reference change')
    in_settings(pg, 'select_option', '#ref', index=2)
    show(pg, 'corners'); pg.click('#corner-rows')  # every lap, not only the first few
    n = pg.locator('#corners-table tbody tr').count()
    show(pg, 'sessions')
    pg.locator('.lap input').nth(0).click()
    check(pg.locator('#corners-table tbody tr').count() == n - 1, 'untick removes the lap')
    t = pg.evaluate("() => { const b = document.querySelectorAll('.lap input')[0]; const t = performance.now(); b.click(); return performance.now() - t; }")
    check(t < 800, f'recalculation and redraw after a tick: {t:.0f} ms')
    pg.select_option('#lapA', index=1); pick_lap(pg, '#lapB', '15:13 lap 6')

    show(pg, 'traces')
    pg.select_option('#zoom', label='T7-9')
    check(pg.locator('.map-zoom').count() == 1, 'corner zoom highlights the map')
    pg.locator('#traces-card').screenshot(path=SHOTS / f'{NAME}-zoom-seg.png')
    pg.click('#reset-zoom')
    plot = pg.locator('.sf-plot'); plot.evaluate("e => e.scrollIntoView({ block: 'start' })"); bb = plot.bounding_box()
    pg.mouse.move(bb['x'] + bb['width'] * .72, bb['y'] + 150)
    check(pg.locator('.sf-tip').is_visible(), 'tooltip: ' + ' | '.join(pg.inner_text('.sf-tip').split('\n')[:3]))
    pg.screenshot(path=SHOTS / f'{NAME}-crosshair.png')
    pg.mouse.move(bb['x'] + bb['width'] * .3, bb['y'] + 150); pg.mouse.down()
    pg.mouse.move(bb['x'] + bb['width'] * .5, bb['y'] + 150, steps=8); pg.mouse.up()
    check(opt('#zoom').startswith('Section ') and pg.locator('#reset-zoom').is_enabled(), 'drag zoom')
    pg.locator('#traces-card').screenshot(path=SHOTS / f'{NAME}-zoom-drag.png')
    pg.click('#reset-zoom'); check(opt('#zoom') == 'Whole lap', 'reset zoom')
    plot.focus(); pg.keyboard.press('ArrowRight'); pg.keyboard.press('Shift+ArrowRight')
    check(pg.locator('.sf-tip').is_visible(), 'keyboard crosshair')
    pg.keyboard.press('+'); check(opt('#zoom').startswith('Section '), 'keyboard zoom'); pg.keyboard.press('0')

    show(pg, 'corners')
    pg.click('#rename-corners summary')
    box = pg.locator('[data-rename=corners][data-auto=T7]'); box.fill('Hairpin <b>x</b>'); box.press('Enter'); stored_name('Hairpin <b>x</b>')
    check(opt('#turn') == 'Hairpin <b>x</b>' and pg.locator('#corners-card b').count() == 0, 'rename corner, as text only')
    show(pg, 'segments')
    pg.click('#rename-segments summary')
    box = pg.locator('[data-rename=segments][data-auto=T17]'); box.fill('Sunset'); box.press('Enter'); stored_name('Sunset')
    settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]')
    check('Sunset' in pg.inner_text('#segments-table') and 'Hairpin' in pg.eval_on_selector('#turn', 'e => e.innerText + e.textContent'), 'names persist')
    for kind, auto in (('corners', 'T7'), ('segments', 'T17')):
        show(pg, 'segments' if kind == 'segments' else 'corners')
        pg.click(f'#rename-{kind} summary'); box = pg.locator(f'[data-rename={kind}][data-auto={auto}]'); box.fill(''); box.press('Enter'); stored_name('Sunset' if kind == 'segments' else 'Hairpin', gone=True); pg.click(f'#rename-{kind} summary')

    in_settings(pg, 'check', '#unit-mph')
    show(pg, 'corners')
    check('(mph)' in pg.inner_text('#corners-table thead') and '51.6' in pg.inner_text('#corners-table tbody tr:first-child'), 'mph')
    show(pg, 'traces')
    check('Speed (mph)' in pg.eval_on_selector('.sf-plot', 'e => e.textContent'), 'mph in traces')
    in_settings(pg, 'check', '#unit-kmh')

    for w in (390, 1200, 1600):
        for scheme in ('light', 'dark'):
            pg.set_viewport_size({'width': w, 'height': 844 if w == 390 else 900}); pg.emulate_media(color_scheme=scheme)
            pg.wait_for_timeout(250)
            for card in ('segments', 'traces', 'corners', 'consistency', 'fuel'):
                show(pg, card); pg.wait_for_timeout(100)
                over = pg.evaluate('document.documentElement.scrollWidth - innerWidth')
                check(over <= 0, f'{w} {scheme} {card}: no page overflow ({over})')
                pg.screenshot(path=SHOTS / f'{NAME}-{w}-{scheme}-{card}.png', full_page=True)
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(250)
    show(pg, 'segments')
    pg.locator('#segments-table').evaluate('e => e.parentElement.scrollLeft = 400')
    pg.locator('#segments-card').screenshot(path=SHOTS / f'{NAME}-390-scrolled.png')
    show(pg, 'traces'); pg.wait_for_timeout(100)  # drawn afresh for the new width on the next frame, as above
    plot = pg.locator('.sf-plot'); plot.evaluate("e => e.scrollIntoView({ block: 'start' })"); bb = plot.bounding_box()
    pg.mouse.move(bb['x'] + bb['width'] - 12, bb['y'] + 120)
    tip = pg.locator('.sf-tip').bounding_box()
    check(tip['x'] >= 0 and tip['x'] + tip['width'] <= 390, 'tooltip stays on screen at 390')
    pg.screenshot(path=SHOTS / f'{NAME}-390-crosshair.png')
    pg.set_viewport_size({'width': 1200, 'height': 900})

    # bad files do not disturb the others
    bad = pathlib.Path(profile) / 'notes.ibt'; bad.write_text('hello, not telemetry\n' * 50)
    cut = pathlib.Path(profile) / 'cut.ibt'; cut.write_bytes(open(FILES[0], 'rb').read(3_000_000))
    pg.click('#clear-jobs') if pg.locator('#clear-jobs').is_visible() else None
    pg.set_input_files('#file', [str(bad), str(cut), FILES[0]]); imported(pg, 3)
    msgs = pg.eval_on_selector_all('.job', 'e => e.map(j => j.className + ": " + j.innerText.replace(/\\s+/g, " "))')
    print('  ', msgs)
    check(pg.locator('.job.failed').count() == 2 and pg.locator('.session').count() == 2, 'bad files reported one by one')
    cut_row = pg.locator('.job', has_text='cut.ibt').inner_text()
    check('Not imported: a fuller copy of this recording is already here (4 complete laps, this file has none)' in cut_row, 'the cut copy is refused: ' + cut_row)
    check(pg.locator('.session').first.locator('.lap input').count() == 4 and pg.locator('.lap input').count() == 17, 'and the stored session keeps its 4 laps')
    pg.screenshot(path=SHOTS / f'{NAME}-errors.png')
    show(pg, 'sessions')
    pg.locator('.session .remove').first.click()
    expect(pg.locator('.session')).to_have_count(1)
    settle(pg); pg.reload(); pg.wait_for_selector('body[data-ready]')
    check(pg.locator('.session').count() == 1, 'remove one session persists')

    # other tracks: a second group, never compared with Sebring; a corner over the line
    syn = pathlib.Path(profile) / 'syn'; syn.mkdir()
    subprocess.run(['node', str(APP / 'test' / 'make-ibt.js'), str(syn)], check=True)
    pg.click('#clear-jobs') if pg.locator('#clear-jobs').is_visible() else None
    n = 1
    for name in ('acrossLine', 'chicane', 'flatOval'):
        pg.set_input_files('#file', str(syn / f'{name}_2026-01-02_10-00-00.ibt')); n += 1
        expect(pg.locator('#title')).to_contain_text(name)
        show(pg, 'corners')
        check('Sebring' not in pg.inner_text('#segments-table') and pg.locator('#corners-detected').is_visible(), f'{name}: own group, labelled detected')
        check(pg.locator('#corners-table tbody tr').count() == 3, f'{name}: three laps compared, only its own')
        pg.screenshot(path=SHOTS / f'{NAME}-syn-{name}.png', full_page=True)
    check(pg.locator('#group option').count() == 4, 'group picker lists four track/car groups')
    pick_group(pg, pg.eval_on_selector('#group', 'e => [...e.options].find(o => o.text.startsWith("Sebring")).value'))
    check(pg.locator('#title').inner_text().startswith('Sebring'), 'switching group')
    check(pg.locator('.nav-session').count() == 4, 'navigator lists every group, the card only the current one')
    for name in ('acrossLine', 'chicane', 'flatOval'):
        pick_group(pg, pg.eval_on_selector('#group', '(e, n) => [...e.options].find(o => o.text.startsWith(n)).value', name))
        expect(pg.locator('.session')).to_have_count(1)
        show(pg, 'sessions')
        pg.locator('.session .remove').click()
    expect(pg.locator('.nav-session')).to_have_count(1)
    expect(pg.locator('.session')).to_have_count(1)
    check(pg.locator('#title').inner_text().startswith('Sebring'), 'only the Sebring session is left')

    # IndexedDB failing: keep working in memory and say so once
    p2 = ctx.new_page(); p2.on('pageerror', lambda e: errors.append(str(e)))
    p2.on('console', lambda m: m.type == 'error' and errors.append(m.text))
    p2.add_init_script("Object.defineProperty(window, 'indexedDB', {value: {open() { throw new Error('blocked'); }}})")
    p2.goto(PAGE); p2.wait_for_selector('body[data-ready]'); p2.set_input_files('#file', FILES[0]); imported(p2, 1)
    check(p2.locator('#storage-warn').is_visible() and p2.locator('#segments-table tbody tr').count() > 0, 'works without IndexedDB, with a warning')
    p2.close(); ctx.close(); shutil.rmtree(profile)

    outside = [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))]
    check(not outside, f'zero network requests ({len(requests)} local: {sorted({u.split(":")[0] for u in requests})})')
    check(not errors, f'no console errors or warnings {errors}')
    print('PASS', NAME, 'screenshots in', SHOTS)

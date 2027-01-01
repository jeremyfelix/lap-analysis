#!/usr/bin/env python3
"""Wet and dry sessions of one track and car are kept apart, in dist/lap-analysis.html opened from file://.
usage: python3 test/wet.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, in_settings, pick_group

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# a dry session, a wet one at 88% of its pace, and a dry one with one wet lap
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, o) => fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, makeIbt(TRACKS.oval, Object.assign({ laps: 3, surface: {}, accel: true, slip: true }, o)).buffer);
put('dry', { wet: 1 }); put('wet', { wet: 5, pace: [.88, .875, .87], startDate: 1780100000 });
put('mixed', { laps: 4, wet: (n) => (n === 1 ? 5 : 1), startDate: 1780200000 });"""
# make a session look as stored by version 3, which did not keep wetness
AGE = """(name) => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const t = r.result.transaction('sessions', 'readwrite'), st = t.objectStore('sessions');
  const q = st.getAll(); q.onsuccess = () => { for (const s of q.result) { if (s.fileName !== name) continue; s.dataVersion = 3;
    for (const l of s.laps.concat(s.partials)) { delete l.cond.wetness; delete l.cond.rain; delete l.cond.tyres; } st.put(s); } }; t.oncomplete = () => { r.result.close(); ok(); }; }; })"""
PREFS = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => {
  const q = r.result.transaction('prefs').objectStore('prefs').get('prefs'); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; })"""
DRY = 'synthetic|Full|testcar'

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    opts = {}
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    browser = p.chromium.launch(**opts)
    errors = []
    for scheme, size in (('light', (1200, 900)), ('dark', (390, 844))):
        print(scheme, size)
        ctx = browser.new_context(viewport=dict(width=size[0], height=size[1]), color_scheme=scheme, timezone_id='UTC')
        pg = ctx.new_page()
        pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
        pg.on('pageerror', lambda e: errors.append(str(e)))
        def load():
            settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
        def add(name):
            pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
            pg.set_input_files('#file', [str(work / f'{name}.ibt')])
            expect(pg.locator('.job.done, .job.failed')).to_have_count(1, timeout=30000)
        def overflow():
            return pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        def prefs():
            pg.wait_for_timeout(300)
            return pg.evaluate(PREFS)
        def session(name):
            return pg.locator('.session', has_text=f'{name}.ibt')
        def flags(name):
            show(pg, 'sessions')
            return session(name).locator('.flag').all_inner_texts()
        def ticked(name):
            return session(name).locator('.lap input:checked').count()
        def groups():
            return pg.locator('#group option').all_inner_texts()
        def nav():
            if not pg.evaluate("document.getElementById('nav').open"): pg.click('#nav > summary')
            return pg.locator('.nav-group').all_inner_texts()

        load(); add('dry')
        check(pg.locator('.wet-badge').count() == 0 and 'wet' not in pg.inner_text('#title') and 'tyres' not in session('dry').inner_text(), 'a dry session says nothing about it')
        show(pg, 'sessions')
        session('dry').locator('.lap input').first.uncheck()
        in_settings(pg, 'select_option', '#ref', index=2)
        before = prefs()
        check(before['group'] == DRY, 'the dry group key is as before')
        add('wet')
        show(pg, 'sessions')
        check(flags('wet') == [] and ticked('wet') == 3, f'wet laps are not flagged slow and start ticked {flags("wet")}')
        check(len(groups()) == 2 and [g.endswith(', wet') for g in groups()] == [False, True], f'two groups in the selector {groups()}')
        check(nav() == ['Test Car', 'Test Car, wet'], f'and in the navigator {nav()}')
        check(pg.locator('.wet-badge').inner_text() == 'Wet' and 'moderately wet, rain 17%, Wet tyres' in session('wet').inner_text(), 'badge and conditions')
        check(pg.inner_text('#title').endswith('Test Car wet lap analysis') and pg.eval_on_selector('#group', 'e => e.options[e.selectedIndex].text').endswith(', wet'), 'title and picker say wet')
        now = prefs()
        check(now['group'] == DRY + '|wet' and now['overrides'] == before['overrides'] and now['refs'] == before['refs'], 'the dry choices are untouched')
        pg.click('.wet-badge')
        check(pg.locator('#pop').is_visible() and 'very lightly wet' in pg.inner_text('#pop'), 'the badge explains itself')
        pg.keyboard.press('Escape')
        check(overflow() <= 0, 'no horizontal overflow, wet')
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/wet-{scheme}.png')
        pg.locator('.nav-group', has_text='Test Car').first.click()
        check(pg.input_value('#group') == DRY and ticked('dry') == 2 and pg.input_value('#ref') == before['refs'][DRY], 'back to the dry group as it was left')

        add('mixed')
        check(pg.input_value('#group') == DRY and session('mixed').locator('.wet-badge').count() == 0, 'mostly dry is a dry session')
        check(flags('mixed') == ['wet'] and ticked('mixed') == 3, f'its wet lap is flagged and unticked {flags("mixed")}')
        session('mixed').locator('.lap', has_text='wet').locator('input').check()
        check(ticked('mixed') == 4 and overflow() <= 0, 'and can be ticked by hand')

        # as stored by the version before: the wet session sits among the dry ones
        pg.wait_for_timeout(300); pg.evaluate(AGE, 'wet.ibt'); load()
        check(len(groups()) == 1 and flags('wet') == ['slow'] * 3, f'without wetness its laps are slow {flags("wet")}')
        check('Missing: wet or dry track' in session('wet').inner_text() and 'wet or dry track' in pg.inner_text('#stale-text'), 'it says what is missing')
        session('wet').locator('.lap input').first.check()
        pg.select_option('#lapA', pg.eval_on_selector_all('#lapA option', 'o => o.map(x => x.value)')[-1])
        add('wet')
        check(pg.locator('#stale').is_hidden() and pg.input_value('#group') == DRY + '|wet' and len(groups()) == 2, 'importing again moves it to the wet group')
        check(flags('wet') == [] and ticked('wet') == 3, 'with no slow flags')
        pick_group(pg, DRY)
        check(session('wet').count() == 0 and ticked('mixed') == 4, 'and it has left the dry group')
        load()
        check(len(groups()) == 2 and pg.input_value('#group') == DRY and overflow() <= 0, 'and after a reload')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

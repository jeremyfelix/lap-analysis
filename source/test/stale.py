#!/usr/bin/env python3
"""Sessions stored by an older version are marked until their files are imported again, in dist/lap-analysis.html opened from file://.
usage: python3 test/stale.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show, in_settings, pick_group

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# two sessions of one car and one of another track; one more file without the surface channels
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, t, o, share) => { const m = makeIbt(t, o); fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, m.buffer.subarray(0, m.bufOff + m.bufLen * Math.floor(m.records * (share || 1)))); };
put('one', TRACKS.oval, { laps: 3, surface: {} }); put('cut', TRACKS.oval, { laps: 3, surface: {} }, .85); put('two', TRACKS.oval, { laps: 2, surface: {}, startDate: 1780100000 });
put('other', TRACKS.chicane, { laps: 2, startDate: 1780200000, track: { name: 'other', display: 'Other', short: 'Other' } });"""
# make the named files' sessions look as stored by a version before the number (drop = what it lacked)
AGE = """([names, drop, version]) => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const t = r.result.transaction('sessions', 'readwrite'), st = t.objectStore('sessions');
  const q = st.getAll(); q.onsuccess = () => { for (const s of q.result) { if (!names.includes(s.fileName)) continue; if (version === null) delete s.dataVersion; else s.dataVersion = version;
    if (drop) { delete s.origin; delete s.partials; for (const l of s.laps) { l.s.mat = null; l.s.kerb = null; } } st.put(s); } }; t.oncomplete = () => { r.result.close(); ok(); }; }; })"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    NOW = int(subprocess.run(['node', '-p', 'require(process.argv[1]).DATA_VERSION', str(APP / 'src' / 'ibt.js')], check=True, capture_output=True, text=True).stdout)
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
        def add(*names):
            pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
            pg.set_input_files('#file', [str(work / f'{n}.ibt') for n in names])
            expect(pg.locator('.job.done, .job.failed')).to_have_count(len(names), timeout=30000)
            return pg.inner_text('#jobs')
        def age(names, drop=True, version=None):
            pg.evaluate(AGE, [[f'{n}.ibt' for n in names], drop, version]); load()
        def overflow():
            return pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        banner = pg.locator('#stale')

        load(); add('other', 'one', 'two')
        # the newest recording of the batch, of another track, is the one shown: go to the one under test
        pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => !o.text.includes('Other')).value"))
        check(banner.is_hidden() and pg.locator('.stale-badge:visible').count() == 0, 'fresh imports are not marked')
        age(['two'], drop=True, version=NOW)
        check(banner.is_hidden(), 'the current number without surface or incomplete laps is not stale')
        picks = lambda: (pg.input_value('#lapA'), pg.input_value('#lapB'), pg.input_value('#ref'))
        def pick():
            show(pg, 'sessions')
            pg.locator('.session', has_text='one.ibt').locator('.lap input').first.uncheck()
            in_settings(pg, 'select_option', '#ref', index=2)
            values = pg.eval_on_selector_all('#lapA option', 'o => o.map(x => x.value)')
            one = [v for v in values if v.startswith(pg.input_value('#ref').split('#')[0])]
            pg.select_option('#lapA', one[-1]); pg.select_option('#lapB', one[-2])
        age(['one']); age(['other'], version=NOW - 1)
        check(banner.is_visible() and banner.get_attribute('role') == 'status', 'banner, as a status')
        text = pg.inner_text('#stale-text')
        check(text.startswith('2 sessions were imported by an older version of the app. Import their files again to see ') and 'track edges' in text and 'incomplete laps' in text, text)
        show(pg, 'sessions')
        rows = pg.locator('.session', has_text='one.ibt')
        check('Import again' in rows.inner_text() and 'import one.ibt again' in rows.inner_text() and 'Missing: track edges' in rows.inner_text(), 'the session says so and names its file')
        check('Import again' not in pg.locator('.session', has_text='two.ibt').inner_text(), 'the current one beside it is not marked')
        show(pg, 'traces')
        note = pg.inner_text('#stale-note')
        check('one.ibt' in note and note.startswith('Lap '), 'note at the traces: ' + note)
        show(pg, 'sessions')
        if not pg.evaluate("document.getElementById('nav').open"): pg.click('#nav > summary')
        check(pg.locator('.nav-session', has_text='one.ibt').locator('.stale-badge').inner_text().endswith('Import again'), 'badge and file in the navigator')
        # one group inside: the entry's own button opens and closes it, and the count sits under its name
        closed = pg.locator('.nav-outer').filter(has=pg.locator('.nav-session', has_text='one.ibt')).first
        count = closed.locator('.when-closed')
        check(count.count() == 0 or count.is_hidden(), 'no count on an open group')
        closed.locator('.nav-toggle').click()
        check(count.is_visible() and 'to import again' in count.inner_text(), 'count on a closed group')
        closed.locator('.nav-toggle').click()
        check(overflow() <= 0, 'no horizontal overflow')
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True); pg.screenshot(path=f'{SHOTS}/stale-{scheme}.png')

        pg.click('#stale-dismiss'); check(banner.is_hidden(), 'dismissed')
        pg.wait_for_timeout(300); load(); check(banner.is_hidden(), 'stays dismissed after a reload')
        age(['two'])
        check(banner.is_visible() and pg.inner_text('#stale-text').startswith('3 sessions'), 'back when the number changes')
        pg.click('#stale-show')
        check(pg.evaluate("document.activeElement.classList.contains('session')") and pg.locator('.session:focus .stale-badge').count() == 1, 'show them goes to a marked session')

        pick_group(pg, pg.eval_on_selector('#group', "e => [...e.options].find(o => !o.text.includes('Other')).value"))
        pick(); kept = picks()
        msg = add('cut')
        check('Not imported: a fuller copy' in msg and 'older version' in msg and 'one.ibt' in msg, msg)
        check(pg.inner_text('#stale-text').startswith('3 sessions'), 'and it is still stale')
        add('one')
        show(pg, 'sessions')
        check(pg.inner_text('#stale-text').startswith('2 sessions') and 'Import again' not in pg.locator('.session', has_text='one.ibt').inner_text(), 'importing again clears it at once')
        check(picks() == kept and not pg.locator('.session', has_text='one.ibt').locator('.lap input').first.is_checked(), 'ticks, reference and laps A and B kept')
        add('two'); add('other'); add('one')
        check(banner.is_hidden() and pg.locator('.stale-badge').count() == 0 and pg.locator('#stale-note').is_hidden() and pg.locator('#nav-stale').inner_text() == '', 'all gone')
        load()
        check(banner.is_hidden() and picks()[2] == kept[2], 'and after a reload')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

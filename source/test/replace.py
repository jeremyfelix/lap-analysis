#!/usr/bin/env python3
"""A shorter copy of a recording does not take the place of a fuller one, in dist/lap-analysis.html opened from file://.
usage: python3 test/replace.py   (CHROMIUM overrides the browser binary; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

# the same recording: whole, cut after two laps, cut in the first lap; and whole but without the surface channels
MAKE = """const fs = require('fs'), { makeIbt, TRACKS } = require(process.argv[1]);
const put = (n, o, share) => { const m = makeIbt(TRACKS.oval, o); fs.writeFileSync(`${process.argv[2]}/${n}.ibt`, m.buffer.subarray(0, m.bufOff + m.bufLen * Math.floor(m.records * share))); };
put('full', { laps: 3, surface: {} }, 1); put('two', { laps: 3, surface: {} }, .85); put('start', { laps: 3, surface: {} }, .2); put('plain', { laps: 3 }, 1);"""
STORED = """() => new Promise((ok) => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const q = r.result.transaction('sessions').objectStore('sessions').getAll();
  q.onsuccess = () => { r.result.close(); ok(q.result.map(s => [s.laps.length, s.partials.length, !!s.laps.concat(s.partials)[0].s.mat])); }; }; })"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work)], check=True)
    opts = dict(timezone_id='UTC')
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors = []
    ctx = p.chromium.launch_persistent_context(str(work / 'profile'), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(name):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', str(work / f'{name}.ibt'))
        expect(pg.locator('.job.done, .job.failed')).to_have_count(1, timeout=30000)
        return pg.inner_text('.job-msg')

    load()
    check('0 incomplete' not in add('start') and pg.evaluate(STORED)[0][0] == 0, 'the start of a recording comes in')
    check('replaced' in add('two') and pg.evaluate(STORED)[0][0] == 2, 'a longer copy replaces it')
    check('replaced' in add('plain') and pg.evaluate(STORED) == [[3, 0, False]], 'and a longer one again, without the surface')
    check('replaced' in add('full') and pg.evaluate(STORED) == [[3, 0, True]], 'equal content replaces, so importing again gains channels')
    show(pg, 'sessions')
    pg.locator('.lap input').first.uncheck()
    for name, has in (('two', '2'), ('start', 'none')):
        msg = add(name)
        check(msg == f'Not imported: a fuller copy of this recording is already here (3 complete laps, this file has {has}).', msg)
        check(pg.evaluate(STORED) == [[3, 0, True]] and pg.locator('.lap input').count() == 3, 'storage and page untouched')
    load()
    check(pg.evaluate(STORED) == [[3, 0, True]] and pg.locator('.lap input').count() == 3 and not pg.locator('.lap input').first.is_checked(), 'after a reload too, ticks kept')
    ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    shutil.rmtree(work)
print('PASS')

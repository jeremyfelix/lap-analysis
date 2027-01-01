#!/usr/bin/env python3
"""The built-in Circuit Bugatti turn table in dist/lap-analysis.html opened from file://.
usage: python3 test/bugatti.py   (CHROMIUM overrides the browser binary, SHOTS the screenshot folder; synthetic files only)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import show

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = os.environ.get('SHOTS')

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

MAKE = """const fs = require('fs'), { makeIbt, BUGATTI } = require(process.argv[1]);
fs.writeFileSync(process.argv[2], makeIbt(BUGATTI, { laps: 2, track: { name: 'lemans bugatti', display: 'Circuit Bugatti', short: 'Bugatti', config: '' } }).buffer);"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test' / 'make-ibt.js'), str(work / 'bugatti.ibt')], check=True)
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
        pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
        pg.set_input_files('#file', [str(work / 'bugatti.ibt')])
        expect(pg.locator('.job.done')).to_have_count(1, timeout=30000)
        official = [f'T{i}' for i in range(1, 15)]
        show(pg, 'corners')
        turns = pg.locator('#zoom optgroup[label="Corners"] option').all_inner_texts()
        check(turns == official, f'the official numbers {turns}')
        check(pg.locator('#turn optgroup[label="Corners"] option').all_inner_texts() == official, 'and in the corner selector')
        check(pg.locator('#turn optgroup[label="Segments"] option').all_inner_texts() == pg.locator('#zoom optgroup[label="Segments"] option').all_inner_texts(), 'which lists the segments too')
        check(pg.locator('#corners-detected').is_hidden() and pg.locator('#segments-detected').is_hidden(), 'nothing called detected')
        check('built-in Circuit Bugatti table' in pg.locator('#def-corners').text_content(), 'the definitions name the circuit')
        check(pg.evaluate('document.documentElement.scrollWidth - window.innerWidth') <= 0, 'no horizontal overflow')
        if SHOTS:
            os.makedirs(SHOTS, exist_ok=True); pg.locator('#corners-card').screenshot(path=f'{SHOTS}/bugatti-{scheme}.png')
        ctx.close()
    check(not errors, f'no console errors or warnings {errors}')
    browser.close()
    shutil.rmtree(work)
print('PASS')

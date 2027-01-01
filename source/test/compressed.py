#!/usr/bin/env python3
"""Importing zipped, gzipped and zstd recordings in dist/lap-analysis.html opened from file://, using synthetic files only.
usage: python3 test/compressed.py   (SHOTS overrides the screenshot folder, CHROMIUM the browser binary)"""
import os, pathlib, tempfile, shutil, subprocess
from playwright.sync_api import sync_playwright, expect
from common import settle, show

APP = pathlib.Path(__file__).resolve().parent.parent
PAGE = (APP / 'dist' / 'lap-analysis.html').as_uri()
SHOTS = pathlib.Path(os.environ.get('SHOTS', tempfile.gettempdir() + '/lap-compressed-shots')); SHOTS.mkdir(parents=True, exist_ok=True)

def check(cond, what):
    if not cond: raise AssertionError(what)
    print('  ok', what)

NAME = 'synth_2026-01-02_10-00-00.ibt'
MAKE = """const fs = require('fs'), zlib = require('zlib'), path = require('path'), test = process.argv[1], dir = process.argv[2], name = process.argv[3];
const { makeIbt, TRACKS } = require(path.join(test, 'make-ibt.js')), { zip, tar, zstd } = require(path.join(test, 'archives.js'));
const a = makeIbt(TRACKS.chicane, {}).buffer, b = makeIbt(TRACKS.chicane, { startDate: 1780003600, laps: 2 }).buffer;
const put = (n, data) => fs.writeFileSync(path.join(dir, n), data);
put(name, a);
put(name + '.gz', zlib.gzipSync(a));
if (zstd) put(name + '.zst', zstd(a));
put('one.zip', zip([{ name: 'telemetry/' + name, data: a }]));
put('many.zip', zip([{ name: 'first.ibt', data: a }, { name: 'sub/broken.ibt', data: a, crc: 1 }, { name: '__MACOSX/._first.ibt', data: a }, { name: 'second.ibt', data: b }]));
put('runs.tar.gz', zlib.gzipSync(tar([{ name: 'first.ibt', data: a }, { name: 'second.ibt', data: b }])));
put('empty.zip', zip([{ name: 'readme.txt', data: Buffer.from('nothing') }]));
put('old.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]));
put('cut.ibt.gz', zlib.gzipSync(a).subarray(0, 5000));
put('twice.gz', Buffer.concat([zlib.gzipSync(a.subarray(0, 1000)), zlib.gzipSync(a.subarray(1000))]));"""

with sync_playwright() as p:
    work = pathlib.Path(tempfile.mkdtemp())
    subprocess.run(['node', '-e', MAKE, str(APP / 'test'), str(work), NAME], check=True)
    zst = (work / (NAME + '.zst')).exists()
    opts = dict(viewport={'width': 1200, 'height': 900}, color_scheme='light', timezone_id='UTC')
    if os.environ.get('CHROMIUM'): opts['executable_path'] = os.environ['CHROMIUM']
    errors, requests, workers = [], [], []
    ctx = p.chromium.launch_persistent_context(str(work / 'profile'), **opts)
    pg = ctx.pages[0] if ctx.pages else ctx.new_page()
    pg.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('worker', lambda w: workers.append(w.url))
    ctx.on('request', lambda r: requests.append(r.url))

    def load():
        settle(pg); pg.goto(PAGE); pg.wait_for_selector('body[data-ready]')
    def add(*names):
        pg.evaluate("() => document.getElementById('jobs').replaceChildren()")
        pg.set_input_files('#file', [str(work / n) for n in names])
    rows = lambda: pg.eval_on_selector_all('.job', 'e => e.map(j => [j.querySelector(".job-name").textContent, j.querySelector(".job-msg").textContent, j.className])')
    def done(n):
        expect(pg.locator('.job.done, .job.failed')).to_have_count(n, timeout=30000)
        return rows()
    count = lambda: pg.evaluate("() => new Promise(ok => { const r = indexedDB.open('lap-analysis'); r.onsuccess = () => { const q = r.result.transaction('sessions').objectStore('sessions').getAll(); q.onsuccess = () => { r.result.close(); ok(q.result.map(s => s.fileName).sort()); }; }; })")

    load()
    check(pg.get_attribute('#file', 'accept') == '.ibt,.zip,.gz,.zst,.tgz,.tar', 'picker takes the new types')
    check(all(w in pg.inner_text('#empty') for w in ('.zip', '.gz', '.zst')), 'and the page says so')
    add('one.zip')
    r = done(1)
    check(r[0][0] == 'telemetry/' + NAME and r[0][1].startswith('Imported.') and r[0][2] == 'job done', f'one row under the inner name {r}')
    check(count() == [NAME] and len(workers) == 1, 'stored under the file’s own name, read in a worker')
    for name in [NAME, NAME + '.gz'] + ([NAME + '.zst'] if zst else []):
        add(name)
        r = done(1)
        check(r[0][0] == NAME and r[0][1].startswith('Already imported: replaced.'), f'{name}: the same recording replaces')
    check(count() == [NAME], 'still one session')

    add('many.zip', 'empty.zip', 'old.7z', 'cut.ibt.gz', 'twice.gz', NAME)
    r = done(8)
    names = [x[0] for x in r]
    check(names == ['first.ibt', 'sub/broken.ibt', 'second.ibt', 'empty.zip', 'old.7z', 'cut.ibt', 'twice', NAME], f'a row per recording, in order {names}')
    by = {x[0]: x for x in r}
    check('job done' == by['first.ibt'][2] == by['second.ibt'][2] and 'checksum' in by['sub/broken.ibt'][1], 'a bad one doesn’t stop the rest')
    check('holds no .ibt' in by['empty.zip'][1] and '7z file, which isn’t supported' in by['old.7z'][1], 'nothing inside; unsupported')
    check('gzip file is damaged' in by['cut.ibt'][1], 'cut short')
    check('joined into one' in by['twice'][1], by['twice'][1])
    check(by[NAME][2] == 'job done', 'and the next file is read')
    check(count() == ['second.ibt', NAME], f'two recordings stored, the plain file having replaced its zipped copy {count()}')
    pg.locator('#jobs-card').screenshot(path=SHOTS / 'jobs.png')

    add('runs.tar.gz')
    r = done(2)
    check([x[0] for x in r] == ['first.ibt', 'second.ibt'] and all(x[2] == 'job done' for x in r), f'tar.gz {r}')
    load()
    check(len(count()) == 2 and pg.locator('.lap').count() > 0, 'there after reload')

    # without a worker the page reads the file itself
    page = ctx.new_page()
    page.on('console', lambda m: m.type in ('error', 'warning') and errors.append(m.text))
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script('delete window.Worker')
    pg = page
    load(); add('many.zip', *([NAME + '.zst'] if zst else [NAME + '.gz']))
    r = done(4)
    check([x[2] for x in r] == ['job done', 'job failed', 'job done', 'job done'], f'page fallback {[x[2] for x in r]}')

    # a browser without the decoder
    pg.add_init_script('delete window.DecompressionStream')
    load(); add(NAME + '.gz', 'one.zip')
    r = done(2)
    check(all('This browser can’t unpack' in x[1] for x in r), f'no DecompressionStream: {r[0][1]}')

    csp = pg.get_attribute('meta[http-equiv=Content-Security-Policy]', 'content')
    check('unsafe-eval' not in csp and 'wasm' not in csp and csp.startswith("default-src 'none'"), 'policy unchanged')
    pg.set_viewport_size(dict(width=390, height=844)); pg.emulate_media(color_scheme='dark'); load(); add('many.zip'); done(3)
    check(pg.evaluate('document.documentElement.scrollWidth - innerWidth') <= 0, '390 px: no page overflow')
    pg.screenshot(path=SHOTS / 'jobs-390.png')
    ctx.close()
    check(not [u for u in requests if not u.startswith(('file:', 'blob:', 'data:'))], 'no non-local requests')
    check(not errors, f'no console errors or warnings {errors}')
    shutil.rmtree(work)
print('PASS screenshots in', SHOTS)

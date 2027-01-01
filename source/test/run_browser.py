#!/usr/bin/env python3
"""Runs every browser test in this folder, a few at a time, and prints the output of those that fail.
usage: python3 test/run_browser.py [name ...]   (JOBS sets how many at once; CHROMIUM and SHOTS are passed on)
browser.py needs two recordings that are not in the repository: it is left out unless IBT_DIR says where they are."""
import os, sys, time, pathlib, subprocess
from concurrent.futures import ThreadPoolExecutor

HERE = pathlib.Path(__file__).resolve().parent
LIMIT = 600  # seconds for one test

def run(path):
    env = dict(os.environ, PYTHONUNBUFFERED='1')
    if env.get('SHOTS'):
        env['SHOTS'] = str(pathlib.Path(env['SHOTS']).resolve() / path.stem); pathlib.Path(env['SHOTS']).mkdir(parents=True, exist_ok=True)
    start = time.time()
    try:
        r = subprocess.run([sys.executable, str(path)], cwd=HERE.parent, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=LIMIT)
        code, out = r.returncode, r.stdout
    except subprocess.TimeoutExpired as e:
        code, out = f'no end after {LIMIT} s', e.stdout or b''
    out = out.decode('utf-8', 'replace')
    print(f'{"ok    " if code == 0 else "FAILED"} {path.stem}: {out.count(chr(10) + "  ok ")} checks, {time.time() - start:.0f} s', flush=True)
    return path.stem, code, out

tests = sorted(f for f in HERE.glob('*.py') if f != pathlib.Path(__file__).resolve() and 'sync_playwright' in f.read_text(encoding='utf-8'))
if sys.argv[1:]:
    unknown = set(sys.argv[1:]) - {f.stem for f in tests}
    if unknown: sys.exit('no such test: ' + ', '.join(sorted(unknown)))
    tests = [f for f in tests if f.stem in sys.argv[1:]]
elif not os.environ.get('IBT_DIR'):
    tests = [f for f in tests if f.stem != 'browser']
    print('skipped browser: needs the Sebring recordings, set IBT_DIR')
if not (HERE.parent / 'dist' / 'lap-analysis.html').exists(): sys.exit('build first: node build.mjs')
with ThreadPoolExecutor(int(os.environ.get('JOBS', 4))) as pool: results = list(pool.map(run, tests))
failed = [r for r in results if r[1] != 0]
for name, code, out in failed: print(f'\n===== {name} ({code})\n' + '\n'.join(out.splitlines()[-40:]))
if os.environ.get('GITHUB_ACTIONS'):  # shown on the pull request, so the log need not be opened
    for name, code, out in failed:
        text = f'exit {code}\n' + '\n'.join(out.splitlines()[-25:])[-3500:]
        for char, escaped in (('%', '%25'), ('\r', '%0D'), ('\n', '%0A')): text = text.replace(char, escaped)
        print(f'::error title=Browser test {name}::{text}')
print(f'\n{len(results) - len(failed)} of {len(results)} browser tests passed')
sys.exit(1 if failed or not results else 0)

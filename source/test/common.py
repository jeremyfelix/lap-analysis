"""Shared by the browser tests."""

SETTLE = """async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === 'lap-analysis')) return;
  await new Promise((ok, no) => {
    const r = indexedDB.open('lap-analysis'); r.onerror = () => no(r.error);
    r.onsuccess = () => { const t = r.result.transaction(['sessions', 'prefs'], 'readwrite'); t.oncomplete = () => { r.result.close(); ok(); }; t.onabort = () => no(t.error); };
  });
}"""

def settle(pg):
    """Waits until what the page is saving is saved. Leaving the page earlier drops the write, and the test then looks for a
    choice that was never stored. A transaction over the same stores starts only when the ones before it are done."""
    if pg.url.startswith('file:'): pg.evaluate(SETTLE)

TABS = {'sessions': 'laps', 'segments': 'laps', 'traces': 'compare', 'corners': 'corners', 'consistency': 'consistency', 'fuel': 'fuel'}

def show(pg, card):
    """Opens the tab that holds a card, as its button does, before acting on it or looking at it. The list of laps starts closed:
    for 'sessions' it is opened too, without that being remembered, and its tables, built again once it has opened, are waited for."""
    button = pg.locator('#tab-' + TABS[card])
    if button.get_attribute('aria-selected') != 'true': button.click()
    if card == 'sessions': pg.eval_on_selector('#sessions-card', """e => e.open || new Promise((ok) => {
      e.addEventListener('toggle', () => ok(true), { once: true }); e.open = true; })""")

from contextlib import contextmanager

@contextmanager
def settings(pg):
    """Opens the Settings panel for what is done inside it, and closes it again."""
    if pg.locator('#settings').is_hidden(): pg.click('#settings-button')
    yield
    if pg.locator('#settings').is_visible(): pg.click('#settings-button')

def in_settings(pg, action, selector, *args, **kwargs):
    """One act on a control in Settings: check, uncheck, select_option or click."""
    with settings(pg): getattr(pg, action)(selector, *args, **kwargs)

def remove_all(pg):
    """Remove all sessions, which asks to be clicked twice. The panel closes on the second."""
    with settings(pg): pg.click('#remove-all'); pg.click('#remove-all')

def pick_group(pg, value):
    """Goes to a track and car as a user would: by the picker, or, while the side panel stands open and the picker is
    therefore hidden, by its button there."""
    if pg.locator('#group').is_visible(): return pg.select_option('#group', value)
    button = pg.locator(f'#nav .nav-group[data-nav="group:{value}"]')
    button.evaluate("e => { const d = e.closest('details.nav-outer'); if (d) d.open = true; }")
    button.click()

def two_laps(pg):
    """Takes off the laps a corner or segment brings with it, for a test of A and B alone. The traces have to be on show."""
    if pg.locator('#clear-laps').is_enabled(): pg.click('#clear-laps')

def show_panels(pg, *keys):
    """Ticks trace panels that start off. The choice is kept."""
    show(pg, 'traces')
    for key in keys: pg.check('#show-' + key)

def open_details(pg):
    """Opens the lap by lap tables of the Corners tab, which start closed, without that being remembered."""
    for name in ('slip', 'shift'): pg.eval_on_selector(f'#{name}-details', 'e => e.open = true')

# a lap in a select reads "Lap 2 · 1:39.504 · 10:00"; tests name it "10:00 lap 2", with the session where it is shown
LAP_NAMES = r"""e => [...e.options].map(o => { const p = o.textContent.split(' · '), m = p[0].match(/^Lap (\S+)$/);
  return m ? (p[2] ? p[2] + ' ' : '') + 'lap ' + m[1] + ' · ' + p[1] : o.textContent; })"""

def lap_names(pg, selector):
    return pg.eval_on_selector(selector, LAP_NAMES)

def pick_lap(pg, selector, start):
    """Chooses the first option whose name, as lap_names gives it, starts so."""
    pg.select_option(selector, index=next(i for i, name in enumerate(lap_names(pg, selector)) if name.startswith(start)))

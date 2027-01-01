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
    for 'sessions' it is opened too, without that being remembered."""
    button = pg.locator('#tab-' + TABS[card])
    if button.get_attribute('aria-selected') != 'true': button.click()
    if card == 'sessions': pg.eval_on_selector('#sessions-card', 'e => e.open = true')

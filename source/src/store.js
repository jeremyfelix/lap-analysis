/* Imported sessions and preferences. IndexedDB when it works, memory when it does not. */
(function (root) {
  'use strict';
  const DB = 'lap-analysis', VERSION = 1;

  function req(r) { return new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); }

  async function openDb() {
    if (!root.indexedDB) throw new Error('IndexedDB is not available');
    const r = root.indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('sessions', { keyPath: 'id' });
      r.result.createObjectStore('prefs');
    };
    /* some browsers never answer for file:// pages */
    return Promise.race([req(r), new Promise((_, no) => setTimeout(() => no(new Error('IndexedDB did not answer')), 4000))]);
  }

  /* onFail is called once, the first time storage stops working */
  async function open(onFail) {
    let db = null, told = false;
    const fail = (e) => { if (!told) { told = true; onFail(e); } };
    try { db = await openDb(); db.onversionchange = () => db.close(); } catch (e) { fail(e); }

    function run(store, mode, fn) {
      return new Promise((ok, no) => {
        const tx = db.transaction(store, mode);
        const r = fn(tx.objectStore(store));
        tx.oncomplete = () => ok(r && r.result);
        tx.onerror = tx.onabort = () => no(tx.error || new Error('storage transaction failed'));
      });
    }
    async function safe(store, mode, fn, fallback) {
      if (!db) return fallback;
      try { return await run(store, mode, fn); } catch (e) { fail(e); return fallback; }
    }
    return {
      sessions: () => safe('sessions', 'readonly', (s) => s.getAll(), []),
      putSession: (session) => safe('sessions', 'readwrite', (s) => s.put(session)),
      removeSession: (id) => safe('sessions', 'readwrite', (s) => s.delete(id)),
      clearSessions: () => safe('sessions', 'readwrite', (s) => s.clear()),
      prefs: () => safe('prefs', 'readonly', (s) => s.get('prefs'), null),
      putPrefs: (p) => safe('prefs', 'readwrite', (s) => s.put(p, 'prefs'))
    };
  }

  root.Store = { open };
})(typeof self !== 'undefined' ? self : globalThis);

/* Definitions where the words are. A term is anything with data-def="name"; what it says is read from the Definitions card
 * (dt#d-name, dd#dd-name, of which span.short is the first part), so there is one text to keep. One popover serves them all. */
(function () {
  'use strict';
  const HOVER = 400, GRACE = 250;
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const pop = make('div', 'pop');
  pop.id = 'pop'; pop.hidden = true;
  pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-labelledby', 'pop-title');
  /* the term it is open for, and whether a tap, click or key put it there, rather than the pointer passing */
  let at = null, pinned = false, wait = 0, leaving = 0, frame = 0, down = null;
  const termOf = (node) => (node && node.closest ? node.closest('[data-def]') : null);
  const shown = (el) => el.isConnected && el.getClientRects().length > 0;
  const watch = new MutationObserver(() => { if (at && !shown(at)) close(); });

  function place() {
    if (!at) return;
    const r = (at.querySelector('text') || at).getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return close();
    pop.style.maxHeight = 'none';
    const w = pop.offsetWidth, h = pop.offsetHeight, below = vh - r.bottom - 14, above = r.top - 14;
    const under = h <= below || below >= above, room = Math.max(80, Math.min(360, under ? below : above));
    pop.style.maxHeight = room + 'px';
    pop.style.left = Math.max(8, Math.min(vw - w - 8, r.left)) + 'px';
    pop.style.top = Math.max(8, under ? r.bottom + 6 : r.top - 6 - Math.min(h, room)) + 'px';
  }

  function open(el, pin) {
    const name = el.getAttribute('data-def'), dt = document.getElementById('d-' + name), dd = document.getElementById('dd-' + name);
    close();
    if (!dt || !dd || !shown(el)) return;
    at = el; pinned = pin;
    const short = dd.querySelector('.short'), first = (short || dd).textContent.trim(), rest = short ? dd.textContent.trim().slice(first.length).trim() : '';
    const title = make('b', 'pop-title', dt.textContent);
    title.id = 'pop-title';
    pop.replaceChildren(title, make('p', null, first));
    if (rest) {
      const more = make('button', 'pop-more', 'More');
      more.type = 'button';
      more.onclick = (ev) => { pinned = true; more.replaceWith(make('p', null, rest)); place(); if (!ev.detail) pop.focus(); };
      pop.append(more);
    }
    pop.tabIndex = -1;
    /* an open dialog is above everything outside it */
    (el.closest('dialog') || document.body).append(pop);
    pop.hidden = false; pop.scrollTop = 0;
    el.setAttribute('aria-expanded', 'true'); el.setAttribute('aria-controls', 'pop');
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
    place();
  }

  function close(refocus) {
    clearTimeout(wait); clearTimeout(leaving);
    if (!at) return;
    const el = at;
    at = null; pop.hidden = true; watch.disconnect();
    el.setAttribute('aria-expanded', 'false'); el.removeAttribute('aria-controls');
    if (refocus && el.isConnected) el.focus({ preventScroll: true });
  }

  /* first of all, so that a term never also does what lies under it */
  window.addEventListener('click', (ev) => {
    const el = termOf(ev.target);
    if (!el) return;
    ev.preventDefault(); ev.stopPropagation();
    clearTimeout(wait);
    if (at !== el) open(el, true); else if (pinned) close(); else pinned = true;
  }, true);
  window.addEventListener('keydown', (ev) => {
    const el = termOf(ev.target);
    if (ev.key === 'Escape' && at) { ev.preventDefault(); ev.stopPropagation(); return close(el === at || pop.contains(ev.target)); }
    /* a button does this by itself; a term drawn in a chart doesn't */
    if (el && el.tagName !== 'BUTTON' && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); ev.stopPropagation(); if (at === el && pinned) close(); else open(el, true); return; }
    if (ev.key !== 'Tab' || !at) return;
    if (ev.target === at && !ev.shiftKey && pop.querySelector('button')) { ev.preventDefault(); pop.querySelector('button').focus(); } else if (pop.contains(ev.target)) { ev.preventDefault(); close(true); }
  }, true);
  /* a tap or click elsewhere closes it; a swipe that scrolls ends in pointercancel, and leaves it */
  window.addEventListener('pointerdown', (ev) => { down = { x: ev.clientX, y: ev.clientY, target: ev.target }; }, true);
  window.addEventListener('pointerup', (ev) => {
    if (at && down && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) < 10 && !pop.contains(down.target) && termOf(down.target) !== at) close();
  }, true);
  window.addEventListener('pointerover', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const el = termOf(ev.target);
    if (pop.contains(ev.target) || (el && el === at)) return clearTimeout(leaving);
    if (el && !(at && pinned)) { clearTimeout(wait); wait = setTimeout(() => open(el, false), HOVER); }
  });
  window.addEventListener('pointerout', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const to = ev.relatedTarget, el = termOf(ev.target);
    if (el && termOf(to) !== el) clearTimeout(wait);
    if (at && !pinned && (el === at || pop.contains(ev.target)) && termOf(to) !== at && !pop.contains(to)) { clearTimeout(leaving); leaving = setTimeout(close, GRACE); }
  });
  const follow = (ev) => { if (at && ev.target !== pop) { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); } };
  window.addEventListener('scroll', follow, { capture: true, passive: true });
  window.addEventListener('resize', follow, { passive: true });

  window.Tips = { close };
})();

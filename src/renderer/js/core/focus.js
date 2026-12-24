// Spatial navigation for remotes and gamepads.
// Focusable elements carry [data-nav]. Optional [data-nav-group] remembers the last
// focused child so moving back into a row returns to where you left it.
// The topmost [data-nav-scope] (modals, drawers, the player) traps focus.

const memory = new WeakMap();

// The topmost focus trap that still has something to select; a leftover empty
// one must not trap the selection with nowhere to go.
function scopeRoot() {
  const scopes = [...document.querySelectorAll('[data-nav-scope]')];
  for (let i = scopes.length - 1; i >= 0; i--) {
    if ([...scopes[i].querySelectorAll('[data-nav]')].some(visible)) return scopes[i];
  }
  return document.body;
}

function visible(el) {
  if (el.disabled || el.closest('[inert]')) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const s = getComputedStyle(el);
  return s.visibility !== 'hidden' && s.display !== 'none';
}

export function focusables(root = scopeRoot()) {
  return [...root.querySelectorAll('[data-nav]')].filter(visible);
}

export function current() {
  const a = document.activeElement;
  return a && a.hasAttribute && a.hasAttribute('data-nav') && scopeRoot().contains(a) ? a : null;
}

// The highlight is drawn for .is-focused, set here, rather than left to the
// browser's :focus-visible: after a mouse click (the controller's cursor, or
// pasting a channel link in Settings) the browser stops showing it for focus
// moved by script, so the selection moved without a highlight.
let marked = null;
function mark(el) {
  if (marked && marked !== el) marked.classList.remove('is-focused');
  marked = el && document.body.classList.contains('using-remote') ? el : null;
  if (marked) marked.classList.add('is-focused');
}
document.addEventListener('focusout', e => { if (e.target === marked) { marked.classList.remove('is-focused'); marked = null; } });
document.addEventListener('focusin', e => { if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-nav')) mark(e.target); });
// The remote or controller used again: highlight what is selected now.
export function remoteUsed() { const a = document.activeElement; if (a && a.hasAttribute && a.hasAttribute('data-nav')) mark(a); }

export function focus(el, { scroll = true } = {}) {
  if (!el) return;
  el.focus({ preventScroll: true });
  if (document.activeElement === el) mark(el);
  const group = el.closest('[data-nav-group]');
  if (group) memory.set(group, el);
  if (scroll) reveal(el);
}

function reveal(el) {
  const track = el.closest('.row-track');
  if (track) {
    const t = track.getBoundingClientRect(), r = el.getBoundingClientRect();
    const cs = getComputedStyle(track);
    const pad = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    // The part of the row on screen: a row can reach past the window's edge.
    const right = Math.min(t.right, document.documentElement.clientWidth) - padR;
    if (r.left < t.left + pad) track.scrollBy({ left: r.left - t.left - pad });
    else if (r.right > right) track.scrollBy({ left: r.right - right });
  }
  const top = el.closest('[data-scroll-top]');
  const view = el.closest('.view');
  if (top && view) { view.scrollTo({ top: 0 }); return; }
  // Near the top of the page, scroll all the way up so the page's title and
  // header controls are in view, rather than stopping part-way.
  if (view) {
    const v = view.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.top - v.top + view.scrollTop < view.clientHeight * 0.45) { view.scrollTo({ top: 0 }); return; }
  }
  (el.closest('.row') || el).scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function focusFirst(root) {
  const scope = root || scopeRoot();
  const preferred = scope.querySelector('[data-nav-autofocus]');
  focus(preferred && visible(preferred) ? preferred : focusables(scope)[0], { scroll: false });
}

const DIRS = {
  up:    { axis: 'y', sign: -1 }, down:  { axis: 'y', sign: 1 },
  left:  { axis: 'x', sign: -1 }, right: { axis: 'x', sign: 1 }
};

export function move(dir) {
  const from = current();
  if (!from) { focusFirst(); return true; }
  const { axis, sign } = DIRS[dir];
  const a = from.getBoundingClientRect();
  const ac = { x: a.left + a.width / 2, y: a.top + a.height / 2 };
  let best = null, bestScore = Infinity;

  // Moving up or down inside the page stays in the page until its first (or last)
  // control: the page scrolls back to its header before focus leaves for the top bar.
  // Left and right stay in the page too, rather than jumping up to the top bar.
  let pool = focusables();
  const page = from.closest('.view');
  if (page) {
    const inPage = pool.filter(el => page.contains(el) && el !== from);
    const ahead = inPage.filter(el => {
      const b = el.getBoundingClientRect();
      return axis === 'y' ? (sign > 0 ? b.top >= a.bottom - 4 : b.bottom <= a.top + 4) : (sign > 0 ? b.left >= a.right - 4 : b.right <= a.left + 4);
    });
    if (ahead.length) pool = inPage;
  }

  for (const el of pool) {
    if (el === from) continue;
    const b = el.getBoundingClientRect();
    // Candidate must lie beyond the current element's leading edge in that direction.
    const ahead = axis === 'x'
      ? (sign > 0 ? b.left >= a.right - 4 : b.right <= a.left + 4)
      : (sign > 0 ? b.top >= a.bottom - 4 : b.bottom <= a.top + 4);
    if (!ahead) continue;
    const bc = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    const primary = axis === 'x' ? Math.abs(bc.x - ac.x) : Math.abs(bc.y - ac.y);
    // Overlap on the cross axis is strongly preferred (keeps movement in a straight line).
    const overlap = axis === 'x'
      ? Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
      : Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    // Left/right never jumps to a different row: at the end of a row it stays put.
    // (Rows of titles only: elsewhere, such as from the Settings menu to a button
    // lower down in the panel beside it, right must still get there.)
    const inRows = from.closest('.row-track, .grid') || el.closest('.row-track, .grid');
    if (axis === 'x' && inRows && overlap === 0 && Math.abs(bc.y - ac.y) > Math.max(a.height, b.height)) continue;
    const cross = overlap > 0 ? 0 : (axis === 'x' ? Math.abs(bc.y - ac.y) : Math.abs(bc.x - ac.x));
    // A candidate in a straight line always beats a diagonal one unless it is far away,
    // so moving along a header never drops into the row below it.
    const score = primary + (overlap > 0 ? 0 : 400 + cross * 3);
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (!best) return false;

  // Entering a different group: restore that group's remembered element.
  const targetGroup = best.closest('[data-nav-group]');
  if (targetGroup && targetGroup !== from.closest('[data-nav-group]')) {
    const remembered = memory.get(targetGroup);
    if (remembered && remembered.isConnected && visible(remembered)) best = remembered;
  }
  focus(best);
  return true;
}

// Keep memory in sync when the mouse is used.
document.addEventListener('focusin', e => {
  const el = e.target;
  if (el && el.closest) { const g = el.closest('[data-nav-group]'); if (g) memory.set(g, el); }
});
document.addEventListener('mouseover', e => {
  if (document.body.classList.contains('using-remote')) return;
  const active = document.activeElement;
  if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return; // don't pull focus out of a text box
  const el = e.target.closest && e.target.closest('[data-nav]');
  if (el && scopeRoot().contains(el) && el.tagName !== 'INPUT') el.focus({ preventScroll: true });
});

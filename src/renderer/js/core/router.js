// View router with a back stack. Views export render(container, params) and may
// return a cleanup function.
import { focusFirst } from './focus.js';

const views = new Map();
const stack = [];
let container = null;
let cleanup = null;
const listeners = new Set();

export function register(name, view) { views.set(name, view); }
export function init(el) { container = el; }
export function onChange(fn) { listeners.add(fn); }
export function currentRoute() { return stack[stack.length - 1] || null; }

let seq = 0;

// Each screen renders into a fresh element. If the user moves on before a slow screen
// finishes loading, that screen draws into a detached element and its cleanup runs at once.
function loadingEl() {
  const d = document.createElement('div');
  d.className = 'loading route-loading';
  d.setAttribute('role', 'status');
  d.setAttribute('aria-label', 'Loading');
  const s = document.createElement('div');
  s.className = 'spinner';
  d.append(s);
  return d;
}

async function show(route) {
  const mine = ++seq;
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const el = document.createElement('main');
  el.className = 'view';
  el.dataset.view = route.name;
  container.replaceWith(el);
  container = el;
  const view = views.get(route.name);
  for (const fn of listeners) fn(route, view);
  // A screen still empty after a moment shows the loading canopy until it draws.
  const wait = setTimeout(() => { if (!el.firstChild) el.append(loadingEl()); }, 150);
  let result;
  try { result = await view.render(el, route.params || {}); }
  catch (err) { console.error(err); if (mine === seq) el.replaceChildren(errorState(err)); }
  clearTimeout(wait);
  for (const l of el.querySelectorAll(':scope > .route-loading')) l.remove();
  if (mine === seq) window.dispatchEvent(new CustomEvent('route-shown', { detail: route.name }));
  if (mine !== seq) { if (typeof result === 'function') result(); return; }
  if (typeof result === 'function') cleanup = result;
  const place = route.place; route.place = null;
  if (place && restore(el, place)) return;
  if (!document.querySelector('[data-nav-scope]') || el.closest('[data-nav-scope]')) focusFirst(el);
}

// Where you were on a screen: how far down, each row's sideways position, and
// which item had focus. Saved when you open something from it, put back on Back.
const keyOf = node => node.getAttribute('aria-label') || node.dataset.route || node.textContent.trim().slice(0, 60);
function capture() {
  const el = container;
  if (!el || !el.isConnected) return null;
  const active = document.activeElement && el.contains(document.activeElement) && document.activeElement.hasAttribute('data-nav') ? document.activeElement : null;
  let focusKey = null;
  if (active) {
    const key = keyOf(active);
    const same = [...el.querySelectorAll('[data-nav]')].filter(n => keyOf(n) === key);
    focusKey = { key, nth: same.indexOf(active) };
  }
  return { top: el.scrollTop, tracks: [...el.querySelectorAll('.row-track')].map(t => t.scrollLeft), focusKey };
}
function restore(el, place) {
  const jump = node => { const was = node.style.scrollBehavior; node.style.scrollBehavior = 'auto'; return () => { node.style.scrollBehavior = was; }; };
  const undo = [jump(el)];
  el.querySelectorAll('.row-track').forEach((t, i) => { if (place.tracks[i] != null) { undo.push(jump(t)); t.scrollLeft = place.tracks[i]; } });
  el.scrollTop = place.top;
  let target = null;
  if (place.focusKey) {
    const same = [...el.querySelectorAll('[data-nav]')].filter(n => keyOf(n) === place.focusKey.key);
    target = same[place.focusKey.nth] || same[0] || null;
  }
  if (target && (!document.querySelector('[data-nav-scope]') || el.closest('[data-nav-scope]'))) target.focus({ preventScroll: true });
  requestAnimationFrame(() => undo.forEach(fn => fn()));
  return Boolean(target);
}

function errorState(err) {
  const box = document.createElement('div');
  box.className = 'empty';
  box.innerHTML = '<h3>Something went wrong</h3><p></p>';
  box.querySelector('p').textContent = `This screen could not load (${err.code || err.message}). Press Back to return.`;
  return box;
}

export function go(name, params = {}, { replace = false, root = false } = {}) {
  if (root) stack.length = 0;
  else if (replace) stack.pop();
  else if (stack.length) stack[stack.length - 1].saved = capture(); // to come back to the same place
  stack.push({ name, params });
  return show(stack[stack.length - 1]);
}

export function back() {
  if (stack.length <= 1) return false;
  stack.pop();
  const route = stack[stack.length - 1];
  route.place = route.saved || null;
  route.saved = null;
  show(route);
  return true;
}

export function reload() { const r = currentRoute(); if (r) show(r); }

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
async function show(route) {
  const mine = ++seq;
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const el = document.createElement('main');
  el.className = 'view';
  container.replaceWith(el);
  container = el;
  const view = views.get(route.name);
  for (const fn of listeners) fn(route, view);
  let result;
  try { result = await view.render(el, route.params || {}); }
  catch (err) { console.error(err); if (mine === seq) el.replaceChildren(errorState(err)); }
  if (mine !== seq) { if (typeof result === 'function') result(); return; }
  if (typeof result === 'function') cleanup = result;
  if (!document.querySelector('[data-nav-scope]') || el.closest('[data-nav-scope]')) focusFirst(el);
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
  stack.push({ name, params });
  return show(stack[stack.length - 1]);
}

export function back() {
  if (stack.length <= 1) return false;
  stack.pop();
  show(stack[stack.length - 1]);
  return true;
}

export function reload() { const r = currentRoute(); if (r) show(r); }

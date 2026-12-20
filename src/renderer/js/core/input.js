// Remote, keyboard and gamepad input mapped to app actions.
// Bluetooth TV remotes pair with Windows as HID keyboards (arrows, Enter, Back,
// media keys) or as XInput/DirectInput gamepads; both paths land here.
import * as focus from './focus.js';

const DEFAULT_KEYMAP = {
  up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
  select: ['Enter', 'NumpadEnter', ' '], back: ['Escape', 'Backspace', 'BrowserBack', 'GoBack'],
  home: ['BrowserHome', 'Home'], playPause: ['MediaPlayPause', 'k'], menu: ['ContextMenu', 'm']
};

let keymap = DEFAULT_KEYMAP;
const handlers = [];          // stack of { action => handled? } from views/overlays
let learner = null;
const listeners = new Set();  // raw input listeners (settings > remote test)

export function setKeymap(map) { keymap = { ...DEFAULT_KEYMAP, ...(map || {}) }; }
export function getKeymap() { return keymap; }

// Push a handler; return a function that removes it. Latest handler wins.
export function pushHandler(fn) { handlers.push(fn); return () => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); }; }
export function learnNext() { return new Promise(resolve => { learner = resolve; }); }
export function onRaw(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function actionFor(key, code) {
  for (const [action, keys] of Object.entries(keymap)) if (keys.includes(key) || keys.includes(code)) return action;
  return null;
}

export function dispatch(action, source = 'key') {
  for (let i = handlers.length - 1; i >= 0; i--) {
    const res = handlers[i](action, source);
    if (res === true) return true;
    if (res === 'stop') return false;
  }
  if (['up', 'down', 'left', 'right'].includes(action)) return focus.move(action);
  if (action === 'select') { const el = focus.current(); if (el) { el.click(); return true; } }
  return false;
}

function isTextField(el) { return el && (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range'].includes(el.type) || el.tagName === 'TEXTAREA'); }

window.addEventListener('keydown', e => {
  if (learner) { e.preventDefault(); const r = learner; learner = null; r(e.key === 'Unidentified' ? e.code : e.key); return; }
  document.body.classList.add('using-remote');
  const action = actionFor(e.key, e.code);
  for (const fn of listeners) fn({ key: e.key, code: e.code, action });
  if (!action) return;

  const field = isTextField(document.activeElement);
  // Let text fields keep typing keys; only arrows up/down and Escape leave them.
  if (field && (action === 'select' && e.key === ' ' || action === 'back' && e.key === 'Backspace' || action === 'left' || action === 'right' || (action === 'menu' || action === 'playPause') && e.key.length === 1 || action === 'home' && e.key === 'Home')) return;

  e.preventDefault();
  if (e.repeat && action === 'select') return;
  dispatch(action);
}, true);

window.addEventListener('mousemove', () => document.body.classList.remove('using-remote'), { passive: true });


// ---- Gamepad (Xbox / generic "standard" mapping) ----
// Windows does not pass the Xbox (Guide) button to apps, so View works as Home.
const PAD = { 12: 'up', 13: 'down', 14: 'left', 15: 'right', 0: 'select', 1: 'back', 9: 'menu', 8: 'home', 16: 'home', 2: 'playPause' };
const held = new Map();
let polling = false;

function poll(t) {
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  if (!pads.length) { polling = false; return; }
  // While a streaming window has focus, the controller belongs to that window.
  if (!document.hasFocus()) { held.clear(); requestAnimationFrame(poll); return; }
  for (const pad of pads) {
    const active = new Set();
    pad.buttons.forEach((b, i) => { if (b.pressed && PAD[i]) active.add(PAD[i]); });
    const [x = 0, y = 0] = pad.axes;
    if (x < -0.55) active.add('left'); if (x > 0.55) active.add('right');
    if (y < -0.55) active.add('up'); if (y > 0.55) active.add('down');
    for (const action of active) {
      const key = pad.index + action;
      const since = held.get(key);
      if (since === undefined) { held.set(key, t + 380); fire(action); }
      else if (t >= since && ['up', 'down', 'left', 'right'].includes(action)) { held.set(key, t + 110); fire(action); }
    }
    for (const key of [...held.keys()]) if (key.startsWith(String(pad.index)) && !active.has(key.slice(String(pad.index).length))) held.delete(key);
  }
  requestAnimationFrame(poll);
}

function fire(action) {
  document.body.classList.add('using-remote');
  for (const fn of listeners) fn({ key: `Gamepad ${action}`, code: 'gamepad', action });
  dispatch(action, 'gamepad');
}

window.addEventListener('gamepadconnected', () => { if (!polling) { polling = true; requestAnimationFrame(poll); } });

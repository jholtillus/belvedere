// Remote, keyboard and gamepad input mapped to app actions.
// Bluetooth TV remotes pair with Windows as HID keyboards (arrows, Enter, Back,
// media keys) or as XInput/DirectInput gamepads; both paths land here.
import * as focus from './focus.js';
import { api } from './bridge.js';

const DEFAULT_KEYMAP = {
  up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
  select: ['Enter', 'NumpadEnter', ' '], back: ['Escape', 'Backspace', 'BrowserBack', 'GoBack'],
  home: ['BrowserHome', 'Home'], playPause: ['MediaPlayPause', 'k'], menu: ['ContextMenu', 'm'],
  blackout: ['F7', 'Pad6'], mute: ['F8', 'Pad7'], // quick buttons; "PadN" is controller button N
  save: ['F6', 'Pad5'],                            // Save to My List (RB)
  hide: ['F9', 'Pad3']                             // Hide title (Y)
};

// Quick buttons are carried out by the main process so they cover streaming
// windows too. It reports the state back; while the screen is black, any
// controller button lifts it (keys are handled before they reach this page).
const QUICK = new Set(['blackout', 'mute']);
let quickState = { blackout: false, muted: false };
const quickApi = () => api.quick || null;
export function onQuickState(fn) {
  const q = quickApi();
  if (q) q.onState(st => { quickState = st; fn(st); });
}

// Controller buttons by number, for labels (standard mapping).
export const PAD_LABELS = { 0: 'A', 1: 'B', 2: 'X', 3: 'Y', 4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT', 8: 'View', 9: 'Menu', 10: 'Left stick press', 11: 'Right stick press', 12: 'D-pad up', 13: 'D-pad down', 14: 'D-pad left', 15: 'D-pad right', 16: 'Xbox' };
// Buttons Belvedere needs for moving around, which can't be reassigned.
export const PAD_RESERVED = new Set([0, 1, 8, 9, 12, 13, 14, 15, 16]);
export function keyLabel(k) {
  const m = /^Pad(\d+)$/.exec(k);
  if (m) return PAD_LABELS[m[1]] || `Button ${m[1]}`;
  return k === ' ' ? 'Space' : k;
}

let keymap = DEFAULT_KEYMAP;
const handlers = [];          // stack of { action => handled? } from views/overlays
let learner = null;
const listeners = new Set();  // raw input listeners (settings > remote test)

export function setKeymap(map) { keymap = { ...DEFAULT_KEYMAP, ...(map || {}) }; }
export function getKeymap() { return keymap; }

// Push a handler; return a function that removes it. Latest handler wins.
export function pushHandler(fn) { handlers.push(fn); return () => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); }; }
export function learnNext() {
  const q = api.quick;
  if (q && q.learning) q.learning(true).catch(() => {});
  return new Promise(resolve => {
    learner = key => { if (q && q.learning) q.learning(false).catch(() => {}); resolve(key); };
  });
}
export function onRaw(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function actionFor(key, code) {
  for (const [action, keys] of Object.entries(keymap)) if (keys.includes(key) || keys.includes(code)) return action;
  return null;
}

export function dispatch(action, source = 'key') {
  const q = quickApi();
  const sync = st => { if (st && typeof st === 'object') quickState = st; };
  if (q && QUICK.has(action)) { if (gameRunning || Date.now() < quickQuietUntil) return true; q.press(action).then(sync, () => {}); return true; }
  // A press that only lifts the black screen; the answer also corrects a stale state.
  if (q && quickState.blackout) { q.press('lift').then(sync, () => {}); return true; }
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
  document.body.classList.add('using-remote'); focus.remoteUsed();
  // The PIN pad takes digits, Backspace and Delete itself (Backspace is otherwise Back).
  if (document.querySelector('[data-pin-pad]') && (/^\d$/.test(e.key) || e.key === 'Backspace' || e.key === 'Delete')) return;
  const action = actionFor(e.key, e.code);
  for (const fn of listeners) fn({ key: e.key, code: e.code, action });
  if (!action) return;

  const field = isTextField(document.activeElement);
  // Let text fields keep typing keys; only arrows up/down and Escape leave them.
  if (field && (action === 'select' && e.key === ' ' || action === 'back' && e.key === 'Backspace' || action === 'left' || action === 'right' || (action === 'menu' || action === 'playPause') && e.key.length === 1 || action === 'home' && e.key === 'Home')) return;

  e.preventDefault();
  if (e.repeat && action === 'select') return;
  try { dispatch(action); } catch (err) { console.error(err); }
}, true);

window.addEventListener('mousemove', () => { document.body.classList.remove('using-remote'); document.querySelectorAll('.is-focused').forEach(el => el.classList.remove('is-focused')); }, { passive: true });


// ---- Gamepad (Xbox / generic "standard" mapping) ----
// Windows does not pass the Xbox (Guide) button to apps, so View works as Home.
const PAD = { 12: 'up', 13: 'down', 14: 'left', 15: 'right', 0: 'select', 1: 'back', 9: 'menu', 8: 'home', 16: 'home', 2: 'playPause' };
const held = new Map();
const rawHeld = new Set(); // "pad:button" currently down, to see fresh presses
// A controller button set to an action in Settings (keymap entries like "Pad6").
function padAction(i) {
  for (const [action, keys] of Object.entries(keymap)) if (keys.includes(`Pad${i}`)) return action;
  return null;
}
let polling = false;
let away = false; // a streaming window had the controller
// While a game is running (its emulator in front), holding View + Menu + LB + RB
// for a second quits it.
let gameRunning = false, comboSince = null;
// The quit combination includes LB and RB, which can be set to Mute or the
// black screen: those wait a few seconds after a game ends.
let quickQuietUntil = 0;
if (api.games && api.games.onState) api.games.onState(st => {
  const was = gameRunning;
  gameRunning = Boolean(st && st.running); comboSince = null;
  if (was && !gameRunning) quickQuietUntil = Date.now() + 4000;
});
function quitCombo(pads, t) {
  if (!gameRunning) return;
  // View 8, Menu 9, LB 4, RB 5 (the main process also watches for this, through XInput)
  const down = pads.some(p => [8, 9, 4, 5].every(i => p.buttons[i] && p.buttons[i].pressed));
  if (!down) { comboSince = null; return; }
  if (comboSince === null) comboSince = t;
  else if (t - comboSince > 1000 && comboSince !== -1) { comboSince = -1; api.games.quit().catch(() => {}); }
}
// How often: every frame while the controller is in use; 30 times a second once
// it has been still for two seconds; 4 times a second while another window (a
// streaming service, a game) has it. Animation frames stop while the window is
// covered (the black screen), so a timer is used then: the controller must
// still be able to lift it.
let lastInput = 0;
const later = ms => setTimeout(() => poll(performance.now()), ms);
// The loop never stops: a controller can vanish from this window for a moment
// (while a streaming window is in front, or a Bluetooth hiccup) without a new
// "connected" event when it returns. With no controller it checks twice a second.
function poll(t) {
  try { readPads(t); } catch (err) { console.error(err); } // one bad press must not end the loop
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  if (!pads.length) { held.clear(); later(500); return; }
  if (!document.hasFocus()) later(250);
  else if (t - lastInput > 2000 || document.hidden) later(33);
  else requestAnimationFrame(poll);
}

// Just after a game closes, the controller is ignored for a few seconds: the
// buttons that closed it, and any pressed while the emulator shut down, are not
// taken as presses in Belvedere. Buttons still held after that count only once
// let go and pressed again.
let lockedUntil = 0;
if (api.games && api.games.onState) {
  let wasRunning = false;
  api.games.onState(st => {
    if (st.closing) lockedUntil = performance.now() + 15000; // until it has closed
    else if (wasRunning && !st.running) lockedUntil = performance.now() + 3000;
    wasRunning = Boolean(st.running);
  });
}

function readPads(t) {
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter(Boolean) : [];
  if (!pads.length) return;
  if (t < lockedUntil) { held.clear(); away = true; return; }
  // While a streaming window has focus, the controller belongs to that window.
  // Buttons still down when Belvedere gets it back (the Back that closed a YouTube
  // video) are not new presses: they count only once let go and pressed again.
  if (!document.hasFocus()) { held.clear(); away = true; quitCombo(pads, t); return; }
  if (away) {
    away = false;
    for (const pad of pads) {
      pad.buttons.forEach((b, i) => {
        if (!b.pressed) return;
        rawHeld.add(`${pad.index}:${i}`);
        const action = padAction(i) || PAD[i];
        if (action) held.set(pad.index + action, Infinity);
      });
      const [x = 0, y = 0] = pad.axes;
      if (x < -0.55) held.set(pad.index + 'left', Infinity); if (x > 0.55) held.set(pad.index + 'right', Infinity);
      if (y < -0.55) held.set(pad.index + 'up', Infinity); if (y > 0.55) held.set(pad.index + 'down', Infinity);
    }
    return;
  }
  if (pads.some(p => p.buttons.some(b => b.pressed) || p.axes.some(a => Math.abs(a) > 0.3))) lastInput = t;
  for (const pad of pads) {
    const active = new Set();
    let learned = false;
    pad.buttons.forEach((b, i) => {
      const id = `${pad.index}:${i}`;
      if (!b.pressed) { rawHeld.delete(id); return; }
      const fresh = !rawHeld.has(id);
      rawHeld.add(id);
      if (fresh && learner) { const r = learner; learner = null; learned = true; r(`Pad${i}`); return; }
      const custom = padAction(i);
      if (custom) active.add(custom); else if (PAD[i]) active.add(PAD[i]);
    });
    if (learned) continue;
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
  }


function fire(action) {
  document.body.classList.add('using-remote'); focus.remoteUsed();
  for (const fn of listeners) fn({ key: `Gamepad ${action}`, code: 'gamepad', action });
  dispatch(action, 'gamepad');
}

const startPolling = () => { if (!polling) { polling = true; poll(performance.now()); } };
window.addEventListener('gamepadconnected', startPolling);
startPolling();

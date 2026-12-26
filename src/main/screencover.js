'use strict';
// Blacks out the other screens while Belvedere is up (Settings → Display), so a
// desk monitor beside the TV doesn't light the room. Each other screen gets a
// black window that never takes focus. Moving the mouse lifts it at once; it
// comes back once the mouse has been still for the chosen time and the PC isn't
// being used with the keyboard elsewhere. With "Also turn down the monitor", the
// monitor's own brightness is set to 0 while it is covered (DDC/CI, if the monitor
// allows it) and put back when the cover lifts.
const { BaseWindow, BrowserWindow, screen, powerMonitor, app } = require('electron');
const helper = require('./winhelper');
const store = require('./store');
const log = require('./logger');

let getWin = () => null;
let isGameRunning = () => false;
const covers = new Map(); // display id → BrowserWindow
let shown = false;
let lastCursor = null;
let lastMove = 0;
let timer = null;

const prefs = () => ({ coverOthers: true, coverAfter: 60, coverDim: false, ...(store.get('display') || {}) });

function belvedereDisplay() {
  const win = getWin();
  if (!win || win.isDestroyed()) return null;
  return screen.getDisplayMatching(win.getBounds());
}
const otherDisplays = () => { const own = belvedereDisplay(); return own ? screen.getAllDisplays().filter(d => d.id !== own.id) : []; };
function belvedereUp() {
  const win = getWin();
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
}
// A Belvedere window (its own, a service, a review page) has the keyboard.
const belvedereFocused = () => Boolean(BrowserWindow.getFocusedWindow());

// A little past the screen's edges, set twice: between screens with different
// scaling Windows sizes a window for the old screen's scaling on the first call,
// which left a strip showing.
const over = d => ({ x: d.bounds.x - 4, y: d.bounds.y - 4, width: d.bounds.width + 8, height: d.bounds.height + 8 });
function place(w, d) { const b = over(d), c = w.getBounds(); if (c.x === b.x && c.y === b.y && c.width === b.width && c.height === b.height) return; w.setBounds(b); w.setBounds(b); }
function coverFor(display) {
  let w = covers.get(display.id);
  if (w && !w.isDestroyed()) return w;
  // A plain black window: no web page, so no page process behind it.
  w = new BaseWindow({
    ...over(display), show: false, frame: false, enableLargerThanScreen: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false, backgroundColor: '#000000', title: 'Belvedere screen cover'
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true);
  w.on('closed', () => { if (covers.get(display.id) === w) covers.delete(display.id); });
  covers.set(display.id, w);
  return w;
}

function show() {
  const list = otherDisplays();
  if (!list.length) return;
  for (const d of list) { const w = coverFor(d); if (!w.isVisible()) w.showInactive(); place(w, d); }
  // Covers for screens that are gone, or that Belvedere is now on.
  const keep = new Set(list.map(d => d.id));
  for (const [id, w] of covers) if (!keep.has(id) && !w.isDestroyed()) w.hide();
  const first = !shown;
  shown = true;
  if (first && prefs().coverDim) dim(list);
}

function hide() {
  for (const w of covers.values()) if (!w.isDestroyed() && w.isVisible()) w.hide();
  if (shown) restore();
  shown = false;
}

// A streaming service's window is open: the covers are put up as it opens (while
// its page loads) and then left exactly as they are until it closes. A window
// appearing or going on another screen while a video plays can make Windows
// redraw the video's screen (a black blink), so nothing changes then.
let serviceWas = false;
const serviceOpen = () => {
  const services = require('./services');
  return BrowserWindow.getAllWindows().some(w => !w.isDestroyed() && w.isVisible() && services.serviceIdOf(w.webContents));
};

function tick() {
  const p = prefs();
  const svc = serviceOpen();
  if (svc) {
    if (!serviceWas && p.coverOthers && !shown) show();
    serviceWas = true;
    lastCursor = screen.getCursorScreenPoint();
    return;
  }
  if (serviceWas) { serviceWas = false; lastMove = Date.now(); } // back in Belvedere: counted from now
  if (!p.coverOthers || !belvedereUp()) { hide(); return; }
  const now = Date.now();
  const c = screen.getCursorScreenPoint();
  const moved = lastCursor && (Math.abs(c.x - lastCursor.x) > 2 || Math.abs(c.y - lastCursor.y) > 2);
  lastCursor = c;
  if (moved) { lastMove = now; hide(); return; }
  if (shown) return; // screens that change are followed by their events (init)
  const still = (now - lastMove) / 1000 >= p.coverAfter;
  // Typing in another program (with the mouse still) keeps it lifted; Belvedere's
  // own remote presses and games don't.
  const elsewhereIdle = belvedereFocused() || isGameRunning() || powerMonitor.getSystemIdleTime() >= p.coverAfter;
  if (still && elsewhereIdle) show();
}

// Belvedere brought up: cover straight away.
function belvedereShown() {
  const p = prefs();
  if (!p.coverOthers) return;
  lastMove = 0;
  lastCursor = screen.getCursorScreenPoint();
  show();
}

// ---------- Monitor brightness (DDC/CI) ----------
// Read and set by Belvedere's Windows helper (winhelper.js).
const waiting = new Map(); // "x y" → resolve
let listening = false;
const send = line => helper.send(line);
const get = (x, y) => new Promise(resolve => {
  if (!listening) {
    listening = true;
    helper.onLine(line => {
      const m = /^DDC (-?\d+) (-?\d+) (-?\d+)/.exec(line);
      const fn = m && waiting.get(`${m[1]} ${m[2]}`);
      if (fn) { waiting.delete(`${m[1]} ${m[2]}`); fn(Number(m[3])); }
    });
  }
  if (!send(`DDC GET ${x} ${y}`)) return resolve(-1);
  waiting.set(`${x} ${y}`, resolve);
  setTimeout(() => { if (waiting.has(`${x} ${y}`)) { waiting.delete(`${x} ${y}`); resolve(-1); } }, 4000);
});
// A point inside a screen, in physical pixels.
const pointIn = d => { const r = screen.dipToScreenRect(null, d.bounds); return { x: r.x + Math.floor(r.width / 2), y: r.y + Math.floor(r.height / 2) }; };

// Brightness to put back, kept in the settings so it survives a crash.
const saved = () => store.get('screenBrightness') || {};
async function dim(list) {
  for (const d of list) {
    const { x, y } = pointIn(d); const key = `${x},${y}`;
    if (saved()[key] == null) {
      const v = await get(x, y);
      if (v < 0) { log.warn('screen cover: this monitor does not take brightness from the PC (DDC/CI)'); continue; }
      store.set('screenBrightness', { ...saved(), [key]: v });
    }
    if (shown) send(`DDC SET ${x} ${y} 0`);
  }
}
function restore() {
  const s = saved();
  for (const [key, v] of Object.entries(s)) { const [x, y] = key.split(','); send(`DDC SET ${x} ${y} ${v}`); }
  if (Object.keys(s).length) store.set('screenBrightness', {});
}

function init(getter, gameRunning) {
  getWin = getter;
  isGameRunning = gameRunning;
  restore(); // left turned down by a crash
  const onShow = () => setTimeout(belvedereShown, 300);
  const watchWin = () => {
    const win = getWin();
    if (!win || win.isDestroyed() || win.__coverWatched) return;
    win.__coverWatched = true;
    win.on('show', onShow); win.on('restore', onShow);
    win.on('minimize', hide); win.on('hide', hide);
    win.on('moved', () => { if (shown) show(); }); // onto another screen
    win.once('ready-to-show', onShow);
    win.webContents.once('did-finish-load', onShow);
    win.once('closed', () => { hide(); for (const w of covers.values()) if (!w.isDestroyed()) w.destroy(); });
  };
  timer = setInterval(() => { watchWin(); try { tick(); } catch (e) { log.warn(`screen cover: ${e.message}`); } }, 300);
  screen.on('display-removed', () => { for (const [id, w] of covers) if (!screen.getAllDisplays().some(d => d.id === id) && !w.isDestroyed()) w.destroy(); if (shown) show(); });
  for (const ev of ['display-added', 'display-metrics-changed']) screen.on(ev, () => { if (shown) setTimeout(show, 500); });
  powerMonitor.on('lock-screen', hide);
  app.on('before-quit', () => { clearInterval(timer); hide(); for (const w of covers.values()) if (!w.isDestroyed()) w.destroy(); });
}

// Settings changed: apply at once.
function refresh() { const p = prefs(); if (!p.coverOthers) hide(); else if (!p.coverDim && shown) restore(); else if (p.coverDim && shown) dim(otherDisplays()); }

module.exports = { init, refresh, show: belvedereShown, hide };

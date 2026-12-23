'use strict';
// Which screen Belvedere opens on (Settings → Display). The choice is kept by the
// screen's id, with its name and resolution as a fallback, since Windows can
// renumber screens after a driver update or a reconnect. If the chosen screen
// isn't connected, Belvedere opens on the main screen and moves over as soon as
// it is. Screens with different resolutions and scaling (a 4K TV beside a
// 1080p monitor) are handled by Windows' own scaling: positions here are in the
// screen's scaled units.
const { screen } = require('electron');
const store = require('./store');

const pref = () => (store.get('display') || {}).monitor || null;
const pixels = d => ({ width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) });

// Screens left to right, numbered as Windows' Display settings usually shows them.
function all() {
  return screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
}

// The chosen screen if it is connected, else null.
function chosen(p = pref()) {
  if (!p) return null;
  const list = all();
  return list.find(d => String(d.id) === String(p.id))
    || list.find(d => p.label && d.label === p.label && pixels(d).width === p.width && pixels(d).height === p.height)
    || null;
}

const target = () => chosen() || screen.getPrimaryDisplay();

// A window's size and place centred on a screen, kept inside its work area.
function boundsOn(display, { width = 1600, height = 900 } = {}) {
  const wa = display.workArea;
  const w = Math.min(width, wa.width - 40), h = Math.min(height, wa.height - 40);
  return { x: wa.x + Math.round((wa.width - w) / 2), y: wa.y + Math.round((wa.height - h) / 2), width: w, height: h };
}

// Moves a window onto a screen, in or out of full screen as it was.
function moveTo(win, display, fullscreen = win.isFullScreen()) {
  if (!win || win.isDestroyed()) return Promise.resolve();
  const place = () => {
    const b = boundsOn(display);
    // Twice: between screens with different scaling, Windows sizes the window for
    // the old screen's scaling on the first call.
    win.setBounds(b); win.setBounds(b);
    if (fullscreen) win.setFullScreen(true);
  };
  if (!win.isFullScreen()) { place(); return Promise.resolve(); }
  return new Promise(resolve => {
    const go = () => { clearTimeout(t); setTimeout(() => { place(); resolve(); }, 50); };
    const t = setTimeout(() => { win.off('leave-full-screen', go); go(); }, 1200);
    win.once('leave-full-screen', go);
    win.setFullScreen(false);
  });
}

function list(win) {
  const current = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).id : null;
  const primary = screen.getPrimaryDisplay().id;
  const pick = chosen();
  return all().map((d, i) => ({
    id: String(d.id), number: i + 1, label: d.label || '', ...pixels(d), scale: d.scaleFactor,
    primary: d.id === primary, current: d.id === current, chosen: pick ? d.id === pick.id : d.id === primary
  }));
}

// id: a screen's id, or null for the main screen.
function choose(id, win) {
  const d = id == null ? null : all().find(x => String(x.id) === String(id));
  if (id != null && !d) throw new Error('NO_SUCH_DISPLAY');
  store.update('display', s => ({ ...s, monitor: d ? { id: String(d.id), label: d.label || '', ...pixels(d) } : null }));
  return moveTo(win, d || screen.getPrimaryDisplay()).then(() => list(win));
}

// Follows the chosen screen when it is connected while Belvedere is open.
function watch(getWin) {
  screen.on('display-added', () => setTimeout(() => {
    const win = getWin(), d = chosen();
    if (win && !win.isDestroyed() && d && screen.getDisplayMatching(win.getBounds()).id !== d.id) moveTo(win, d);
  }, 1500));
}

module.exports = { target, boundsOn, moveTo, list, choose, watch };

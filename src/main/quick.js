'use strict';
// Quick buttons for ads that get through: black screen and mute. Both work
// over everything Belvedere shows, streaming windows included, and the same
// button turns them off again.
//  - Black screen: a black, always-on-top window over the display Belvedere is
//    on. It never takes focus, so the remote keeps talking to the window
//    underneath; any other button also lifts it.
//  - Mute: mutes every page Belvedere has open (and any opened while muted).
const { app, BrowserWindow, screen, webContents } = require('electron');

let cover = null;     // the black window, made on the first press and reused
let blackout = false;
let muted = false;
let notify = () => {};
let learning = false; // Settings is waiting for a button to assign: let keys through

function init(send) {
  notify = send;
  app.on('web-contents-created', (_e, wc) => { if (muted) wc.setAudioMuted(true); });
}

function displayFor(win) {
  const ref = win && !win.isDestroyed() ? win : BrowserWindow.getFocusedWindow();
  return ref ? screen.getDisplayMatching(ref.getBounds()) : screen.getPrimaryDisplay();
}

function makeCover() {
  cover = new BrowserWindow({
    show: false, frame: false, transparent: false, backgroundColor: '#000000', focusable: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false }
  });
  cover.setAlwaysOnTop(true, 'screen-saver');
  cover.setVisibleOnAllWorkspaces(true);
  cover.setIgnoreMouseEvents(false);
  cover.loadURL('data:text/html,<html style="background:%23000;cursor:none"></html>');
  cover.on('closed', () => { cover = null; blackout = false; });
}

// A little larger than the screen on every side: Windows can leave a thin edge
// uncovered (display scaling rounds the window's size, and a frameless window
// keeps an invisible border), and the picture showed through it.
const overscan = b => ({ x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 });

// Made on the first press: the window shows black at once (its page only hides
// the mouse pointer), so nothing is gained by keeping one from the start.

function setBlackout(on, win) {
  on = Boolean(on);
  if (on === blackout) return state();
  if (!cover) makeCover();
  if (on) {
    cover.setBounds(overscan(displayFor(win).bounds));
    cover.showInactive();
    cover.moveTop();
  } else {
    cover.hide();
  }
  blackout = on;
  notify(state());
  return state();
}

function setMuted(on) {
  muted = Boolean(on);
  for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed()) wc.setAudioMuted(muted);
  for (const wc of webContents.getAllWebContents()) if (!wc.isDestroyed() && wc.getType() === 'window') badge(wc);
  notify(state());
  return state();
}

// A small "Muted" tag in streaming windows, so a mute isn't forgotten. Placed in
// the page's full-screen element when there is one, so it shows over the video.
function badge(wc) {
  const url = wc.getURL();
  if (!/^https:/.test(url)) return;
  wc.executeJavaScript(`(() => {
    const id = '__belvedere_muted';
    let el = document.getElementById(id);
    if (!${muted}) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.textContent = 'Muted';
      el.style.cssText = 'position:fixed;left:24px;bottom:24px;z-index:2147483647;padding:6px 12px;border-radius:999px;'
        + 'background:rgba(11,15,21,.78);color:#f2eadb;font:600 14px/1.2 system-ui,sans-serif;letter-spacing:.04em;pointer-events:none;';
    }
    (document.fullscreenElement || document.body || document.documentElement).appendChild(el);
  })()`, true).catch(() => {});
}

const state = () => ({ blackout, muted });

// Runs a quick action, or lifts the black screen when another button is pressed.
// Returns true when the press was used (and should not reach the page).
function handle(action, win) {
  if (action === 'blackout') { setBlackout(!blackout, win); return true; }
  if (action === 'mute') { setMuted(!muted); return true; }
  if (blackout && action) { setBlackout(false); return true; } // 'lift' or any other button
  return false;
}

module.exports = { overscan, setLearning: on => { learning = Boolean(on); }, isLearning: () => learning, init, setBlackout, setMuted, handle, state, isBlackout: () => blackout, isMuted: () => muted, badge };

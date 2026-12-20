'use strict';
// Preload for streaming-service windows. Exposes nothing to the website.
// When the Xbox controller is the chosen device, it reads the controller with
// the Gamepad API and asks the main process to send real (trusted) keyboard and
// mouse input to the page, so the service's own web player can be driven from
// the sofa. The left stick moves an on-screen pointer; A clicks where it points.
const { ipcRenderer, contextBridge } = require('electron');

// Google's sign-in pages: show the page the same Firefox identity that the
// main process sends in the request headers (see services.js), so Google
// accepts the sign-in. Applies to no other site.
if (/^accounts\.(google|youtube)\.com$/.test(location.hostname)) {
  try {
    contextBridge.executeInMainWorld({
      func: ua => {
        const nav = Navigator.prototype;
        const def = (k, v) => Object.defineProperty(nav, k, { get: () => v, configurable: true });
        def('userAgent', ua);
        def('appVersion', '5.0 (Windows)');
        def('vendor', '');
        def('platform', 'Win32');
        def('oscpu', 'Windows NT 10.0; Win64; x64');
        def('webdriver', false);
        delete nav.userAgentData; // Firefox has no client hints
      },
      args: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0']
    });
  } catch { /* older Electron: the headers alone still apply */ }
}

// Standard mapping (Xbox layout).
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, VIEW: 8, MENU: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
const PRESS = {           // button -> action sent to the main process
  [BTN.UP]: 'up', [BTN.DOWN]: 'down', [BTN.LEFT]: 'left', [BTN.RIGHT]: 'right',
  [BTN.B]: 'back', [BTN.X]: 'playPause', [BTN.Y]: 'fullscreen',
  [BTN.LB]: 'prevControl', [BTN.RB]: 'nextControl', [BTN.VIEW]: 'home', [BTN.MENU]: 'home'
};
const REPEATS = new Set([BTN.UP, BTN.DOWN, BTN.LEFT, BTN.RIGHT, BTN.LB, BTN.RB]);
const DEAD = 0.18;
const POINTER_IDLE_MS = 3000;

let enabled = false;
let quick = {};          // controller button -> 'blackout' | 'mute', set in Settings → Remote
let pointer = { x: 0, y: 0, shownAt: 0 };
let cursor = null;
const held = new Map(); // button -> { since, last }

function showCursor() {
  if (!cursor) {
    cursor = document.createElement('div');
    cursor.setAttribute('aria-hidden', 'true');
    cursor.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;'
      + 'background:rgba(255,255,255,.92);border:3px solid #6EA8FE;box-shadow:0 2px 10px rgba(0,0,0,.6);'
      + 'pointer-events:none;z-index:2147483647;transition:opacity .2s;';
    (document.body || document.documentElement).appendChild(cursor);
  }
  cursor.style.opacity = '1';
  cursor.style.transform = `translate(${pointer.x}px, ${pointer.y}px)`;
}

function hideCursorIfIdle(now) {
  if (cursor && now - pointer.shownAt > POINTER_IDLE_MS) cursor.style.opacity = '0';
}

const pointerActive = now => now - pointer.shownAt < POINTER_IDLE_MS;

// Animation frames stop while the window is covered (the black screen): poll on a timer then.
const nextPoll = () => document.hidden ? setTimeout(poll, 16) : requestAnimationFrame(poll);

function poll() {
  const now = performance.now();
  const pad = [...(navigator.getGamepads ? navigator.getGamepads() : [])].find(p => p && p.connected && p.mapping === 'standard');
  if (pad && document.hasFocus()) {
    // Left stick: pointer, with acceleration toward the edge of the stick.
    const [lx, ly, rx, ry] = pad.axes;
    const mag = Math.hypot(lx, ly);
    if (mag > DEAD) {
      // Keep the pointer inside the page, off the scrollbars (clicks there do nothing).
      const w = document.documentElement.clientWidth || innerWidth, hgt = document.documentElement.clientHeight || innerHeight;
      if (!pointer.x && !pointer.y) { pointer.x = w / 2; pointer.y = hgt / 2; }
      const speed = 4 + 22 * Math.pow((mag - DEAD) / (1 - DEAD), 2);
      pointer.x = Math.max(0, Math.min(w - 1, pointer.x + (lx / mag) * speed));
      pointer.y = Math.max(0, Math.min(hgt - 1, pointer.y + (ly / mag) * speed));
      pointer.shownAt = now;
      showCursor();
      ipcRenderer.send('pad:pointer', Math.round(pointer.x), Math.round(pointer.y));
    } else hideCursorIfIdle(now);
    // Right stick: scroll.
    if (Math.abs(ry) > DEAD || Math.abs(rx) > DEAD) ipcRenderer.send('pad:scroll', Math.round(pointer.x || innerWidth / 2), Math.round(pointer.y || innerHeight / 2), Math.round(rx * 40), Math.round(ry * 40));

    pad.buttons.forEach((b, i) => {
      const state = held.get(i);
      if (!b.pressed) { held.delete(i); return; }
      if (!state) {
        held.set(i, { since: now, last: now });
        if (quick[i]) ipcRenderer.send('pad:action', quick[i]);
        else if (i === BTN.A) ipcRenderer.send('pad:action', pointerActive(now) ? 'click' : 'select', Math.round(pointer.x), Math.round(pointer.y));
        else if (PRESS[i]) ipcRenderer.send('pad:action', PRESS[i]);
      } else if (REPEATS.has(i) && now - state.since > 400 && now - state.last > 110) {
        state.last = now;
        ipcRenderer.send('pad:action', PRESS[i]);
      }
    });
  }
  nextPoll();
}

ipcRenderer.invoke('pad:config').then(cfg => {
  enabled = Boolean(cfg && cfg.enabled);
  quick = (cfg && cfg.quick) || {};
  if (enabled) requestAnimationFrame(poll);
}).catch(() => {});

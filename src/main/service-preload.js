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

// ---- Ad watcher (see ads.js) ----
// Most services mark an ad on the player with a short label and a countdown
// ("Ad 1 of 2 · 0:24", "Ad · 0:15", "Your video will resume in 0:30"). While a
// large video is on screen, this looks for such a label and reports it, with
// the time left, to the main process, which mutes and covers the ad.
const TIME = /(?:^|[^\d:])(\d{1,2}):([0-5]\d)(?![\d:])/g;
const SECS = /\b(\d{1,3})\s*(?:s|sec|secs|seconds)\b/i;
const AD_WORD = /(?:^|[^A-Za-z])(Ad|ad|Ads|ADS|Advertisement|ADVERTISEMENT|Commercial|COMMERCIAL|Sponsored)(?![A-Za-z])/;
const AD_UPPER = /(?:^|[^A-Za-z])AD(?![A-Za-z])/;   // "AD" is also Audio Description: only with a countdown in the same text
const STRONG = /\b(?:ads?|ad break)\s+\d+\s+(?:of|\/)\s+\d+\b|\b(?:video|show|program|programme|content|episode|movie)\s+will\s+(?:resume|start|begin|play)\b|\bad break\b|\bcommercial break\b/i;
const NOT_AD = /audio desc|add to|download|adult/i;

function seconds(text) {
  const times = [...String(text).matchAll(TIME)].map(m => Number(m[1]) * 60 + Number(m[2]));
  if (times.length >= 2 && /\d\s*\/\s*\d/.test(text)) return Math.max(0, times[1] - times[0]); // "0:05 / 0:30"
  if (times.length) return Math.min(...times);
  const s = SECS.exec(text);
  return s ? Number(s[1]) : null;
}

const visibleEl = el => {
  try { if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false; } catch { /* older Chromium */ }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
};

function bigVideo() {
  const area = innerWidth * innerHeight;
  return [...document.querySelectorAll('video')].find(v => {
    const r = v.getBoundingClientRect();
    return v.readyState >= 2 && r.width * r.height > area * 0.3;
  }) || null;
}

// Short text near a node: the node's element, or a small parent around it.
function around(el) {
  let best = el;
  for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
    const t = (p.innerText || '').trim();
    if (t.length > 70) break;
    best = p;
  }
  return (best.innerText || best.textContent || '').trim().replace(/\s+/g, ' ');
}

function detectAd() {
  const video = bigVideo();
  if (!video) return null;
  // YouTube marks the player itself while an ad plays.
  const yt = document.querySelector('.html5-video-player.ad-showing');
  if (yt) {
    const label = yt.querySelector('.ytp-ad-duration-remaining, .ytp-ad-preview-text, .ytp-ad-text');
    const left = label ? seconds(label.textContent) : null;
    const v = yt.querySelector('video');
    return { text: 'YouTube ad', remaining: left ?? (v && v.duration ? Math.round(v.duration - v.currentTime) : null) };
  }
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const own = n.nodeValue.trim();
    if (!own || own.length > 50 || NOT_AD.test(own)) continue;
    const word = AD_WORD.test(own), upper = AD_UPPER.test(own), strong = STRONG.test(own);
    if (!word && !upper && !strong) continue;
    const el = n.parentElement;
    if (!el || el.closest('nav, header, select, [role=menu], [role=menubar]') || !visibleEl(el)) continue;
    if (/\s/.test(own) && document.title.includes(own)) continue; // the programme's own name ("Ad Astra")
    if (upper && !word && !strong && seconds(own) === null) continue;
    const text = around(el);
    if (NOT_AD.test(text)) continue;
    const left = seconds(text);
    if (left !== null || strong) return { text: text.slice(0, 80), remaining: left };
  }
  return null;
}

let adOn = false, hits = 0, misses = 0, lastSent = '';
function watchAds() {
  const found = detectAd();
  if (found) { hits++; misses = 0; } else { misses++; hits = 0; }
  // Two sightings in a row start the cover; about two seconds without one ends it.
  if (!adOn && hits >= 2) adOn = true;
  else if (adOn && misses >= 3) adOn = false;
  const report = adOn ? { ad: true, remaining: found ? found.remaining : null, text: found ? found.text : '' } : { ad: false };
  const key = JSON.stringify(report);
  if (key !== lastSent && (found || !adOn)) { lastSent = key; ipcRenderer.send('ad:state', report); }
  setTimeout(watchAds, 700);
}

ipcRenderer.invoke('ad:config').then(cfg => {
  if (!cfg || !cfg.enabled) return;
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => setTimeout(watchAds, 1500), { once: true });
  else setTimeout(watchAds, 1500);
}).catch(() => {});

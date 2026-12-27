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

// Players built from web components (Disney+, HBO Max) can hide their controls,
// ad label included, in closed shadow roots. Keep every shadow root open so the
// ad watcher below can read the label. Changes nothing the viewer sees.
if (!/(^|\.)(google|youtube)\.com$/.test(location.hostname)) {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const attach = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) { return attach.call(this, { ...(init || {}), mode: 'open' }); };
      }
    });
  } catch { /* older Electron */ }
}

// ---- YouTube ----
// Belvedere changes nothing in YouTube's video data and blocks none of its
// requests (YouTube stalls playback when it detects either). Ads are covered
// (ads.js) and skipped when YouTube offers it (below).
const IS_YOUTUBE = /(^|\.)youtube\.com$/.test(location.hostname) && !/^accounts\./.test(location.hostname);

// "Video paused. Continue watching?": YouTube pauses after a long time without
// a key or mouse press, which a TV doesn't give it. It reads the time of the
// last press from window._lact; that is kept current, and the question is
// answered Yes if it is asked anyway (below).
if (IS_YOUTUBE) {
  try {
    contextBridge.executeInMainWorld({ func: () => { const now = () => { try { window._lact = Date.now(); } catch { /* not yet */ } }; now(); setInterval(now, 30000); } });
  } catch { /* older Electron */ }
}

// YouTube's page is left as the browser made it: none of its built-in
// functions are replaced. YouTube checks that the player runs in an unaltered
// browser, and when the check fails its servers stop sending video after about
// a minute (the picture stops or goes black, the page looks fine).

// ---- YouTube: highest quality (Settings → Streaming) ----
// Automatic, or held at 1440p or 1080p, which are far lighter to decode than 4K.
if (IS_YOUTUBE) {
  let limit = 'auto';
  try { limit = String(ipcRenderer.sendSync('svc:ytQuality') || 'auto'); } catch { /* automatic */ }
  if (limit !== 'auto') {
    try {
      contextBridge.executeInMainWorld({
        func: max => {
          const ORDER = ['highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720', 'large', 'medium', 'small', 'tiny'];
          setInterval(() => {
            try {
              const p = document.getElementById('movie_player');
              if (!p || typeof p.getAvailableQualityLevels !== 'function') return;
              const levels = p.getAvailableQualityLevels();
              const best = levels.find(l => ORDER.indexOf(l) >= ORDER.indexOf(max));
              const now = p.getPlaybackQuality();
              if (!best || ORDER.indexOf(now) >= ORDER.indexOf(best)) return;
              if (p.setPlaybackQualityRange) p.setPlaybackQualityRange(best, best);
              if (p.setPlaybackQuality) p.setPlaybackQuality(best);
            } catch { /* next time */ }
          }, 1500);
        },
        args: [limit]
      });
    } catch { /* older Electron */ }
  }
}

// Standard mapping (Xbox layout).
const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, VIEW: 8, MENU: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };
const PRESS = {           // button -> action sent to the main process
  [BTN.UP]: 'up', [BTN.DOWN]: 'down', [BTN.LEFT]: 'left', [BTN.RIGHT]: 'right',
  [BTN.B]: 'back', [BTN.X]: 'playPause', [BTN.Y]: 'fullscreen',
  // Menu (the Start button) is play / pause, the Space bar every service uses; View closes the service.
  [BTN.LB]: 'prevControl', [BTN.RB]: 'nextControl', [BTN.VIEW]: 'home', [BTN.MENU]: 'playPause'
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
    cursor.style.cssText = 'position:fixed;inset:auto;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;padding:0;border-radius:50%;'
      + 'background:rgba(255,255,255,.92);border:3px solid #6EA8FE;box-shadow:0 2px 10px rgba(0,0,0,.6);overflow:visible;'
      + 'pointer-events:none;z-index:2147483647;transition:opacity .2s;';
    // A popover sits in the page's top layer, so the dot also shows over a player in full screen.
    cursor.setAttribute('popover', 'manual');
    (document.body || document.documentElement).appendChild(cursor);
    raiseCursor();
    document.addEventListener('fullscreenchange', () => setTimeout(raiseCursor, 50));
  }
  // Something else may have entered the top layer (a full-screen player): go back above it.
  if (document.fullscreenElement && cursor.__fs !== document.fullscreenElement) { cursor.__fs = document.fullscreenElement; raiseCursor(); }
  cursor.style.opacity = '1';
  cursor.style.transform = `translate(${pointer.x}px, ${pointer.y}px)`;
}

function raiseCursor() {
  if (!cursor) return;
  try { if (cursor.matches(':popover-open')) cursor.hidePopover(); cursor.showPopover(); } catch { /* no popover support: stays in the page */ }
  if (!cursor.isConnected) (document.body || document.documentElement).appendChild(cursor);
}

function hideCursorIfIdle(now) {
  if (cursor && now - pointer.shownAt > POINTER_IDLE_MS) cursor.style.opacity = '0';
}

const pointerActive = now => now - pointer.shownAt < POINTER_IDLE_MS;

// Every frame while the controller is in use (the pointer moves smoothly); 30
// times a second once it has been still for two seconds; twice a second with no
// controller or while the window isn't in front. Animation frames stop while the
// window is covered (the black screen), so a timer is used then.
let lastInput = 0;
function nextPoll(pad, focused, now) {
  if (!pad || !focused) return setTimeout(poll, 500);
  if (now - lastInput > 2000 || document.hidden) return setTimeout(poll, 33);
  requestAnimationFrame(poll);
}

function poll() {
  const now = performance.now();
  const pad = [...(navigator.getGamepads ? navigator.getGamepads() : [])].find(p => p && p.connected && p.mapping === 'standard');
  const focused = document.hasFocus();
  if (pad && focused) {
    if (pad.buttons.some(b => b.pressed) || pad.axes.some(a => Math.abs(a) > DEAD)) lastInput = now;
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
  nextPoll(pad, focused, now);
}

ipcRenderer.invoke('pad:config').then(cfg => {
  enabled = Boolean(cfg && cfg.enabled);
  quick = (cfg && cfg.quick) || {};
  if (enabled) poll();
}).catch(() => {});

// ---- Ad watcher (see ads.js) ----
// Most services mark an ad on the player with a short label and a countdown
// ("Ad 1 of 2 · 0:24", "Ad · 0:15", "Your video will resume in 0:30"). While a
// large video is on screen, this looks for such a label and reports it, with
// the time left, to the main process, which mutes and covers the ad.
const TIME = /(?:^|[^\d:])(\d{1,2}):([0-5]\d)(?![\d:])/g;
const SECS = /\b(\d{1,3})\s*(?:s|sec|secs|seconds)\b/i;
// English, and the languages a region-routed service may show (Italian "Pubblicità", German "Werbung", …).
const AD_WORD = /(?:^|[^A-Za-zÀ-ÿ])(Ad|ad|Ads|ADS|Advertisement|ADVERTISEMENT|Commercial|COMMERCIAL|Sponsored|Pubblicità|PUBBLICITÀ|Annuncio|Werbung|WERBUNG|Anzeige|Publicité|PUBLICITÉ|Publicidad|PUBLICIDAD|Anuncio|Publicidade|Reclame|Advertentie)(?![A-Za-zÀ-ÿ])/;
const AD_UPPER = /(?:^|[^A-Za-z])AD(?![A-Za-z])/;   // "AD" is also Audio Description: only with a countdown in the same text
const STRONG = /\b(?:ads?|ad break|pubblicità|werbung|publicité|publicidad|anuncio)\s*\d+\s*(?:of|di|von|sur|de|\/)\s*\d+|\b(?:video|show|program|programme|content|episode|movie)\s+will\s+(?:resume|start|begin|play)\b|\bad break\b|\bcommercial break\b/i;
const NOT_AD = /audio desc|add to|download|adult/i;
const LABEL_ONLY = /^(?:Ad|Ads|Advertisement|ADVERTISEMENT|Sponsored|Pubblicità|Werbung|Anzeige|Publicité|Publicidad|Anuncio|Publicidade)(?:\s*\d+\s*(?:of|di|von|sur|de|\/)\s*\d+)?$/;

const KNOWN_AD_HOST = /(^|\.)(netflix\.com|hbomax\.com|max\.com|amazon\.com|primevideo\.com)$/.test(location.hostname);
// Services whose ad label is known (from ad notes): [label, countdown] selectors.
const KNOWN_ADS = [
  ['[data-uia="ads-info-container"]', '[data-uia="ads-info-time"]'],                 // Netflix
  ['[data-testid="player-ux-ad-label"]', '[data-testid="player-ux-ad-timer"]'],      // HBO Max
  ['.atvwebplayersdk-ad-timer-remaining-time', '.atvwebplayersdk-ad-timer-remaining-time'] // Prime Video
];
// The page and every open shadow root in it (looked for again every few seconds).
let rootsCache = null, rootsAt = 0;
function allRoots() {
  const now = Date.now();
  if (rootsCache && now - rootsAt < 3000 && rootsCache.every(r => r === document || r.host.isConnected)) return rootsCache;
  rootsAt = now;
  return (rootsCache = findRoots());
}
function findRoots() {
  const roots = [document];
  for (let i = 0; i < roots.length && roots.length < 500; i++) {
    const w = document.createTreeWalker(roots[i] === document ? document.documentElement : roots[i], NodeFilter.SHOW_ELEMENT);
    for (let n = w.currentNode; n; n = w.nextNode()) if (n.shadowRoot) roots.push(n.shadowRoot);
  }
  return roots;
}
// The first match that is showing (a player may keep hidden copies of its ad label).
const deepQuery = (sel, roots) => { for (const r of roots) for (const hit of r.querySelectorAll(sel)) if (visibleEl(hit)) return hit; return null; }; // a label alone, its countdown elsewhere

// Every text node, inside open shadow roots too.
function* texts(root, budget = { n: 30000 }) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && budget.n-- > 0; n = walker.nextNode()) {
    if (n.nodeType === 3) yield n;
    else if (n.shadowRoot) yield* texts(n.shadowRoot, budget);
  }
}
const parentOf = n => n.parentElement || (n.parentNode && n.parentNode.host) || null;
const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Text as read: no direction marks or odd spaces (Netflix wraps its numbers in them).
const clean = s => String(s || '').replace(/[\u200e\u200f\u2066-\u2069\u202a-\u202e]/g, '').replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/\s+/g, ' ').trim();

// "1 of 2" (and "1 di 2", …) counts ads in the break; it is not time. Read as
// one text with the clock, "1 of 1:13" would otherwise be 1:13 instead of 0:13.
const POD = /\b\d{1,2}\s*(?:of|di|von|de|sur|på|van)\s*\d(?=\d?\s*:|\D|$)\d?/gi;

// Which ad of the break this is: "1 of 2" -> { index: 1, count: 2 }.
function podOf(text) {
  const m = clean(text).match(POD);
  if (!m) return null;
  const [index, count] = (m[0].match(/\d+/g) || []).map(Number);
  return index >= 1 && count >= index && count <= 12 ? { index, count } : null;
}

function seconds(text) {
  text = clean(text).replace(POD, ' ');
  const times = [...String(text).matchAll(TIME)].map(m => Number(m[1]) * 60 + Number(m[2]));
  const bare = /(?:^|\s):([0-5]\d)(?!\d)/.exec(String(text)); // HBO Max writes 13 seconds as ":13"
  if (!times.length && bare) return Number(bare[1]);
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
  for (let p = parentOf(el), i = 0; p && i < 3; p = parentOf(p), i++) {
    const t = (p.innerText || '').trim();
    if (t.length > 70) break;
    best = p;
  }
  return (best.innerText || best.textContent || '').trim().replace(/\s+/g, ' ');
}

let scans = 0;
// YouTube marks its player while an ad plays: "ad-showing", and in its newer
// player "ad-interrupting" (or only the ad's own overlay is there).
function ytAdOn(p) {
  if (!p) return false;
  if (p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')) return true;
  const o = p.querySelector('.ytp-ad-player-overlay-layout, .ytp-ad-player-overlay, .ytp-ad-persistent-progress-bar-container');
  return Boolean(o && o.getClientRects().length);
}

function detectAd() {
  const video = bigVideo();
  if (!video) return null;
  scans++;
  // YouTube marks the player itself while an ad plays.
  const yt = [...document.querySelectorAll('.html5-video-player')].find(ytAdOn);
  if (yt) {
    const label = yt.querySelector('.ytp-ad-duration-remaining, .ytp-ad-preview-text, .ytp-ad-text');
    const left = label ? seconds(label.textContent) : null;
    const v = yt.querySelector('video');
    return { text: 'YouTube ad', remaining: left ?? (v && v.duration ? Math.round((v.duration - v.currentTime) / (v.playbackRate || 1)) : null) };
  }
  if (IS_YOUTUBE) return null; // the mark above is all YouTube needs: no scan of its (large) page
  const roots = allRoots();
  for (const [labelSel, timeSel] of KNOWN_ADS) {
    // A label that is showing, or failing that one whose own timer holds a time.
    const lab = deepQuery(labelSel, roots) || roots.flatMap(r => [...r.querySelectorAll(labelSel)])
      .find(l => [...(l.matches(timeSel) ? [l] : l.querySelectorAll(timeSel))].some(t => seconds(t.textContent) !== null));
    if (!lab) continue;
    // The time: any copy of the timer that holds a readable time, showing or not
    // (the player may fade its ad label while the time is still being kept).
    let remaining = null;
    const own = lab.matches(timeSel) ? [lab] : [...lab.querySelectorAll(timeSel)];
    for (const t of [...own, ...roots.flatMap(r => [...r.querySelectorAll(timeSel)])]) {
      const s = seconds(t.innerText || t.textContent); // innerText keeps the gap the player draws between "1 of 2" and the time
      if (s !== null) { remaining = s; break; }
    }
    const labText = clean(lab.innerText || lab.textContent);
    const pod = podOf(labText) || own.concat(roots.flatMap(r => [...r.querySelectorAll(timeSel)])).map(t => podOf(t.innerText || t.textContent)).find(Boolean) || null;
    return { text: labText.slice(0, 80), remaining, pod };
  }
  // Services whose label is known: the slower look through every text on the
  // page (in case the label changes) only every third time.
  if (KNOWN_AD_HOST && scans % 3) return null;
  const area = video.getBoundingClientRect();
  let label = null;
  const clocks = []; // clocks shown on their own ("0:24"), for a label whose countdown is drawn apart from it
  for (const n of texts(document.body || document.documentElement)) {
    const own = n.nodeValue.trim();
    if (/^-?\d{1,2}:[0-5]\d$/.test(own) && clocks.length < 3) { const p = parentOf(n); if (p && visibleEl(p)) clocks.push(seconds(own.replace('-', ''))); continue; }
    if (!own || own.length > 50 || NOT_AD.test(own)) continue;
    const word = AD_WORD.test(own), upper = AD_UPPER.test(own), strong = STRONG.test(own);
    if (!word && !upper && !strong) continue;
    const el = parentOf(n);
    if (!el || el.closest('nav, header, select, [role=menu], [role=menubar]') || !visibleEl(el)) continue;
    if (/\s/.test(own) && document.title.includes(own)) continue; // the programme's own name ("Ad Astra")
    if (upper && !word && !strong && seconds(own) === null) continue;
    const text = around(el);
    if (NOT_AD.test(text)) continue;
    const left = seconds(text);
    if (left !== null || strong) return { text: text.slice(0, 80), remaining: left, pod: podOf(text) };
    // "Ad" on its own over the picture: an ad, with its countdown drawn elsewhere.
    if (!label && LABEL_ONLY.test(own) && overlaps(el.getBoundingClientRect(), area)) label = { text: own, remaining: null };
  }
  // The only clock on screen during an ad is its countdown; with more than one, the time is unknown.
  if (label && clocks.length === 1 && clocks[0] <= 180) label.remaining = clocks[0];
  return label;
}

let adOn = false, hits = 0, misses = 0, lastSent = '';
function watchAds() {
  // A paused video: nothing changes (an ad cover stays as it is) until it plays.
  const v = bigVideo();
  if (v && v.paused && !v.ended) { setTimeout(watchAds, 700); return; }
  let found = null;
  try { found = detectAd(); } catch { /* a page mid-change: try again next time */ }
  if (found) { hits++; misses = 0; } else { misses++; hits = 0; }
  // Two sightings in a row start the cover; about two seconds without one ends it.
  if (!adOn && hits >= 2) adOn = true;
  else if (adOn && misses >= 3) adOn = false;
  const report = adOn ? { ad: true, remaining: found ? found.remaining : null, text: found ? found.text : '', pod: found ? found.pod || null : null } : { ad: false };
  const key = JSON.stringify(report);
  if (key !== lastSent && (found || !adOn)) { lastSent = key; ipcRenderer.send('ad:state', report); }
  setTimeout(watchAds, 700);
}

// ---- YouTube: ads that get through ----
// While an ad shows it plays normally with no sound (and the ad cover over it),
// and the Skip button is pressed (with a real click, which YouTube requires) as
// soon as it appears. Ads are never sped up or jumped through: YouTube stalls or
// blacks out playback when they are. The sound setting goes back when it ends.
let ytAd = null; // { since } while an ad shows
let ytSkipAt = 0;
// YouTube's Skip button (by its known names, or a button in the player that
// reads Skip), if it can be pressed now. Only inside the player: the page's own
// "Skip navigation" link is not it.
const SKIP_SELECTORS = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button, .ytp-ad-skip-button-slot button, button[id^="skip-button"], [id^="skip-button"] button, .videoAdUiSkipButton';
const usable = b => { const r = b.getBoundingClientRect(); return r.width > 4 && r.height > 4 && (b.checkVisibility ? b.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : getComputedStyle(b).visibility !== 'hidden'); };
function ytSkipButton(player) {
  const known = [...player.querySelectorAll(SKIP_SELECTORS)].find(usable);
  if (known) return known;
  return [...player.querySelectorAll('button, [role=button]')].find(b => /^skip\b/i.test(clean(b.getAttribute('aria-label') || b.textContent || '')) && usable(b)) || null;
}
function ytAds() {
  try {
    const player = document.querySelector('.html5-video-player');
    const ad = ytAdOn(player);
    const v = player && player.querySelector('video');
    if (ad && v) {
      if (!ytAd) { ytAd = { since: Date.now(), skipSeen: 0, clicks: 0 }; ytLog(`ad started at ${Math.round(ytStall.content)} s`); }
      const skip = ytSkipButton(player);
      if (skip && !ytAd.skipSeen) ytAd.skipSeen = Date.now();
      if (skip && Date.now() - ytSkipAt > 1200) {
        ytSkipAt = Date.now();
        ytAd.clicks++;
        const r = skip.getBoundingClientRect();
        // A real click on it; after two with no effect, a real Enter on it as well
        // (focused); after four, pressed from the page too.
        if (ytAd.clicks > 2) try { skip.focus(); } catch { /* next time */ }
        ipcRenderer.send('ad:skip', Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2), ytAd.clicks > 2);
        if (ytAd.clicks > 4) try { skip.click(); } catch { /* next time */ }
        if (ytAd.clicks === 3) ytLog(`Skip not taken: ${skip.tagName.toLowerCase()}.${String(skip.className).trim().split(/\s+/).join('.')} at ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      // The ad's controls once, for the log (to fit the Skip button if YouTube renames it).
      if (!ytAd.noted && Date.now() - ytAd.since > 8000) {
        ytAd.noted = true;
        const btns = [...player.querySelectorAll('button, [role=button]')].filter(b => /skip|ad/i.test(`${b.className} ${b.id} ${b.getAttribute('aria-label') || ''} ${b.textContent}`))
          .slice(0, 6).map(b => `${b.tagName.toLowerCase()}.${String(b.className).trim().split(/\s+/).join('.')}${b.id ? `#${b.id}` : ''} "${clean(b.textContent).slice(0, 20)}"`);
        ytLog(`ad controls: ${btns.join(' | ') || 'none'}`);
      }
    } else if (ytAd) {
      ytLog(`ad ended after ${Math.round((Date.now() - ytAd.since) / 1000)} s; Skip ${ytAd.skipSeen ? `shown after ${Math.round((ytAd.skipSeen - ytAd.since) / 1000)} s, pressed ${ytAd.clicks} times` : 'never shown'}`);
      ytAd = null;
      ytStall.adEnded = Date.now();
    }
    // Banner ads over the picture: closed.
    for (const b of document.querySelectorAll('.ytp-ad-overlay-close-button, .ytp-ad-overlay-close-container button')) b.click();
  } catch { /* try again next time */ }
  setTimeout(ytAds, 400);
}
// ---- YouTube: a video page shows only the video, like an embedded player ----
// On /watch the player fills the window and nothing else of the page shows:
// no header, related videos, comments, end-screen suggestions, cards or pause
// overlays, and the next video doesn't start by itself.
// The rest of the page is taken out (not drawn, and its thumbnails and comments
// not loaded) rather than hidden, and YouTube's own dialogs ("Continue
// watching?", sign-in prompts) show over the player so they can be answered.
const EMBED_CSS = `
  html, body { background: #000 !important; overflow: hidden !important; }
  #masthead-container, ytd-masthead, tp-yt-app-drawer, ytd-mini-guide-renderer, ytd-watch-flexy #secondary, ytd-watch-flexy #below,
  ytd-watch-flexy #chat, ytd-watch-flexy #panels, ytd-watch-flexy #related, ytd-comments, ytd-merch-shelf-renderer { display: none !important; }
  #movie_player { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important; z-index: 2147483000 !important; background: #000 !important; }
  #movie_player .html5-video-container, #movie_player video.html5-main-video { width: 100% !important; height: 100% !important; left: 0 !important; top: 0 !important; }
  #movie_player video.html5-main-video { object-fit: contain !important; }
  #movie_player .ytp-chrome-bottom { width: calc(100% - 24px) !important; left: 12px !important; }
  #movie_player :is(.ytp-endscreen-content, .ytp-ce-element, .ytp-cards-teaser, .ytp-cards-button, .ytp-pause-overlay, .ytp-pause-overlay-container, .ytp-suggested-action, .ytp-featured-product, .iv-branding, .annotation, .ytp-paid-content-overlay, .ytp-chrome-top-buttons, .ytp-watch-later-button, .ytp-share-button, .ytp-miniplayer-button, .ytp-size-button, .ytp-remote-button, .ytp-pip-button, .ytp-autonav-endscreen-countdown-overlay, .ytp-autonav-endscreen-upnext-container, .ytp-videowall-still, .ytp-show-cards-title .ytp-title-channel, .ytp-impression-link, .ytp-youtube-button, .ytp-autonav-toggle-button-container, .ytp-button[data-tooltip-target-id="ytp-autonav-toggle-button"]) { display: none !important; }
  ytd-popup-container tp-yt-paper-dialog, ytd-popup-container tp-yt-iron-dropdown, tp-yt-iron-overlay-backdrop { z-index: 2147483600 !important; }
`;
// The player's parents may be drawn as layers (transform, contain), which would
// keep the player inside them; that is turned off on them while a video shows.
const ytFlat = []; // [element, previous inline style]
function ytFlatten(on) {
  if (!on) { for (const [el, prev] of ytFlat.splice(0)) { if (prev === null) el.removeAttribute('style'); else el.setAttribute('style', prev); } return; }
  const player = document.getElementById('movie_player');
  if (!player || ytFlat.some(([el]) => el === player.parentElement)) return;
  ytFlatten(false);
  for (let el = player.parentElement; el && el !== document.documentElement; el = el.parentElement) {
    ytFlat.push([el, el.getAttribute('style')]);
    for (const k of ['transform', 'contain', 'filter', 'will-change', 'perspective']) el.style.setProperty(k, k === 'will-change' ? 'auto' : 'none', 'important');
  }
}
function ytEmbedMode() {
  const on = location.pathname === '/watch' || location.pathname.startsWith('/live/');
  let style = document.getElementById('__belvedere_embed');
  if (on && !style && document.documentElement) {
    style = document.createElement('style');
    style.id = '__belvedere_embed';
    style.textContent = EMBED_CSS;
    document.documentElement.appendChild(style);
    window.dispatchEvent(new Event('resize')); // the player measures itself again
    setTimeout(() => window.dispatchEvent(new Event('resize')), 600);
  } else if (!on && style) style.remove();
  ytFlatten(on);
  if (on) {
    // Autoplay of the next video off (once), and its countdown cancelled if it appears.
    const toggle = document.querySelector('#movie_player .ytp-autonav-toggle-button[aria-checked="true"]');
    if (toggle) toggle.click();
    const cancel = document.querySelector('#movie_player .ytp-autonav-endscreen-upnext-cancel-button');
    if (cancel && cancel.offsetParent !== null) cancel.click();
    const player = document.getElementById('movie_player');
    if (player && player.classList.contains('ytp-fullscreen') === false && window.__belvedereLastW !== innerWidth) { window.__belvedereLastW = innerWidth; window.dispatchEvent(new Event('resize')); }
    ytHideRail();
  }
}
// YouTube's newer column of buttons beside the video ("More videos",
// "Description", "Comments", "Ask"): hidden. Found by what its buttons say, as
// its names change: the smallest part of the page holding two or more of them.
const RAIL_CORE = /^(more videos|description|comments?|ask)\b/i;
let railAt = 0;
function ytHideRail() {
  const now = Date.now();
  if (now - railAt < 2500) return;
  railAt = now;
  const player = document.getElementById('movie_player');
  const video = player && player.querySelector('video');
  if (!video) return;
  const label = b => clean(b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '');
  const core = [...document.querySelectorAll('button, [role=button], a[role=link], yt-button-shape, tp-yt-paper-button')]
    .filter(b => !b.closest('[data-bv-hidden]') && RAIL_CORE.test(label(b)) && b.getClientRects().length);
  for (const b of core) {
    if (b.closest('[data-bv-hidden]')) continue; // its column was just hidden
    for (let el = b.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.contains(video)) break; // the player itself, or the page around it
      const n = core.filter(x => x !== b && el.contains(x)).length;
      if (n >= 1) {
        // Only a column or bar of buttons, not a whole part of the page.
        const r = el.getBoundingClientRect();
        if (r.width * r.height < innerWidth * innerHeight * 0.4 && !el.querySelector('video, ytd-comments, #comments')) {
          el.dataset.bvHidden = '1';
          el.style.setProperty('display', 'none', 'important');
          ytLog(`side buttons hidden: ${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className).trim().split(/\s+/).slice(0, 3).join('.')}`);
        }
        break;
      }
    }
  }
}

// ---- YouTube: dialogs over the video ----
// Each new dialog is written to the log. "Continue watching?" is answered Yes.
let ytDialogSeen = '', ytDialogAnswered = '';
function ytDialogs() {
  const open = [...document.querySelectorAll('ytd-popup-container tp-yt-paper-dialog, ytd-enforcement-message-view-model, yt-playability-error-supported-renderers')]
    .find(d => d.offsetParent !== null || getComputedStyle(d).position === 'fixed' && d.getBoundingClientRect().height > 0);
  const text = open ? clean(open.innerText).slice(0, 160) : '';
  if (text && text !== ytDialogSeen) ytLog(`dialog: ${text}`);
  ytDialogSeen = text;
  if (!text) ytDialogAnswered = '';
  if (open && /continue watching|still watching|video paused/i.test(text)) {
    const yes = open.querySelector('#confirm-button button') || open.querySelector('button[aria-label*="yes" i]') || open.querySelector('#confirm-button');
    if (yes) { yes.click(); if (ytDialogAnswered !== text) { ytDialogAnswered = text; ytLog('answered "Continue watching?"'); } }
  }
  return text;
}

// ---- YouTube: a video that stops ----
// Watched every two seconds while a video should be playing:
//   the time stops moving (stalled): nudged forward, then the page is opened again;
//   the time moves but no new picture is drawn (picture frozen): the picture is
//     redrawn at the same point, then the page is opened again;
//   paused straight after an ad, or by a dialog: played again.
// At most three reopenings in ten minutes. Each is written to the log.
function ytLog(msg) { try { ipcRenderer.send('svc:log', msg); } catch { /* no log */ } }
function ytInfo(v) {
  let q = '';
  try { const p = v.getVideoPlaybackQuality(); q = `, frames ${p.totalVideoFrames}, dropped ${p.droppedVideoFrames}`; } catch { /* none */ }
  return `${v.videoWidth}x${v.videoHeight} at ${Math.round(v.currentTime)} s, ready ${v.readyState}, network ${v.networkState}${q}`;
}
const ytStall = { time: -1, since: 0, nudged: 0, content: 0, adSince: 0, adEnded: 0, frameAt: 0, frames: -1, redrawn: 0, lastPress: 0 };
const ytWatched = new WeakSet();
window.addEventListener('keydown', () => { ytStall.lastPress = Date.now(); }, true);
// Sound outputs appearing or going (the TV's HDMI sound dropping out), for the log.
if (IS_YOUTUBE) try { navigator.mediaDevices.addEventListener('devicechange', () => ytLog('sound or video devices changed')); } catch { /* none */ }
window.addEventListener('mousedown', () => { ytStall.lastPress = Date.now(); }, true);
// Pictures drawn so far: when the count moves, a new picture was drawn (read
// every two seconds by the watchdog, rather than a callback for every frame).
// Seconds of video buffered beyond the current point.
function ytAhead(v) {
  try { for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) return Math.round((v.buffered.end(i) - v.currentTime) * 10) / 10; } catch { /* none */ }
  return 0;
}
// YouTube's own error message over the player, if it shows one.
function ytError() {
  const e = document.querySelector('#movie_player .ytp-error, #movie_player .ytp-error-content-wrap-reason');
  const t = e && e.getClientRects().length ? clean(e.textContent).slice(0, 120) : '';
  return t ? `, player says: "${t}"` : '';
}

function ytFrames(v, now) {
  let n = -1;
  try { n = v.getVideoPlaybackQuality().totalVideoFrames; } catch { return; }
  if (n !== ytStall.frames) { ytStall.frames = n; ytStall.frameAt = now; }
}
// YouTube stopped sending the video: loaded again inside the player where it
// was (the page, and full screen, stay). Reopens the page if that doesn't
// bring the picture back within 10 seconds.
let ytResumed = 0;
function ytResume(at) {
  const id = new URLSearchParams(location.search).get('v');
  if (!id) return;
  if (Date.now() - ytResumed < 10000) return;
  if (ytResumed && Date.now() - ytResumed < 25000) { ytResumed = 0; ytReload(at, 'YouTube stopped sending the video', 12); return; }
  ytResumed = Date.now();
  ytLog(`resumed in the player (YouTube stopped sending the video) at ${Math.round(at)} s`);
  try {
    contextBridge.executeInMainWorld({
      func: (vid, t) => { const p = document.getElementById('movie_player'); if (p && typeof p.loadVideoById === 'function') p.loadVideoById({ videoId: vid, startSeconds: t }); else location.replace(`/watch?v=${encodeURIComponent(vid)}&t=${Math.floor(t)}s`); },
      args: [id, Math.max(0, at - 1)]
    });
  } catch { ytReload(at, 'YouTube stopped sending the video', 12); }
}
function ytReload(at, why, most = 3) {
  const now = Date.now();
  const key = '__belvedere_yt_reloads';
  const recent = JSON.parse(sessionStorage.getItem(key) || '[]').filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= most) { if (!ytStall.gaveUp) { ytStall.gaveUp = true; ytLog(`not reopened (${why}): ${most} times already in ten minutes`); } return; }
  const id = new URLSearchParams(location.search).get('v');
  if (!id) return;
  sessionStorage.setItem(key, JSON.stringify([...recent, now]));
  ytLog(`reopened (${why}) at ${Math.round(at)} s`);
  ytStall.time = -1;
  location.replace(`/watch?v=${encodeURIComponent(id)}&t=${Math.max(0, Math.floor(at) - 1)}s`);
}
function ytWatchdog() {
  try {
    if (location.pathname !== '/watch' && !location.pathname.startsWith('/live/')) { ytStall.time = -1; return; }
    const dialog = ytDialogs();
    const player = document.getElementById('movie_player');
    const v = player && player.querySelector('video.html5-main-video');
    if (!v) return;
    if (!ytWatched.has(v)) {
      ytWatched.add(v);
      v.addEventListener('error', () => ytLog(`video error ${v.error ? `${v.error.code} ${v.error.message || ''}` : ''} (${ytInfo(v)})`));
      v.addEventListener('pause', () => {
        const pressed = Math.max(ytStall.lastPress, Number(document.documentElement.dataset.bvPress) || 0);
        if (Date.now() - pressed > 3000 && !v.ended && !ytAdOn(player)) {
          ytLog(`paused, not by a press (${ytInfo(v)})${ytDialogSeen ? `, dialog: ${ytDialogSeen}` : ''}`);
          ytStall.unasked = { at: Date.now(), time: v.currentTime, tries: 0 };
        }
      });
      v.addEventListener('play', () => { if (ytStall.unasked) { ytLog(`playing again (${ytInfo(v)})`); } ytStall.unasked = null; });
      // The player waiting for data, or its data taken away: noted (once each 5 s).
      let evAt = 0;
      for (const ev of ['waiting', 'stalled', 'emptied', 'abort']) v.addEventListener(ev, () => {
        if (Date.now() - evAt < 5000) return;
        evAt = Date.now();
        ytLog(`${ev} (${ytInfo(v)}, ${ytAhead(v)} s buffered ahead${ytError()})`);
      });
      ytStall.watchFrom = Date.now();
      v.addEventListener('loadedmetadata', () => { ytStall.watchFrom = Date.now(); ytStall.traceAt = 0; }); // the next video in the same page
    }
    const now = Date.now();
    // YouTube stopped sending the video ("Something went wrong"): opened again
    // where it was, which plays on (up to 12 times in ten minutes).
    if (ytError() && v.readyState === 0 && ytStall.content > 0) { const at = ytStall.content; ytResume(at); if (!ytResumed) ytStall.content = 0; return; }
    // The first two minutes of each video, every 10 s: where it is, how much is
    // buffered ahead and what the player says (the dropout comes in that time).
    if (ytStall.watchFrom && now - ytStall.watchFrom < 125000 && now - (ytStall.traceAt || 0) >= 10000) {
      ytStall.traceAt = now;
      ytLog(`at ${Math.round((now - ytStall.watchFrom) / 1000)} s: ${v.paused ? 'paused' : 'playing'}, ${ytInfo(v)}, ${ytAhead(v)} s buffered ahead${ytError()}`);
    }
    // An ad that never ends (the player stuck showing it): reopened where the video was.
    const ad = ytAdOn(player);
    if (ad) { if (!ytStall.adSince) ytStall.adSince = now; else if (now - ytStall.adSince > 90000) { ytStall.adSince = 0; ytReload(ytStall.content, 'ad did not end'); } ytStall.time = -1; return; }
    ytStall.adSince = 0;
    // Paused within a few seconds of an ad ending, with no press: played again.
    if (v.paused && !v.ended && ytStall.adEnded && now - ytStall.adEnded < 8000 && now - ytStall.lastPress > 3000) {
      ytLog(`paused after the ad: played again (${ytInfo(v)})`);
      ytStall.adEnded = 0;
      v.play().catch(e => ytLog(`could not play again: ${e.message}`));
      return;
    }
    // Paused with no press (the TV's picture and sound dropping out briefly, say):
    // played again; if it won't play, opened again at the same point.
    const un = ytStall.unasked;
    if (un && v.paused && !v.ended) {
      if (Math.max(ytStall.lastPress, Number(document.documentElement.dataset.bvPress) || 0) > un.at) { ytStall.unasked = null; return; } // paused on purpose since
      if (now - un.at > 1500 && un.tries < 2) { un.tries++; v.play().catch(e => ytLog(`could not play again: ${e.message}`)); return; }
      if (now - un.at > 9000) { ytStall.unasked = null; ytReload(un.time, 'paused by itself, would not play'); return; }
    }
    if (v.paused || v.ended || v.seeking) { ytStall.time = -1; return; }
    ytStall.content = v.currentTime;
    ytFrames(v, now);
    // Every two minutes while playing: where it is and how the picture is doing.
    if (now - (ytStall.beat || 0) > 120000) { ytStall.beat = now; ytLog(`playing: ${ytInfo(v)}${document.hidden ? ', page hidden' : ''}, last picture ${ytStall.frameAt ? Math.round((now - ytStall.frameAt) / 1000) : '?'} s ago`); }
    if (Math.abs(v.currentTime - ytStall.time) > 0.05) {
      if (ytStall.time < 0) { ytStall.frameAt = now; ytStall.redrawn = 0; }
      ytStall.time = v.currentTime; ytStall.since = now; ytStall.nudged = 0;
      // Time moving, but no picture drawn for 6 s.
      if (ytStall.frameAt && now - ytStall.frameAt > 6000 && !document.hidden) {
        if (!ytStall.redrawn) {
          ytStall.redrawn = now;
          ytLog(`picture frozen while the time runs: ${ytInfo(v)}`);
          try { v.currentTime = v.currentTime; } catch { /* reopened next */ }
        } else if (now - ytStall.redrawn > 8000) { ytStall.redrawn = 0; ytReload(v.currentTime, 'picture frozen'); }
      } else if (now - ytStall.frameAt < 2500) ytStall.redrawn = 0;
      return;
    }
    const stuck = now - ytStall.since;
    if (stuck > 8000 && !ytStall.nudged) {
      ytStall.nudged = now;
      ytLog(`stalled: ${ytInfo(v)}`);
      try { v.currentTime = v.currentTime + 0.5; v.play().catch(() => {}); } catch { /* reopened next */ }
    } else if (stuck > 18000) ytReload(v.currentTime, 'stalled');
  } catch (e) { ytLog(`watchdog: ${e.message}`); }
}

if (IS_YOUTUBE) {
  setInterval(ytWatchdog, 2000);
  const tick = () => { try { ytEmbedMode(); } catch { /* next time */ } };
  document.addEventListener('yt-navigate-finish', tick, true);
  document.addEventListener('DOMContentLoaded', tick, { once: true });
  setInterval(tick, 700);
  setTimeout(ytAds, 800); // Skip pressed whenever YouTube offers it, cover or not
}


// ---- Playback: full screen and the mouse pointer ----
// Some players (Disney+, Pluto TV) start inside the page rather than full screen,
// so their controls and the pointer stay on the picture. When a large video starts
// playing, Belvedere asks once per video for the player's own full screen. On every
// service the pointer hides after three seconds without mouse movement while a video
// plays.
let lastMove = Date.now();
window.addEventListener('mousemove', () => { lastMove = Date.now(); }, true);
const fsAsked = new Set();
function watchPlayback(autoFullscreen) {
  try {
    const v = bigVideo();
    const playing = Boolean(v && !v.paused && !v.ended);
    let style = document.getElementById('__belvedere_nocursor');
    const hide = playing && Date.now() - lastMove > 3000;
    if (hide && !style && document.documentElement) {
      style = document.createElement('style');
      style.id = '__belvedere_nocursor';
      style.textContent = '*, *::before, *::after { cursor: none !important; }';
      document.documentElement.appendChild(style);
    } else if (!hide && style) style.remove();
    const key = v && (v.currentSrc || v.src || location.pathname);
    if (autoFullscreen && playing && !document.fullscreenElement && key && !fsAsked.has(key) && v.currentTime > 0.5) {
      fsAsked.add(key); // once per video: leaving full screen yourself is respected
      ipcRenderer.send('svc:fullscreen');
    }
  } catch { /* try again next time */ }
  setTimeout(() => watchPlayback(autoFullscreen), 1000);
}
ipcRenderer.invoke('ad:config').then(cfg => {
  const go = () => setTimeout(() => { watchPlayback(Boolean(cfg && cfg.autoFullscreen)); if (cfg && cfg.enabled) watchAds(); }, 1500);
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', go, { once: true }); else go();
}).catch(() => {});

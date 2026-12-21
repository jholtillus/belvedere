'use strict';
// Ad cover: while a streaming service plays an ad, Belvedere mutes it and covers
// the screen in black with the time left in large type, then brings picture and
// sound back when the ad ends.
//
// The service window's preload (service-preload.js) watches the player for the
// ad marker most services show ("Ad 1 of 2 · 0:24") and reports it here. Any
// button lifts the cover for the rest of that ad. Settings → Streaming turns it off.
//
// Ad notes: pressing Black screen while a service is open, and each automatic
// cover, writes a short note of the ad markers on the page (text and element
// names only) to ad-notes.txt, so detection can be fitted to each service.
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const quick = require('./quick');

let cover = null;          // the black window with the countdown, made once
let active = null;         // { wc, win, remaining, dismissed, text, service }
let isService = () => false;
let serviceOf = () => null;
let currentWindow = () => null;

const enabled = () => (store.get('streaming') || {}).adCover !== false;
const notesFile = () => path.join(app.getPath('userData'), 'ad-notes.txt');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #000; cursor: none; overflow: hidden; }
  body { display: grid; place-items: center; font-family: "Segoe UI", system-ui, sans-serif; color: #f2eadb; }
  .box { text-align: center; }
  .label { font-size: 2.4vw; letter-spacing: .5em; text-transform: uppercase; color: #b9ad97; margin-bottom: 2vh; padding-left: .5em; }
  .time { font-size: 18vw; font-weight: 300; line-height: 1; font-variant-numeric: tabular-nums; }
  .time.none { font-size: 6vw; font-weight: 400; }
  .sub { margin-top: 4vh; font-size: 1.5vw; color: #7d7568; }
</style></head><body><div class="box"><div class="label">Ad</div><div class="time none" id="t">Ad break</div>
<div class="sub" id="s">Picture and sound return when it ends · any button to show it</div></div>
<script>
  window.setTime = s => {
    const t = document.getElementById('t');
    if (s == null) { t.textContent = 'Ad break'; t.className = 'time none'; return; }
    t.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    t.className = 'time';
  };
</script></body></html>`;

function makeCover() {
  cover = new BrowserWindow({
    show: false, frame: false, backgroundColor: '#000000', focusable: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  cover.setAlwaysOnTop(true, 'screen-saver');
  cover.setVisibleOnAllWorkspaces(true);
  cover.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  cover.webContents.on('did-finish-load', paint); // the first ad can arrive before the page is ready
  cover.on('closed', () => { cover = null; });
}

function paint() {
  if (!cover || cover.isDestroyed() || !active) return;
  const s = Number.isFinite(active.remaining) ? Math.max(0, Math.round(active.remaining)) : null;
  cover.webContents.executeJavaScript(`setTime(${s === null ? 'null' : s})`).catch(() => {});
}

// Counts down between the page's reports, so the clock moves every second.
let ticker = null;
function tick() {
  if (!active || active.dismissed) return;
  if (Number.isFinite(active.remaining) && active.remaining > 0) { active.remaining -= 1; paint(); }
}

function start(wc, report) {
  const win = BrowserWindow.fromWebContents(wc);
  if (!win) return;
  active = { wc, win, remaining: report.remaining, dismissed: false, text: report.text, service: serviceOf(wc) };
  wc.setAudioMuted(true);
  if (!cover) makeCover();
  const display = screen.getDisplayMatching(win.getBounds());
  cover.setBounds(quick.overscan(display.bounds));
  paint();
  cover.showInactive();
  cover.moveTop();
  clearInterval(ticker);
  ticker = setInterval(tick, 1000);
  note('automatic', wc, report);
  // A cover that outlasts any ad break means the marker was misread: give the picture back.
  clearTimeout(active.limit);
  active.limit = setTimeout(() => { if (active && active.wc === wc) finish(); }, 6 * 60 * 1000);
}

function finish() {
  if (!active) return;
  const { wc } = active;
  clearInterval(ticker); clearTimeout(active.limit);
  active = null;
  if (!wc.isDestroyed()) wc.setAudioMuted(quick.isMuted());
  if (cover && !cover.isDestroyed()) cover.hide();
}

// Any button while covered: show the ad (sound stays off) until it ends.
function dismiss() {
  if (!active || active.dismissed) return false;
  active.dismissed = true;
  if (cover && !cover.isDestroyed()) cover.hide();
  return true;
}
const covering = () => Boolean(active && !active.dismissed);

function update(wc, report) {
  if (!report || typeof report !== 'object') return;
  if (report.ad) {
    if (!enabled() || quick.isBlackout()) return;
    if (active && active.wc === wc) {
      // The countdown runs on its own from the first reading. A later reading only
      // replaces it when it is clearly different (the next ad in a break, say),
      // so the page's own clock doesn't make it jump back and forth.
      if (Number.isFinite(report.remaining) && (!Number.isFinite(active.remaining) || Math.abs(report.remaining - active.remaining) > 2)) active.remaining = report.remaining;
      active.text = report.text;
      paint();
      return;
    }
    if (active) finish();
    start(wc, report);
  } else if (active && active.wc === wc) finish();
}

// ---------- Full screen for players that start inside the page ----------
const AUTO_FULLSCREEN = new Set(['disney', 'pluto']);
// The player's own full-screen button if there is one (in shadow roots too), else
// the player itself: the largest box around the video that is still about its size.
const FULLSCREEN = `(() => {
  if (document.fullscreenElement) return 'already';
  const all = [];
  const walk = root => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  const name = el => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-testid'), typeof el.className === 'string' ? el.className : ''].join(' ');
  const button = all.find(el => el.matches('button, [role=button]') && /full ?-?screen|schermo intero|plein [eé]cran|pantalla completa|vollbild/i.test(name(el)) && !/exit|esci|quitter|salir|beenden/i.test(name(el)));
  if (button) { button.click(); return 'button'; }
  const area = el => { const r = el.getBoundingClientRect(); return r.width * r.height; };
  const video = [...document.querySelectorAll('video')].sort((a, b) => area(b) - area(a))[0];
  if (!video) return 'none';
  let el = video;
  while (el.parentElement && el.parentElement !== document.body) {
    const r = el.parentElement.getBoundingClientRect();
    if (r.width > innerWidth + 2 || r.height > innerHeight + 2) break;
    el = el.parentElement;
  }
  el.requestFullscreen().catch(() => {});
  return 'element';
})()`;

// ---------- Ad notes ----------
const SNAPSHOT = `(() => {
  const vis = el => { try { return el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getBoundingClientRect().width > 0; } catch { return true; } };
  const desc = el => [el.tagName.toLowerCase(), el.id ? '#' + el.id : '', typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 4).join('.') : '',
    ['data-testid', 'data-test-id', 'data-uia', 'aria-label', 'role'].map(a => el.getAttribute(a) ? '[' + a + '="' + el.getAttribute(a).slice(0, 40) + '"]' : '').join('')].join('');
  const out = [];
  // Every element and text node, inside shadow roots too (the players keep their controls there).
  const nodes = [];
  const walk = (root, inShadow) => {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n && nodes.length < 40000; n = w.nextNode()) { nodes.push([n, inShadow]); if (n.shadowRoot) walk(n.shadowRoot, true); }
  };
  walk(document.body || document.documentElement, false);
  const up = n => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const RE = /\\bads?\\b|advert|sponsor|commercial|resume|break|\\d:[0-5]\\d/i;
  for (const [n, sh] of nodes) {
    if (out.length >= 50) break;
    if (n.nodeType !== 3) continue;
    const t = n.nodeValue.trim(), p = up(n);
    if (!t || t.length > 60 || !RE.test(t) || !p || !vis(p)) continue;
    out.push('text "' + t + '" in ' + desc(p) + ' < ' + (up(p) ? desc(up(p)) : '') + (sh ? ' (shadow)' : ''));
  }
  const NAME = /(^|[-_\\s])ads?([-_\\s]|$)|advert|sponsor/i;
  let named = 0;
  for (const [el] of nodes) {
    if (el.nodeType !== 1) continue;
    if (named >= 30) break;
    const names = [el.id, typeof el.className === 'string' ? el.className : '', el.getAttribute('data-testid'), el.getAttribute('data-test-id'), el.getAttribute('data-uia')].join(' ');
    if (NAME.test(names) && vis(el)) { named++; out.push('element ' + desc(el) + ' "' + (el.innerText || '').trim().slice(0, 60).replace(/\\s+/g, ' ') + '"'); }
  }
  const frames = [...document.querySelectorAll('iframe')].map(f => { try { return new URL(f.src).host; } catch { return 'inline'; } }).filter(Boolean);
  if (frames.length) out.push('frames: ' + [...new Set(frames)].join(', '));
  const v = [...document.querySelectorAll('video')].map(x => Math.round(x.currentTime) + '/' + Math.round(x.duration || 0) + (x.paused ? ' paused' : ''));
  return { url: location.origin + location.pathname, videos: v, lines: out };
})()`;

async function note(kind, wc, report) {
  if (!wc || wc.isDestroyed()) return;
  const snap = await wc.executeJavaScript(SNAPSHOT, true).catch(() => null);
  if (!snap) return;
  const lines = [
    `=== ${new Date().toISOString()} · ${serviceOf(wc) || 'service'} · ${kind === 'manual' ? 'Black screen pressed' : 'covered automatically'}`,
    `page: ${snap.url}  videos: ${snap.videos.join(', ') || 'none'}`,
    report ? `detected: "${report.text || ''}" remaining ${Number.isFinite(report.remaining) ? report.remaining + 's' : 'unknown'}` : null,
    ...snap.lines.map(l => '  ' + l), ''
  ].filter(l => l !== null);
  try {
    const file = notesFile();
    // Keep the file small: drop the older half past 400 KB.
    try { const s = fs.statSync(file); if (s.size > 400 * 1024) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').slice(-200 * 1024)); } catch { /* new file */ }
    fs.appendFileSync(file, lines.join('\n') + '\n');
  } catch { /* notes are best effort */ }
}

// Black screen pressed while a service is open: note what the page shows.
function noteManual() {
  const win = currentWindow();
  if (win && !win.isDestroyed()) note('manual', win.webContents, null);
}

function init({ isServiceWc, serviceIdOf, playbackWindow }) {
  isService = isServiceWc; serviceOf = serviceIdOf; currentWindow = playbackWindow;
  ipcMain.on('ad:state', (event, report) => { if (isService(event.sender)) update(event.sender, report); });
  ipcMain.handle('ad:config', event => ({ enabled: isService(event.sender) && enabled(), autoFullscreen: AUTO_FULLSCREEN.has(serviceOf(event.sender)) }));
  ipcMain.on('svc:fullscreen', event => {
    if (!isService(event.sender) || !AUTO_FULLSCREEN.has(serviceOf(event.sender))) return;
    event.sender.executeJavaScript(FULLSCREEN, true).catch(() => {}); // as a user gesture, which full screen needs
  });
  app.on('web-contents-created', (_e, wc) => wc.once('destroyed', () => { if (active && active.wc === wc) finish(); }));
}

const openNotes = () => {
  const file = notesFile();
  if (!fs.existsSync(file)) return false;
  shell.showItemInFolder(file);
  return true;
};

module.exports = { init, update, dismiss, covering, finish, noteManual, openNotes, notesFile, enabled };

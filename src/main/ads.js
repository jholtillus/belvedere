'use strict';
// Ad cover: while a streaming service plays an ad, Belvedere mutes it and covers
// the screen in black with the time left in large type, then brings picture and
// sound back when the ad ends.
//
// The service window's preload (service-preload.js) watches the player for the
// ad marker most services show ("Ad 1 of 2 · 0:24") and reports it here. Any
// button lifts the cover for the rest of that ad. Settings → Streaming turns it off.
//
// Ad notes: pressing Black screen while a service is open writes a short note of
// the ad markers on the page (text and element names only) to ad-notes.txt, so
// detection can be fitted to each service.
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const log = require('./logger');
const quick = require('./quick');

let cover = null;          // the black window with the countdown (made for an ad break, released a while after)
let release = null;
let active = null;         // { wc, win, remaining, dismissed, text, service }
let isService = () => false;
let serviceOf = () => null;
let currentWindow = () => null;

const enabled = () => (store.get('streaming') || {}).adCover !== false;
// Music over ad breaks (music.js): on unless switched off; level 0–1 of the cover's own volume.
const musicOn = () => (store.get('streaming') || {}).adMusic !== false;
const musicLevel = () => { const v = Number((store.get('streaming') || {}).adMusicLevel); return Number.isFinite(v) ? Math.min(1, Math.max(0.05, v)) : 1; };
function playNext() {
  if (!cover || cover.isDestroyed() || !musicOn()) return;
  const track = require('./music').pick();
  if (track) cover.webContents.executeJavaScript(`playMusic(${JSON.stringify(track)}, ${musicLevel()})`).catch(() => {});
}
const notesFile = () => path.join(app.getPath('userData'), 'ad-notes.txt');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #000; cursor: none; overflow: hidden; }
  body { display: grid; place-items: center; font-family: "Segoe UI", system-ui, sans-serif; color: #f2eadb; }
  .box { text-align: center; }
  .label { font-size: 2.4vw; letter-spacing: .5em; text-transform: uppercase; color: #b9ad97; margin-bottom: 2vh; padding-left: .5em; }
  .time { font-size: 18vw; font-weight: 300; line-height: 1; font-variant-numeric: tabular-nums; }
  .time.none { font-size: 6vw; font-weight: 400; }
  .sub { margin-top: 4vh; font-size: 1.5vw; color: #7d7568; }
  /* The piece playing, scrolling along the bottom-left corner. */
  .np { position: fixed; left: 4vw; bottom: 5vh; width: 36vw; opacity: 0; transition: opacity 1.2s ease; }
  .np.on { opacity: 1; }
  .np-head { font-size: .95vw; letter-spacing: .32em; text-transform: uppercase; color: #a99f8c; margin-bottom: 1vh; }
  .np-head b { color: #e3b54a; font-weight: 400; margin-right: .6em; letter-spacing: 0; }
  .np-lane { overflow: hidden; white-space: nowrap; border-top: 1px solid rgba(227,181,74,.35); padding-top: 1.1vh;
    mask-image: linear-gradient(90deg, transparent, #000 6%, #000 94%, transparent); }
  .np-text { display: inline-block; padding-left: 100%; font-family: Georgia, "Times New Roman", serif; font-size: 1.9vw; color: #f2eadb; animation: scroll linear infinite; }
  .np-text i { color: #cfc6b4; }
  .np-credit { margin-top: .8vh; font-size: .8vw; color: #6f685c; }
  @keyframes scroll { from { transform: translateX(0); } to { transform: translateX(-100%); } }
</style></head><body><div class="box"><div class="label" id="l">Ad</div><div class="time none" id="t">Ad break</div>
</div>
<div class="np" id="np"><div class="np-head"><b>♪</b>Now playing</div><div class="np-lane"><span class="np-text" id="npt"></span></div><div class="np-credit" id="npc"></div></div>
<audio id="a" preload="auto"></audio>
<script>
  // Ad-break music: fades in to the chosen level, fades out when the break ends.
  const audio = document.getElementById('a');
  let fade = null, level = 0.45;
  window.needNext = false;
  audio.addEventListener('ended', () => { window.needNext = true; });
  audio.addEventListener('error', () => { window.needNext = true; });
  const ramp = (to, ms, done) => {
    clearInterval(fade);
    const from = audio.volume, steps = Math.max(1, Math.round(ms / 50)); let i = 0;
    fade = setInterval(() => { i++; audio.volume = Math.min(1, Math.max(0, from + (to - from) * (i / steps))); if (i >= steps) { clearInterval(fade); done && done(); } }, 50);
  };
  window.playMusic = (track, vol) => {
    level = vol; window.needNext = false;
    audio.src = track.url; audio.volume = 0;
    audio.play().then(() => ramp(level, 1500)).catch(() => { window.needNext = true; });
    const text = (track.composer ? track.composer + ' — ' : '') + track.piece;
    const el = document.getElementById('npt');
    el.textContent = '';
    if (track.composer) { el.append(track.composer + ' — '); const i = document.createElement('i'); i.textContent = track.piece; el.append(i); } else el.textContent = track.piece;
    el.style.animationDuration = Math.max(14, text.length * 0.42) + 's';
    document.getElementById('npc').textContent = track.credit ? 'Recording: ' + track.credit : '';
    document.getElementById('np').classList.add('on');
  };
  window.stopMusic = () => {
    document.getElementById('np').classList.remove('on');
    if (audio.paused) return;
    ramp(0, 1200, () => { audio.pause(); audio.removeAttribute('src'); audio.load(); });
  };
  window.musicPlaying = () => !audio.paused;
  window.setTime = (s, pod) => {
    document.getElementById('l').textContent = pod && pod.count > 1 ? 'Ad ' + pod.index + ' of ' + pod.count : 'Ad';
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
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false }
  });
  cover.setAlwaysOnTop(true, 'screen-saver');
  cover.setVisibleOnAllWorkspaces(true);
  cover.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE));
  cover.webContents.on('did-finish-load', paint); // the first ad can arrive before the page is ready
  cover.on('closed', () => { cover = null; });
}

// ---------- Fades ----------
// The cover fades in and out (quickly) rather than cutting.
const FADE_IN_MS = 220, FADE_OUT_MS = 320;
let fading = null;
function fadeCover(to, ms, done) {
  clearInterval(fading);
  if (!cover || cover.isDestroyed()) return;
  const from = cover.getOpacity(), steps = Math.max(1, Math.round(ms / 16)); let i = 0;
  fading = setInterval(() => {
    if (!cover || cover.isDestroyed()) return clearInterval(fading);
    i++; cover.setOpacity(from + (to - from) * Math.min(1, i / steps));
    if (i >= steps) { clearInterval(fading); fading = null; if (done) done(); }
  }, 16);
}
function showCover() { if (!cover || cover.isDestroyed()) return; if (!cover.isVisible()) cover.setOpacity(0); cover.showInactive(); cover.moveTop(); fadeCover(1, FADE_IN_MS); }
function hideCover() { if (!cover || cover.isDestroyed() || !cover.isVisible()) return; fadeCover(0, FADE_OUT_MS, () => { if (cover && !cover.isDestroyed()) cover.hide(); }); }

// The service's own sound: eased down before it is muted, and back up after.
// Each player's volume is put back exactly as it was.
const MEDIA_RAMP = `((to, ms) => {
  const all = []; const walk = r => { for (const el of r.querySelectorAll('*')) { if (el instanceof HTMLMediaElement) all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  return new Promise(done => {
    const media = all.map(m => { if (m.__bvVol === undefined) m.__bvVol = m.volume; return { m, from: to ? 0 : m.volume, target: to ? m.__bvVol : 0 }; });
    if (!media.length) return done(true);
    if (to) for (const x of media) x.m.volume = 0;
    const steps = Math.max(1, Math.round(ms / 30)); let i = 0;
    const t = setInterval(() => {
      i++;
      for (const x of media) { try { x.m.volume = Math.min(1, Math.max(0, x.from + (x.target - x.from) * (i / steps))); } catch {} }
      if (i >= steps) { clearInterval(t); if (to) for (const x of media) { try { x.m.volume = x.m.__bvVol; } catch {} delete x.m.__bvVol; } done(true); }
    }, 30);
  });
})`;
function fadeOutSound(wc) {
  // Down over a quarter second, then muted; the players' volumes go back to where they were (still muted).
  wc.executeJavaScript(`${MEDIA_RAMP}(0, 250)`, true).catch(() => {}).then(() => {
    if (wc.isDestroyed() || !active || active.wc !== wc) return;
    wc.setAudioMuted(true);
    wc.executeJavaScript(`document.querySelectorAll('video, audio').forEach(m => { if (m.__bvVol !== undefined) { m.volume = m.__bvVol; delete m.__bvVol; } })`, true).catch(() => {});
  });
}
function fadeInSound(wc) {
  if (wc.isDestroyed()) return;
  if (quick.isMuted()) { wc.setAudioMuted(true); return; }
  wc.executeJavaScript(`document.querySelectorAll('video, audio').forEach(m => { m.__bvVol = m.volume; m.volume = 0; })`, true).catch(() => {}).then(() => {
    if (wc.isDestroyed()) return;
    wc.setAudioMuted(false);
    wc.executeJavaScript(`${MEDIA_RAMP}(1, 700)`, true).catch(() => {});
  });
}

// ---------- The time left in the break ----------
// Some players (HBO Max) count down one ad at a time and say which ad of the
// break it is ("1 of 2 :13"). The break's time is the current ad's time plus the
// ads still to come, each taken to be as long as the ads seen so far in the break.
function breakTime(report) {
  const left = report.remaining;
  if (!Number.isFinite(left)) return left;
  const pod = report.pod;
  if (!pod || !(pod.count > 1)) return left;
  const lens = active.lens || (active.lens = {});
  if (!(lens[pod.index] >= left)) lens[pod.index] = left; // each ad's length: its first (largest) reading
  const seen = Object.values(lens);
  const each = seen.reduce((a, b) => a + b, 0) / seen.length;
  return left + Math.max(0, pod.count - pod.index) * Math.round(each);
}

function paint() {
  if (!cover || cover.isDestroyed() || !active) return;
  const s = Number.isFinite(active.remaining) ? Math.max(0, Math.round(active.remaining)) : null;
  cover.webContents.executeJavaScript(`setTime(${s === null ? 'null' : s}, ${JSON.stringify(active.pod || null)})`).catch(() => {});
}

// Counts down between the page's reports, so the clock moves every second.
let ticker = null;
function tick() {
  if (!active) return;
  // A piece that ended while the break goes on: the next one.
  if (cover && !cover.isDestroyed()) cover.webContents.executeJavaScript('window.needNext').then(n => { if (n && active) playNext(); }).catch(() => {});
  if (active.dismissed) return;
  if (Number.isFinite(active.remaining) && active.remaining > 0) { active.remaining -= 1; paint(); }
}

function start(wc, report) {
  const win = BrowserWindow.fromWebContents(wc);
  if (!win) return;
  active = { wc, win, remaining: null, dismissed: false, text: report.text, service: serviceOf(wc), pod: report.pod || null };
  active.remaining = breakTime(report);
  fadeOutSound(wc);
  clearTimeout(release);
  if (!cover) makeCover();
  const display = screen.getDisplayMatching(win.getBounds());
  cover.setBounds(quick.overscan(display.bounds));
  paint();
  showCover();
  const startMusic = () => playNext();
  if (cover.webContents.isLoading()) cover.webContents.once('did-finish-load', startMusic); else startMusic();
  clearInterval(ticker);
  ticker = setInterval(tick, 1000);
  // A cover that outlasts any ad break means the marker was misread: give the picture back.
  clearTimeout(active.limit);
  active.limit = setTimeout(() => { if (active && active.wc === wc) finish(); }, 6 * 60 * 1000);
}

function finish() {
  if (!active) return;
  const { wc } = active;
  clearInterval(ticker); clearTimeout(active.limit);
  active = null;
  if (!wc.isDestroyed()) fadeInSound(wc);
  if (cover && !cover.isDestroyed()) { cover.webContents.executeJavaScript('stopMusic()').catch(() => {}); hideCover(); } // the music fades out as the show returns
  // Released after five minutes without another ad (made again for the next break).
  clearTimeout(release);
  release = setTimeout(() => { if (!active && cover && !cover.isDestroyed()) cover.destroy(); }, 5 * 60 * 1000);
}

// Any button while covered: show the ad (sound stays off) until it ends.
function dismiss() {
  if (!active || active.dismissed) return false;
  active.dismissed = true;
  hideCover();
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
      // With "1 of 2", the reading is the break's time (see breakTime).
      if (report.pod) active.pod = report.pod;
      const left = breakTime(report);
      if (Number.isFinite(left) && (!Number.isFinite(active.remaining) || Math.abs(left - active.remaining) > 2)) active.remaining = left;
      active.text = report.text;
      paint();
      return;
    }
    if (active) finish();
    start(wc, report);
  } else if (active && active.wc === wc) finish();
}

// ---------- Full screen for players that start inside the page ----------
// YouTube fills the window by itself (its video page is shown like an embed: service-preload).
const AUTO_FULLSCREEN = new Set(['disney', 'pluto', 'tubi']);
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

async function note(wc) {
  if (!wc || wc.isDestroyed()) return;
  const snap = await wc.executeJavaScript(SNAPSHOT, true).catch(() => null);
  if (!snap) return;
  const lines = [
    `=== ${new Date().toISOString()} · ${serviceOf(wc) || 'service'} · Black screen pressed`,
    `page: ${snap.url}  videos: ${snap.videos.join(', ') || 'none'}`,
    ...snap.lines.map(l => '  ' + l), ''
  ];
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
  if (win && !win.isDestroyed()) note(win.webContents);
}

function init({ isServiceWc, serviceIdOf, playbackWindow }) {
  isService = isServiceWc; serviceOf = serviceIdOf; currentWindow = playbackWindow;
  ipcMain.on('ad:state', (event, report) => { if (isService(event.sender)) update(event.sender, report); });
  ipcMain.handle('ad:config', event => ({ enabled: isService(event.sender) && enabled(), autoFullscreen: AUTO_FULLSCREEN.has(serviceOf(event.sender)) }));
  ipcMain.on('svc:ytQuality', event => { event.returnValue = isService(event.sender) ? ((store.get('streaming') || {}).ytQuality || 'auto') : 'auto'; });
  // Playback trouble reported by a service page, for the log.
  ipcMain.on('svc:log', (event, msg) => { if (isService(event.sender) && typeof msg === 'string') log.warn(`${serviceOf(event.sender)}: ${msg.slice(0, 300)}`); });
  // YouTube's Skip button, pressed with a real click (the page ignores scripted ones).
  // YouTube's Skip button, pressed as a person would: a click on it, and with
  // enter, Enter as well (the page has focused the button).
  ipcMain.on('ad:skip', (event, x, y, enter) => {
    const wc = event.sender;
    if (!isService(wc) || serviceOf(wc) !== 'youtube' || !Number.isFinite(x) || !Number.isFinite(y)) return;
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    setTimeout(() => {
      if (wc.isDestroyed()) return;
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      if (enter) require('./services').pressKey(wc, { keyCode: 'Enter', char: '\r' }); // marked as Belvedere's own: the cover stays
    }, 40);
  });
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

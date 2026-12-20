'use strict';
// Streaming services: sign-in windows, login detection and playback windows.
// Each service has its own persistent browser partition, so logins survive
// restarts and ad reduction and the region connection can be set per service.
const path = require('path');
const { BrowserWindow, session, ipcMain } = require('electron');
const store = require('./store');
const adblock = require('./adblock');
const tunnel = require('./tunnel');

// tmdbProviderIds map to TMDB "watch provider" ids (data supplied by JustWatch).
const SERVICES = [
  { id: 'netflix', name: 'Netflix', color: '#E50914', home: 'https://www.netflix.com/browse', login: 'https://www.netflix.com/login', search: 'https://www.netflix.com/search?q=', domain: 'netflix.com', authCookies: ['NetflixId', 'SecureNetflixId'], tmdbProviderIds: [8] },
  { id: 'disney', name: 'Disney+', color: '#113CCF', home: 'https://www.disneyplus.com/home', login: 'https://www.disneyplus.com/login', search: 'https://www.disneyplus.com/search?q=', domain: 'disneyplus.com', authCookies: [], tmdbProviderIds: [337] },
  { id: 'max', name: 'Max', color: '#002BE7', home: 'https://play.max.com/', login: 'https://auth.max.com/login', search: 'https://play.max.com/search?q=', domain: 'max.com', authCookies: [], tmdbProviderIds: [1899, 384] },
  { id: 'prime', name: 'Prime Video', color: '#00A8E1', home: 'https://www.amazon.com/gp/video/storefront', login: 'https://www.amazon.com/ap/signin', search: 'https://www.amazon.com/gp/video/search?phrase=', domain: 'amazon.com', authCookies: ['at-main', 'sess-at-main'], tmdbProviderIds: [9, 119] },
  { id: 'hulu', name: 'Hulu', color: '#1CE783', home: 'https://www.hulu.com/hub/home', login: 'https://auth.hulu.com/web/login', search: 'https://www.hulu.com/search?q=', domain: 'hulu.com', authCookies: ['_hulu_session'], tmdbProviderIds: [15] },
  { id: 'appletv', name: 'Apple TV+', color: '#A2AAAD', home: 'https://tv.apple.com/', login: 'https://tv.apple.com/login', search: 'https://tv.apple.com/search?term=', domain: 'apple.com', authCookies: ['myacinfo'], tmdbProviderIds: [350] },
  { id: 'peacock', name: 'Peacock', color: '#F4C400', home: 'https://www.peacocktv.com/watch/home', login: 'https://www.peacocktv.com/signin', search: 'https://www.peacocktv.com/watch/search?q=', domain: 'peacocktv.com', authCookies: [], tmdbProviderIds: [386] },
  { id: 'paramount', name: 'Paramount+', color: '#0064FF', home: 'https://www.paramountplus.com/home/', login: 'https://www.paramountplus.com/account/signin/', search: 'https://www.paramountplus.com/search/?q=', domain: 'paramountplus.com', authCookies: [], tmdbProviderIds: [531] },
  { id: 'tubi', name: 'Tubi', color: '#7B2FF7', free: true, home: 'https://tubitv.com/home', login: 'https://tubitv.com/login', search: 'https://tubitv.com/search/', domain: 'tubitv.com', authCookies: [], tmdbProviderIds: [73] },
  { id: 'pluto', name: 'Pluto TV', color: '#0E9F8E', free: true, home: 'https://pluto.tv/live-tv', login: 'https://pluto.tv/', search: 'https://pluto.tv/search/details?query=', domain: 'pluto.tv', authCookies: [], tmdbProviderIds: [300] },
  { id: 'youtube', name: 'YouTube', color: '#FF0033', home: 'https://www.youtube.com/tv', login: 'https://accounts.google.com/ServiceLogin?service=youtube', search: 'https://www.youtube.com/results?search_query=', domain: 'youtube.com', authCookies: ['SAPISID', '__Secure-3PSID'], tmdbProviderIds: [192] }
];

let keyHandler = null;   // set by main: maps a key to 'back' / 'home' using the user's remote map
let playback = null;     // the one open service window

// Sites only get what streaming needs; notifications, location, camera etc. are refused.
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'mediaKeySystem', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock']);
const PRELOAD = path.join(__dirname, 'service-preload.js');
const prepared = new Set();
const byId = id => SERVICES.find(s => s.id === id);

function sessionFor(id) {
  const ses = session.fromPartition(`persist:svc-${id}`);
  if (!prepared.has(id)) {
    prepared.add(id);
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    // Many services reject the Electron user agent; present as desktop Chrome.
    ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/\S+/, '').replace(/\s?belvedere\/\S+/i, ''));
  }
  return ses;
}

const adReductionOn = id => Boolean(store.get('streaming').adReduction[id]);

// Applies ad reduction and the region route to a service's session before it opens.
// For a service marked for a region, also confirms the connection's country
// (unless the caller already chose to open it anyway).
async function prepare(id, { skipRegionCheck = false } = {}) {
  const ses = sessionFor(id);
  await adblock.set(ses, adReductionOn(id)).catch(() => false); // filters unavailable offline: open anyway
  if (tunnel.routes(id)) {
    const port = await tunnel.ensure(); // throws if the tunnel cannot start: never fall back to the direct route
    await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<local>' });
  } else {
    await ses.setProxy({ mode: 'direct' });
  }
  await ses.closeAllConnections();
  const want = tunnel.expects(id);
  if (want && !skipRegionCheck) {
    const here = await tunnel.where(ses).catch(() => null);
    if (!here || !here.country) throw new Error('REGION_CHECK_FAILED');
    if (here.country !== want) throw new Error(`REGION_MISMATCH:${here.country}`);
  }
  return ses;
}

async function detectSignedIn(service) {
  const cookies = await sessionFor(service.id).cookies.get({ domain: service.domain });
  if (service.authCookies.length) return cookies.some(c => service.authCookies.includes(c.name));
  return null; // unknown: no reliable cookie for this service, rely on user confirmation
}

async function list() {
  const saved = store.get('services');
  return Promise.all(SERVICES.map(async svc => {
    const cfg = saved[svc.id] || {};
    const extras = { adReduction: adReductionOn(svc.id), routed: tunnel.routes(svc.id), region: tunnel.expects(svc.id) };
    // Free services (Tubi, Pluto TV) play without an account, so they count as ready.
    if (svc.free) return { ...svc, ...extras, enabled: true, signedIn: true, detection: 'free' };
    const detected = await detectSignedIn(svc).catch(() => null);
    const signedIn = detected === null ? Boolean(cfg.signedInOverride) : detected;
    return { ...svc, ...extras, enabled: Boolean(cfg.enabled), signedIn, detection: detected === null ? 'manual' : 'automatic' };
  }));
}

function configure(id, patch) {
  store.update('services', all => ({ ...all, [id]: { ...(all[id] || {}), ...patch } }));
  return list();
}

function setAdReduction(id, on) {
  if (!byId(id)) throw new Error('UNKNOWN_SERVICE');
  store.update('streaming', s => ({ ...s, adReduction: { ...s.adReduction, [id]: Boolean(on) } }));
  if (prepared.has(id)) adblock.set(sessionFor(id), Boolean(on)).catch(() => {});
  return list();
}

function openWindow(id, url, { fullscreen, parent }) {
  const partition = `persist:svc-${id}`;
  const webPreferences = { partition, contextIsolation: true, sandbox: true, plugins: true, preload: PRELOAD };
  const win = new BrowserWindow({ parent, fullscreen, backgroundColor: '#110F0C', autoHideMenuBar: true, show: false, webPreferences });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !keyHandler) return;
    // Backspace and printable keys belong to the site (search boxes, sign-in forms).
    if (input.key === 'Backspace' || input.key.length === 1) return;
    const action = keyHandler(input);
    if (action === 'home') { event.preventDefault(); win.close(); }
    else if (action === 'back') { event.preventDefault(); goBack(win, input.shift); }
  });
  // Pop-ups (e.g. "Sign in with Google") stay inside the same signed-in session.
  win.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences } }));
  win.once('ready-to-show', () => win.show());
  win.loadURL(url);
  return win;
}

function goBack(win, closeNow) {
  if (!closeNow && win.webContents.navigationHistory.canGoBack()) win.webContents.navigationHistory.goBack();
  else win.close();
}

async function signIn(id, parent) {
  const svc = byId(id);
  await prepare(id, { skipRegionCheck: true });
  return new Promise(resolve => {
    const win = openWindow(id, svc.login, { fullscreen: false, parent });
    win.setSize(1100, 800); win.center();
    win.on('closed', () => {
      configure(id, { enabled: true });
      resolve(list());
    });
  });
}

async function signOut(id) {
  await sessionFor(id).clearStorageData();
  return configure(id, { signedInOverride: false });
}

async function launch(id, { query, url, skipRegionCheck } = {}, parent) {
  const svc = byId(id);
  const target = url || (query ? svc.search + encodeURIComponent(query) : svc.home);
  if (playback && !playback.isDestroyed()) playback.close();
  await prepare(id, { skipRegionCheck });
  playback = openWindow(id, target, { fullscreen: true, parent });
  playback.on('closed', () => { playback = null; if (parent && !parent.isDestroyed()) parent.focus(); });
  return true;
}

// ---- Xbox controller inside service windows (see service-preload.js) ----
const KEYS = {
  up: { keyCode: 'Up' }, down: { keyCode: 'Down' }, left: { keyCode: 'Left' }, right: { keyCode: 'Right' },
  select: { keyCode: 'Enter' }, playPause: { keyCode: 'Space', char: ' ' }, fullscreen: { keyCode: 'F', char: 'f' },
  nextControl: { keyCode: 'Tab' }, prevControl: { keyCode: 'Tab', modifiers: ['shift'] }
};

function pressKey(wc, { keyCode, char, modifiers = [] }) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (char) wc.sendInputEvent({ type: 'char', keyCode: char, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

// Other embedded pages (the content-review panel) can join the controller bridge
// with their own Back / Home behaviour.
const extraTargets = new Map(); // partition -> { back(wc), home(wc) }
function addPadTarget(partition, handlers) { extraTargets.set(partition, handlers); }
const extraFor = wc => { for (const [p, hnd] of extraTargets) if (wc.session === session.fromPartition(p)) return hnd; return null; };

function registerPadBridge() {
  const padEnabled = () => store.get('remote').device === 'xbox';
  const isService = wc => SERVICES.some(s => wc.session === session.fromPartition(`persist:svc-${s.id}`)) || Boolean(extraFor(wc));
  ipcMain.handle('pad:config', event => ({ enabled: isService(event.sender) && padEnabled() }));
  ipcMain.on('pad:pointer', (event, x, y) => {
    if (!isService(event.sender) || !padEnabled()) return;
    event.sender.sendInputEvent({ type: 'mouseMove', x, y });
  });
  ipcMain.on('pad:scroll', (event, x, y, dx, dy) => {
    if (!isService(event.sender) || !padEnabled()) return;
    event.sender.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: -dx, deltaY: -dy, canScroll: true });
  });
  ipcMain.on('pad:action', (event, action, x, y) => {
    if (!isService(event.sender) || !padEnabled()) return;
    const wc = event.sender;
    const extra = extraFor(wc);
    if (extra && (action === 'back' || action === 'home')) return extra[action](wc);
    const win = BrowserWindow.fromWebContents(wc);
    if (!win) return;
    if (action === 'back') return goBack(win, false);
    if (action === 'home') return win.close();
    if (action === 'click') {
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      // Chromium needs the release in a later task for the press to count as a click.
      setTimeout(() => { if (!wc.isDestroyed()) wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 }); }, 40);
      return;
    }
    if (KEYS[action]) pressKey(wc, KEYS[action]);
  });
}

module.exports = {
  SERVICES, list, configure, setAdReduction, signIn, signOut, launch, registerPadBridge, addPadTarget,
  ALLOWED_PERMISSIONS, PRELOAD, setKeyHandler: fn => { keyHandler = fn; }, keyAction: input => (keyHandler ? keyHandler(input) : null)
};

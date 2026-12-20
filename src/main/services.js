'use strict';
// Streaming services: sign-in windows, login detection and playback windows.
// All services share one persistent browser partition, so logins survive restarts.
const { BrowserWindow, session } = require('electron');
const store = require('./store');

const PARTITION = 'persist:streaming';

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
let sessionReady = false;

function streamingSession() {
  const ses = session.fromPartition(PARTITION);
  if (!sessionReady) {
    sessionReady = true;
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  }
  // Many services reject the Electron user agent; present as desktop Chrome.
  ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/\S+/, '').replace(/\s?belvedere\/\S+/i, ''));
  return ses;
}

async function detectSignedIn(service) {
  const cookies = await streamingSession().cookies.get({ domain: service.domain });
  if (service.authCookies.length) return cookies.some(c => service.authCookies.includes(c.name));
  return null; // unknown: no reliable cookie for this service, rely on user confirmation
}

async function list() {
  const saved = store.get('services');
  return Promise.all(SERVICES.map(async svc => {
    const cfg = saved[svc.id] || {};
    const detected = await detectSignedIn(svc).catch(() => null);
    // Free services (Tubi, Pluto TV) play without an account, so they count as ready.
    if (svc.free) return { ...svc, enabled: true, signedIn: true, detection: 'free' };
    const signedIn = detected === null ? Boolean(cfg.signedInOverride) : detected;
    return { ...svc, enabled: Boolean(cfg.enabled), signedIn, detection: detected === null ? 'manual' : 'automatic' };
  }));
}

function configure(id, patch) {
  store.update('services', all => ({ ...all, [id]: { ...(all[id] || {}), ...patch } }));
  return list();
}

function openWindow(url, { fullscreen, parent }) {
  const win = new BrowserWindow({
    parent, fullscreen, backgroundColor: '#0B0D11', autoHideMenuBar: true, show: false,
    webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, plugins: true }
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !keyHandler) return;
    // Backspace and printable keys belong to the site (search boxes, sign-in forms).
    if (input.key === 'Backspace' || input.key.length === 1) return;
    const action = keyHandler(input);
    if (action === 'home') { event.preventDefault(); win.close(); }
    else if (action === 'back') {
      event.preventDefault();
      if (win.webContents.navigationHistory.canGoBack() && !input.shift) win.webContents.navigationHistory.goBack();
      else win.close();
    }
  });
  // Pop-ups (e.g. "Sign in with Google") stay inside the same signed-in session.
  win.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true } } }));
  win.once('ready-to-show', () => win.show());
  win.loadURL(url);
  return win;
}

function signIn(id, parent) {
  const svc = SERVICES.find(s => s.id === id);
  return new Promise(resolve => {
    const win = openWindow(svc.login, { fullscreen: false, parent });
    win.setSize(1100, 800); win.center();
    win.on('closed', async () => {
      configure(id, { enabled: true });
      resolve(list());
    });
  });
}

async function signOut(id) {
  const svc = SERVICES.find(s => s.id === id);
  const ses = streamingSession();
  const cookies = await ses.cookies.get({ domain: svc.domain });
  await Promise.all(cookies.map(c => ses.cookies.remove(`http${c.secure ? 's' : ''}://${c.domain.replace(/^\./, '')}${c.path}`, c.name)));
  return configure(id, { signedInOverride: false });
}

function launch(id, { query, url } = {}, parent) {
  const svc = SERVICES.find(s => s.id === id);
  const target = url || (query ? svc.search + encodeURIComponent(query) : svc.home);
  if (playback && !playback.isDestroyed()) playback.close();
  playback = openWindow(target, { fullscreen: true, parent });
  playback.on('closed', () => { playback = null; if (parent && !parent.isDestroyed()) parent.focus(); });
  return true;
}

module.exports = { SERVICES, list, configure, signIn, signOut, launch, streamingSession, setKeyHandler: fn => { keyHandler = fn; } };

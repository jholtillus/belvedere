'use strict';
// Streaming services: sign-in windows, login detection and playback windows.
// Each service has its own persistent browser partition, so logins survive
// restarts and ad reduction and the region connection can be set per service.
const path = require('path');
const { app, BrowserWindow, session, ipcMain } = require('electron');
const store = require('./store');
const adblock = require('./adblock');
const tunnel = require('./tunnel');
const deeplinks = require('./deeplinks');
const ads = require('./ads');
const loader = require('./loader');
const autoplay = require('./autoplay');
const quick = require('./quick');
const log = require('./logger');
const fs = require('fs');

// castlabs EVS writes the VMP signature next to the executable. Netflix refuses
// to play in an unsigned player; most other services play at lower quality.
const vmpSigned = () => { try { return fs.existsSync(`${process.execPath}.sig`); } catch { return false; } };
const NEEDS_VMP = new Set(['netflix']);

// tmdbProviderIds map to TMDB "watch provider" ids (data supplied by JustWatch).
const SERVICES = [
  { id: 'netflix', name: 'Netflix', color: '#E50914', home: 'https://www.netflix.com/browse', login: 'https://www.netflix.com/login', search: 'https://www.netflix.com/search?q=', domain: 'netflix.com', authCookies: ['NetflixId', 'SecureNetflixId'], tmdbProviderIds: [8] },
  { id: 'disney', name: 'Disney+', color: '#113CCF', home: 'https://www.disneyplus.com/home', login: 'https://www.disneyplus.com/login', search: 'https://www.disneyplus.com/search?q=', domain: 'disneyplus.com', authCookies: [], signedInUrl: /^https:\/\/www\.disneyplus\.com\/(?:[a-z]{2}-[a-z]{2}\/)?(?:home|browse|select-profile|profiles?|search|watchlist|movies|series|entity-|play\/)/i, tmdbProviderIds: [337] },
  { id: 'max', name: 'HBO Max', color: '#002BE7', home: 'https://play.hbomax.com/', login: 'https://auth.hbomax.com/login', search: 'https://play.hbomax.com/search?q=', domain: 'hbomax.com', authCookies: [], signedInUrl: /^https:\/\/play\.hbomax\.com\//i, signedOutUrl: /^https:\/\/www\.hbomax\.com\/(?!$)/i, tmdbProviderIds: [1899, 384] },
  { id: 'prime', name: 'Prime Video', color: '#00A8E1', home: 'https://www.amazon.com/gp/video/storefront', login: 'https://www.amazon.com/ap/signin?openid.pape.max_auth_age=0&openid.return_to=https%3A%2F%2Fwww.amazon.com%2Fgp%2Fvideo%2Fstorefront&openid.identity=http%3A%2F%2Fspecs.openid.net%2Fauth%2F2.0%2Fidentifier_select&openid.assoc_handle=usflex&openid.mode=checkid_setup&openid.claimed_id=http%3A%2F%2Fspecs.openid.net%2Fauth%2F2.0%2Fidentifier_select&openid.ns=http%3A%2F%2Fspecs.openid.net%2Fauth%2F2.0', search: 'https://www.amazon.com/s?i=instant-video&k=', domain: 'amazon.com', authCookies: ['at-main', 'sess-at-main'], tmdbProviderIds: [9, 119] },
  { id: 'hulu', name: 'Hulu', color: '#1CE783', home: 'https://www.hulu.com/hub/home', login: 'https://auth.hulu.com/web/login', search: 'https://www.hulu.com/search?q=', domain: 'hulu.com', authCookies: ['_hulu_session'], tmdbProviderIds: [15] },
  { id: 'appletv', name: 'Apple TV+', color: '#A2AAAD', home: 'https://tv.apple.com/', login: 'https://tv.apple.com/login', search: 'https://tv.apple.com/search?term=', domain: 'apple.com', authCookies: ['myacinfo'], tmdbProviderIds: [350] },
  { id: 'peacock', name: 'Peacock', color: '#F4C400', home: 'https://www.peacocktv.com/watch/home', login: 'https://www.peacocktv.com/signin', search: 'https://www.peacocktv.com/watch/search?q=', domain: 'peacocktv.com', authCookies: [], signedInUrl: /^https:\/\/www\.peacocktv\.com\/watch\//i, tmdbProviderIds: [386] },
  { id: 'paramount', name: 'Paramount+', color: '#0064FF', home: 'https://www.paramountplus.com/home/', login: 'https://www.paramountplus.com/account/signin/', search: 'https://www.paramountplus.com/search/?q=', domain: 'paramountplus.com', authCookies: [], signedInUrl: /^https:\/\/www\.paramountplus\.com\/(?:[a-z]{2}\/)?(?:home|browse|shows|movies|live-tv|search|account\/profiles)/i, tmdbProviderIds: [531] },
  { id: 'tubi', unmuteOnPlay: true, name: 'Tubi', color: '#7B2FF7', free: true, home: 'https://tubitv.com/home', login: 'https://tubitv.com/login', search: 'https://tubitv.com/search/', domain: 'tubitv.com', authCookies: [], tmdbProviderIds: [73] },
  { id: 'pluto', unmuteOnPlay: true, name: 'Pluto TV', color: '#0E9F8E', free: true, home: 'https://pluto.tv/live-tv', login: 'https://pluto.tv/', search: 'https://pluto.tv/search?query=', domain: 'pluto.tv', authCookies: [], tmdbProviderIds: [300] },
  { id: 'youtube', name: 'YouTube', color: '#FF0033', home: 'https://www.youtube.com/tv', login: 'https://accounts.google.com/ServiceLogin?service=youtube', search: 'https://www.youtube.com/results?search_query=', domain: 'youtube.com', authCookies: ['SAPISID', '__Secure-3PSID'], tmdbProviderIds: [192, 235] } // YouTube (rent/buy, and free films) and YouTube Free; not YouTube Premium (needs its own subscription)
];

let keyHandler = null;   // set by main: maps a key to 'back' / 'home' using the user's remote map
let playback = null;     // the one open service window

// Sites only get what streaming needs; notifications, location, camera etc. are refused.
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'mediaKeySystem', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock']);
const PRELOAD = path.join(__dirname, 'service-preload.js');
const prepared = new Set();

// Google refuses to sign in from browsers built into apps ("This browser or app
// may not be secure"), and recognises them by Chrome's client-hint headers. Its
// sign-in pages are given a Firefox identity instead: these headers here, and
// the matching values the page itself reads, in service-preload.js.
const GOOGLE_SIGN_IN = ['https://accounts.google.com/*', 'https://accounts.youtube.com/*'];
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
function googleSignInHeaders(details, cb) {
  // Only for the sign-in window itself. YouTube's player also calls
  // accounts.youtube.com in the background while a video plays; those requests
  // stay as the browser made them (a different browser identity mid-video makes
  // Google refuse the video).
  let page = '';
  try { page = details.webContents ? details.webContents.getURL() : ''; } catch { /* closing */ }
  if (!/^https:\/\/accounts\.(google|youtube)\.com\//.test(page)) { cb({}); return; }
  const headers = {};
  for (const [k, v] of Object.entries(details.requestHeaders)) if (!/^sec-ch-ua/i.test(k)) headers[k] = v;
  headers['User-Agent'] = FIREFOX_UA;
  cb({ requestHeaders: headers });
}
const byId = id => SERVICES.find(s => s.id === id);

// YouTube's video requests that fail or are refused, for the log (at most one
// line every 10 s): a refusal about a minute into every video means YouTube's
// servers stopped sending it.
function watchVideoRequests(ses) {
  let last = 0, count = 0;
  const note = what => {
    count++;
    const now = Date.now();
    if (now - last < 10000) return;
    log.warn(`youtube: video request ${what}${count > 1 ? ` (${count} since the last note)` : ''}`);
    last = now; count = 0;
  };
  const urls = ['*://*.googlevideo.com/*', '*://*.youtube.com/youtubei/*'];
  ses.webRequest.onCompleted({ urls }, d => { if (d.statusCode >= 400) note(`refused: ${d.statusCode} ${new URL(d.url).hostname}${new URL(d.url).pathname.slice(0, 40)}`); });
  ses.webRequest.onErrorOccurred({ urls }, d => { if (d.error !== 'net::ERR_ABORTED') note(`failed: ${d.error} ${new URL(d.url).hostname}`); });
}

function sessionFor(id) {
  const ses = session.fromPartition(`persist:svc-${id}`);
  if (!prepared.has(id)) {
    prepared.add(id);
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
    // Many services reject the Electron user agent; present as desktop Chrome.
    // As Chrome itself sends it: the major version only ("Chrome/142.0.0.0").
    // YouTube keeps the browser's own identity (only Belvedere's name taken
    // out): its player check compares the user agent with the browser's client
    // hints, and refuses the video stream when they disagree.
    const own = ses.getUserAgent().replace(/\s?belvedere\/\S+/i, '');
    ses.setUserAgent(id === 'youtube' ? own : own.replace(/\s?Electron\/\S+/, '').replace(/Chrome\/(\d+)[\d.]*/, 'Chrome/$1.0.0.0'));
    ses.webRequest.onBeforeSendHeaders({ urls: GOOGLE_SIGN_IN }, googleSignInHeaders);
    if (id === 'youtube') watchVideoRequests(ses);
  }
  return ses;
}

// Never on YouTube: it stalls or blacks out playback when it detects ad blocking.
// Its ads are covered (ads.js) and skipped when it allows instead.
const NO_REDUCTION = new Set(['youtube']);
const adReductionOn = id => !NO_REDUCTION.has(id) && Boolean(store.get('streaming').adReduction[id]);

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
  } else if (!want && !skipRegionCheck && awayCheckApplies(id)) {
    // Surfshark routes all of Belvedere, so a service meant to open at home
    // (Netflix, say) can find itself abroad. Services treat a sign-in from a
    // VPN country as a new device or outside the household and ask to verify.
    const here = await tunnel.where(ses, 4000).catch(() => null);
    const home = store.get('catalog').region;
    if (here && here.country && home && here.country !== home) throw new Error(`REGION_AWAY:${here.country}`);
  }
  return ses;
}

// Only when a VPN is in use for some service (services marked for a region)
// and the service has an account to protect. In the per-service mode this
// catches the Surfshark app still routing all of Belvedere.
function awayCheckApplies(id) {
  const t = store.get('tunnel') || {};
  const svc = byId(id);
  return Boolean(svc && !svc.free && (t.services || []).length);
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
    const extras = { adReduction: adReductionOn(svc.id), routed: tunnel.routes(svc.id), region: tunnel.expects(svc.id),
      unsignedPlayer: NEEDS_VMP.has(svc.id) && process.platform === 'win32' && !vmpSigned(), packaged: app.isPackaged };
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
  // Videos may start with sound (Tubi otherwise starts muted), and keep running
  // at full speed while the black screen covers them.
  const webPreferences = { partition, contextIsolation: true, sandbox: true, plugins: true, preload: PRELOAD, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false };
  // On Belvedere's own screen, so full screen fills that screen.
  const { screen } = require('electron');
  const onScreen = parent && !parent.isDestroyed() ? require('./displays').boundsOn(screen.getDisplayMatching(parent.getBounds()), { width: 1400, height: 860 }) : {};
  const win = new BrowserWindow({ parent, ...onScreen, fullscreen, backgroundColor: '#0B0F15', autoHideMenuBar: true, show: false, webPreferences });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !keyHandler) return;
    if (Date.now() < ownKeysUntil) return; // a key Belvedere pressed for the remote or controller
    const action = keyHandler(input);
    // Quick buttons (black screen, mute) work on any key they are set to; while
    // the screen is black, any key brings it back.
    // While an ad is covered, any other button shows it (sound stays off until it ends).
    const playKey = action === 'playPause' || input.key === ' ' || input.key === 'MediaPlayPause' || input.key === 'MediaPlay' || input.key === 'MediaPause';
    if (playKey && ads.covering() && !quick.isBlackout()) { event.preventDefault(); playPauseUnderCover(win.webContents); return; }
    if (action !== 'blackout' && action !== 'mute' && ads.dismiss()) { event.preventDefault(); return; }
    if (action === 'blackout' && !quick.isBlackout()) ads.noteManual();
    const quickAction = action === 'blackout' || action === 'mute' ? action : quick.isBlackout() ? 'lift' : null;
    if (quickAction && quick.handle(quickAction, win)) { event.preventDefault(); return; }
    // A remote's or controller's Play / Pause key: the Space bar, which every service's player uses.
    if (input.key === 'MediaPlayPause' || input.key === 'MediaPlay' || input.key === 'MediaPause') { event.preventDefault(); playPause(win.webContents); return; }
    // Backspace and printable keys belong to the site (search boxes, sign-in forms).
    if (input.key === 'Backspace' || input.key.length === 1) return;
    if (action === 'home') { event.preventDefault(); win.close(); }
    else if (action === 'back') { event.preventDefault(); goBack(win, input.shift); }
  });
  // Pop-ups (e.g. "Sign in with Google") stay inside the same signed-in session.
  win.webContents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences } }));
  // No scrollbars on a TV: the pages still scroll with the remote and controller.
  win.webContents.on('dom-ready', () => {
    win.webContents.insertCSS('html, body { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }', { cssOrigin: 'user' }).catch(() => {});
  });
  // A page that stops answering (a frozen video) is written to the log, and
  // reloaded if it hasn't recovered after 20 seconds.
  let hung = null;
  win.webContents.on('unresponsive', () => {
    log.warn(`${id}: page not responding`);
    clearTimeout(hung);
    hung = setTimeout(() => { if (!win.isDestroyed()) { log.warn(`${id}: page reloaded after not responding`); win.webContents.forcefullyCrashRenderer(); } }, 20000); // reloaded by main.js (render-process-gone)
  });
  win.webContents.on('responsive', () => { if (hung) { clearTimeout(hung); hung = null; log.info(`${id}: page responding again`); } });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => log.info(`${id}: closed`));
  win.loadURL(url);
  return win;
}

// Some players (Tubi) start every video muted and wait for a click on their
// sound button. Turn the sound on when a video starts, once per video, so a
// later mute by the viewer is left alone.
const UNMUTE = `(() => {
  if (window.__belvedereUnmute) return;
  window.__belvedereUnmute = true;
  const done = new WeakMap();
  document.addEventListener('playing', e => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement) || done.get(v) === v.currentSrc) return;
    done.set(v, v.currentSrc);
    if (v.muted || v.volume === 0) {
      const btn = document.querySelector('[aria-label*="unmute" i], [data-test-id*="unmute" i], [class*="unmute" i]');
      if (btn) btn.click();
      setTimeout(() => { if (v.muted) v.muted = false; if (v.volume === 0) v.volume = 1; }, 300);
    }
  }, true);
})()`;
function unmuteOnPlay(wc) {
  const run = () => { if (!wc.isDestroyed()) wc.executeJavaScript(UNMUTE).catch(() => {}); };
  wc.on('dom-ready', run);
  wc.on('did-navigate-in-page', run);
}

// Back from a title: to the title's page on the service, then out to Belvedere,
// however many pages (profile choice, search, player) came in between.
// Prime Video and Tubi keep their player on the title's page, so plain history suits them.
const titlePages = new WeakMap(); // service page -> the title's page Belvedere opened
const PLAIN_BACK = new Set(['prime', 'tubi']);
const samePage = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.host === y.host && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, ''); } catch { return false; } };

const backs = new WeakMap(); // service page -> { url, at, toTitle } of the last Back

function goBack(win, closeNow) {
  const wc = win.webContents, nav = wc.navigationHistory;
  if (closeNow) return win.close();
  // Back always gets out in the end: a second Back that finds the page where the
  // last one left it (a site holding on to its page, as Pluto TV's live mini player
  // does), or the Back right after returning to the title's page, closes the window.
  const now = Date.now(), last = backs.get(wc), here = wc.getURL();
  if (last && ((last.url === here && now - last.at < 5000) || (last.toTitle && now - last.at < 30000))) return win.close();
  backs.set(wc, { url: here, at: now, toTitle: false });
  const markTitle = () => backs.set(wc, { url: here, at: now, toTitle: true });
  const id = serviceIdOf(wc);
  const known = titlePages.get(wc);
  const pattern = deeplinks.titlePattern(id);
  if (!id || PLAIN_BACK.has(id) || (!known && !pattern)) {
    if (nav.canGoBack()) nav.goBack(); else win.close();
    return;
  }
  const isTitle = u => Boolean(u) && ((known && samePage(u, known)) || Boolean(pattern && pattern.test(u)));
  if (isTitle(wc.getURL())) return win.close();
  // The most recent title's page in this window's history.
  const entries = typeof nav.getAllEntries === 'function' ? nav.getAllEntries() : [];
  for (let i = nav.getActiveIndex() - 1; i >= 0; i--) {
    if (entries[i] && isTitle(entries[i].url)) { markTitle(); nav.goToIndex(i); return; }
  }
  if (known) { markTitle(); wc.loadURL(known); return; }   // e.g. Netflix, opened straight into its player
  if (nav.canGoBack()) nav.goBack(); else win.close();
}

// Pages that mean "not signed in" on any service.
const SIGNED_OUT_URL = /\/(?:identity|login|log-in|signin|sign-in|signup|sign-up|welcome|auth)\b|[?&]returnTo=/i;
const looksSignedIn = (svc, url) => Boolean(svc.signedInUrl && url && svc.signedInUrl.test(url) && !SIGNED_OUT_URL.test(url));

// For services without a readable login cookie (Disney+, HBO Max, Peacock,
// Paramount+): load the service's home page out of sight and see whether it stays
// on the signed-in app or is sent to its sign-in or marketing page.
function checkSignedIn(svc, { settleMs = 6000, capMs = 20000 } = {}) {
  if (!svc.signedInUrl) return Promise.resolve(null);
  return new Promise(resolve => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { partition: `persist:svc-${svc.id}`, contextIsolation: true, sandbox: true } });
    const wc = win.webContents;
    wc.setAudioMuted(true);
    let done = false, settle = null;
    // Signed in only if the page stayed on the app AND drew it: some text, no
    // password box, and no "Log in" / "Sign up" call to action on screen.
    const PAGE = `(() => {
      const t = document.body ? document.body.innerText : '';
      return { length: t.trim().length, password: Boolean(document.querySelector('input[type=password]')),
        cta: /\\b(log ?in|sign ?in|sign ?up|subscribe now|get started|start your free trial)\\b/i.test(t) };
    })()`;
    const finish = async verdict => {
      if (done) return;
      done = true; clearTimeout(settle); clearTimeout(cap);
      let result = verdict;
      if (result === undefined) {
        const url = win.isDestroyed() ? '' : wc.getURL();
        const page = looksSignedIn(svc, url) && !win.isDestroyed() ? await wc.executeJavaScript(PAGE, true).catch(() => null) : null;
        result = Boolean(page && page.length > 80 && !page.password && !page.cta);
      }
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };
    const bump = () => { clearTimeout(settle); settle = setTimeout(() => finish(), settleMs); };
    const cap = setTimeout(() => finish(), capMs);
    wc.on('did-navigate', bump);
    wc.on('did-navigate-in-page', bump);
    wc.on('did-fail-load', (_e, code, _desc, _url, isMain) => { if (isMain && code !== -3) finish(null); });
    wc.loadURL(svc.home).catch(() => {});
    bump();
  });
}

async function signIn(id, parent, { skipRegionCheck = false } = {}) {
  const svc = byId(id);
  // A service marked for a region signs in from anywhere; the others are
  // checked for being abroad, since that is what triggers security checks.
  await prepare(id, { skipRegionCheck: skipRegionCheck || Boolean(tunnel.expects(id)) });
  let lastUrl = '';
  await new Promise(resolve => {
    const win = openWindow(id, svc.login, { fullscreen: false, parent });
    win.setSize(1100, 800); win.center();
    const note = () => { try { lastUrl = win.webContents.getURL(); } catch { /* closing */ } };
    win.webContents.on('did-navigate', note);
    win.webContents.on('did-navigate-in-page', note);
    win.on('close', note);
    win.on('closed', resolve);
  });
  await flush(id); // keep the new login even if Belvedere is closed abruptly
  const patch = { enabled: true };
  if (svc.signedInUrl && !svc.free) {
    const verdict = looksSignedIn(svc, lastUrl) || await checkSignedIn(svc).catch(() => null);
    if (verdict === true) patch.signedInOverride = true;
  }
  configure(id, patch);
  return list();
}

// The user's own confirmation, for services whose sign-in can't be read.
function markSignedIn(id) {
  if (!byId(id)) throw new Error('UNKNOWN_SERVICE');
  return configure(id, { signedInOverride: true, enabled: true });
}

async function signOut(id) {
  await sessionFor(id).clearStorageData();
  return configure(id, { signedInOverride: false });
}

// item: { title, year, type } opens that title's own page where the service allows
// it (Prime Video, Pluto TV), otherwise the service's search for the title.
async function launch(id, { query, url, item, skipRegionCheck } = {}, parent) {
  const svc = byId(id);
  if (playback && !playback.isDestroyed()) playback.close();
  const ses = await prepare(id, { skipRegionCheck });
  const title = (item && item.title) || query;
  if (item) item = { ...item, autoPlay: autoplay.enabled(store) };
  const direct = !url && item ? await deeplinks.resolve(id, ses, { ...item, language: store.get('catalog').language }) : null;
  const viaHome = !url && !direct && item && deeplinks.typesSearch(id);
  const target = url || direct || (title && !viaHome ? svc.search + encodeURIComponent(title) : svc.home);
  playback = openWindow(id, target, { fullscreen: true, parent });
  // The login is written to disk when the window closes or is left (not on a
  // timer: writing during playback was the one thing Belvedere did every minute).
  playback.on('blur', () => flush(id));
  const pwc = playback.webContents;
  // Opening a title: a loading screen covers the trip through the service's pages.
  const loading = item && !url ? loader.cover(playback, { title: item.title, service: svc.name, color: svc.color, backdrop: item.backdrop }) : null;
  // On the title's page: a movie is started there (with the loading screen still up);
  // a show stays on its page to choose an episode. If Play can't be pressed, or
  // doesn't start the movie, the loading screen fades onto the title's page.
  const onTitle = page => {
    titlePages.set(pwc, page);
    if (!loading) return;
    if (item.type === 'tv' || !item.autoPlay || !autoplay.SERVICES.has(id)) return loading.arrived();
    loading.hold();
    autoplay.start(pwc, { title: item.title, titleUrl: page }, r => loading.release(r.playing ? null : autoplay.MESSAGES[r.reason]));
  };
  if (direct) {
    titlePages.set(pwc, direct);
    if (loading) pwc.once('did-finish-load', () => onTitle(direct));
  }
  const finding = !url && !direct && item && deeplinks.inPage(id, pwc, item, onTitle); // on from the search to the title's page
  if (loading && !direct && !finding) pwc.once('did-finish-load', () => loading.arrived()); // no finder for this service: its search page is the end
  if (svc.unmuteOnPlay) unmuteOnPlay(playback.webContents);
  // HBO Max sends a signed-out visitor from the app to its marketing site, which
  // refuses app addresses ("Access Denied"). Go to its sign-in page instead.
  if (svc.signedOutUrl) {
    const wc = playback.webContents;
    const guard = (_e, navUrl) => {
      if (!svc.signedOutUrl.test(navUrl) || wc.isDestroyed()) return;
      wc.off('did-navigate', guard);
      wc.loadURL(svc.login);
    };
    wc.on('did-navigate', guard);
  }
  playback.on('closed', () => {
    playback = null; flush(id);
    // Hand the keyboard and controller back to Belvedere's own page.
    if (parent && !parent.isDestroyed()) { parent.show(); parent.focus(); parent.webContents.focus(); }
  });
  return true;
}

// ---- Xbox controller inside service windows (see service-preload.js) ----
const KEYS = {
  up: { keyCode: 'Up' }, down: { keyCode: 'Down' }, left: { keyCode: 'Left' }, right: { keyCode: 'Right' },
  select: { keyCode: 'Enter' }, playPause: { keyCode: 'Space', char: ' ' }, fullscreen: { keyCode: 'F', char: 'f' },
  nextControl: { keyCode: 'Tab' }, prevControl: { keyCode: 'Tab', modifiers: ['shift'] }
};

// Play / pause: the Space bar every player uses. A button left focused on the
// player (full screen, skip, a menu) would take the Space press itself, so focus
// is taken off it first; if the video still hasn't changed, it is told directly.
const VIDEO_STATE = `(() => {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (a && a !== document.body && !a.matches('input, textarea, select, [contenteditable=""], [contenteditable=true]')) a.blur();
  const vids = []; const walk = r => { for (const el of r.querySelectorAll('*')) { if (el.tagName === 'VIDEO') vids.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  const area = v => { const r = v.getBoundingClientRect(); return r.width * r.height; };
  const v = vids.filter(v => v.readyState >= 1).sort((x, y) => area(y) - area(x))[0];
  window.__bvVideo = v || null;
  return v ? (v.paused ? 'paused' : 'playing') : null;
})()`;
const VIDEO_NOW = `(() => { const v = window.__bvVideo; return v && v.isConnected ? (v.paused ? 'paused' : 'playing') : null; })()`;
const VIDEO_TOGGLE = `(() => { const v = window.__bvVideo; if (!v || !v.isConnected) return false; document.documentElement.dataset.bvPress = String(Date.now()); // a press, for the YouTube watchdog
  if (v.paused) v.play().catch(() => {}); else v.pause(); return true; })()`;
async function playPause(wc) {
  if (wc.isDestroyed()) return null;
  const before = await wc.executeJavaScript(VIDEO_STATE, true).catch(() => null);
  if (wc.isDestroyed()) return null;
  pressKey(wc, KEYS.playPause);
  if (!before) return null;
  await new Promise(r => setTimeout(r, 450));
  if (wc.isDestroyed()) return before;
  if (await wc.executeJavaScript(VIDEO_NOW, true).catch(() => null) === before) await wc.executeJavaScript(VIDEO_TOGGLE, true).catch(() => {});
  return before;
}
// Play while an ad cover is up (a paused player shows one): the video starts
// first, then the cover goes, so as little of the ad shows as possible.
function playPauseUnderCover(wc) {
  playPause(wc).then(() => setTimeout(() => ads.dismiss(), 150));
}

// Keys Belvedere sends itself come back through before-input-event: they are let through untouched.
let ownKeysUntil = 0;
function pressKey(wc, { keyCode, char, modifiers = [] }) {
  ownKeysUntil = Date.now() + 150;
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
  const isService = wc => Boolean(serviceIdOf(wc)) || Boolean(extraFor(wc));
  // Controller buttons set to the quick actions (keymap entries such as "Pad6").
  const padQuick = () => {
    const map = store.get('remote').keymap || {};
    const out = {};
    for (const action of ['blackout', 'mute']) for (const k of map[action] || []) { const m = /^Pad(\d+)$/.exec(k); if (m) out[m[1]] = action; }
    return out;
  };
  ipcMain.handle('pad:config', event => ({ enabled: isService(event.sender) && padEnabled(), quick: padQuick() }));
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
    if (action === 'playPause' && ads.covering() && !quick.isBlackout()) return playPauseUnderCover(wc);
    if (action !== 'blackout' && action !== 'mute' && ads.dismiss()) return;
    if (action === 'blackout' && !quick.isBlackout()) ads.noteManual();
    const quickAction = action === 'blackout' || action === 'mute' ? action : quick.isBlackout() ? 'lift' : null;
    if (quickAction && quick.handle(quickAction, BrowserWindow.fromWebContents(wc))) return;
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
    if (action === 'playPause') return playPause(wc);
    if (KEYS[action]) pressKey(wc, KEYS[action]);
  });
}

// Writes a service's login to disk now: cookies, and the site storage Netflix and
// others use to recognise this PC (without it they ask for a sign-in code again).
// Chromium otherwise writes these lazily, so stopping Belvedere abruptly (closing
// the PowerShell window, Ctrl+C, a crash) can lose them.
function flush(id) {
  const ses = sessionFor(id);
  try { ses.flushStorageData(); } catch { /* older Electron */ }
  return ses.cookies.flushStore().catch(() => {});
}

// Which service a page belongs to (by its session; remembered per page, as the
// controller asks many times a second), and the open service window.
const pageService = new WeakMap();
function serviceIdOf(wc) {
  if (pageService.has(wc)) return pageService.get(wc);
  const s = SERVICES.find(x => wc.session === session.fromPartition(`persist:svc-${x.id}`));
  pageService.set(wc, s ? s.id : null);
  return s ? s.id : null;
}
const playbackWindow = () => (playback && !playback.isDestroyed() ? playback : null);
function initAds() { ads.init({ isServiceWc: wc => Boolean(serviceIdOf(wc)), serviceIdOf, playbackWindow }); }

// Called on quit.
function flushAll() {
  return Promise.all([...prepared].map(flush));
}

module.exports = {
  flushAll, serviceIdOf, initAds, goBack, SERVICES, list, configure, setAdReduction, signIn, signOut, markSignedIn, launch, registerPadBridge, addPadTarget,
  PRELOAD, pressKey, setKeyHandler: fn => { keyHandler = fn; }, keyAction: input => (keyHandler ? keyHandler(input) : null)
};

'use strict';
const path = require('path');
const fs = require('fs/promises');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, powerSaveBlocker, components, session } = require('electron');
const log = require('./logger');
const perf = require('./perf');
const { performance } = require('perf_hooks');
const store = require('./store');
const services = require('./services');
const library = require('./library');
const catalog = require('./catalog');
const updater = require('./updater');
const parental = require('./parental');
const tunnel = require('./tunnel');
const reviews = require('./reviews');
const quick = require('./quick');
const history = require('./history');
const physical = require('./physical');

const isDev = process.argv.includes('--dev');
let win = null;
let awakeId = null;
let widevine = 'unknown'; // ready | unavailable | missing (not the castlabs build)

// Windows reports a window covered by another (the black screen) as hidden, and
// Chromium then stops drawing it and pauses its controller polling, so the
// controller could not lift the black screen. Keep covered windows running.
{
  const off = app.commandLine.getSwitchValue('disable-features');
  app.commandLine.appendSwitch('disable-features', [off, 'CalculateNativeWinOcclusion'].filter(Boolean).join(','));
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  // Video is drawn through Chromium's own compositor, not handed to a Windows
  // hardware overlay: an overlay can blank (a black blink) or stop updating when
  // Windows changes how the screen is put together, as when a window appears on
  // another screen.
  app.commandLine.appendSwitch('disable-direct-composition-video-overlays');
}

// One Belvedere at a time: a second launch (e.g. a desktop shortcut pressed twice) focuses the first.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  else if (app.isReady()) createWindow(); // started again while it was closing
});

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: false } }
]);

// Bluetooth remotes arrive as keyboard (HID) input; reuse the user's key map in
// service windows and for the quick buttons (black screen, mute).
function remoteAction(input) {
  const map = store.get('remote').keymap || store.DEFAULTS.remote.keymap;
  for (const action of ['blackout', 'mute', 'back', 'home']) {
    const keys = map[action] || [];
    if (keys.includes(input.key) || keys.includes(input.code)) return action;
  }
  return null;
}

function openExternal(url) {
  if (/^https:\/\//i.test(url)) shell.openExternal(url);
}

function publicProfile(p) {
  const { pinHash, ...rest } = p;
  return { ...rest, hasPin: Boolean(pinHash), isMain: isMainProfile(p) };
}

// The Main profile: the one Belvedere creates first (or, if it was removed, the
// first adult profile).
function isMainProfile(p) {
  const all = store.get('profiles');
  return all.some(x => x.id === 'p-main') ? p.id === 'p-main' : p.id === (all.find(x => x.kind === 'adult') || all[0] || {}).id;
}

function activeProfile() {
  return store.get('profiles').find(p => p.id === store.get('activeProfileId')) || null;
}

let adminUnlockedUntil = 0;
function requireAdmin() {
  const { adminPinHash } = store.get('parental');
  if (adminPinHash && Date.now() > adminUnlockedUntil) throw new Error('ADMIN_LOCKED');
}

function createWindow() {
  const { startFullscreen } = store.get('display');
  // On the screen chosen in Settings → Display (the main screen if none is, or it isn't connected).
  const displays = require('./displays');
  const screenFor = displays.target();
  win = new BrowserWindow({
    ...displays.boundsOn(screenFor), minWidth: 1100, minHeight: 680,
    backgroundColor: '#0B0F15', autoHideMenuBar: true, show: false,
    title: 'Belvedere',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.once('ready-to-show', () => {
    // Placed again before showing: the first placement can be scaled for the wrong screen.
    displays.moveTo(win, screenFor, startFullscreen && !isDev).then(() => { win.show(); perf.mark('window shown'); });
  });
  displays.watch(() => win);
  // Its helper windows (the notice) would otherwise keep Belvedere running once it is closed.
  // Belvedere's window closed: Belvedere quits. (Its hidden windows, such as the
  // screen covers and the ad cover, would otherwise keep it running unseen, and
  // the next start would find it still there.)
  win.on('closed', () => { win = null; require('./notice').destroy(); require('./gamemenu').destroy(); app.quit(); });
  // The interface never navigates away or opens windows itself; links go to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => { log.error(`Renderer gone: ${d.reason}`); if (d.reason !== 'clean-exit') win.reload(); });
  // Graphics and video crashes are written to the log (a frozen or black video).
  if (!app.__belvedereCrashLog) {
    app.__belvedereCrashLog = true;
    // The graphics card and how video is decoded, for the log. ('basic': the
    // complete report starts a separate process to collect it.)
    // Read once the graphics process is up (10 s), and again whenever it changes.
    let lastGraphics = '';
    const graphics = why => app.getGPUInfo('basic').then(g => {
      const dev = (g.gpuDevice || []).find(d => d.active) || (g.gpuDevice || [])[0] || {};
      const st = app.getGPUFeatureStatus();
      const line = `${dev.deviceString || `${(dev.vendorId || 0).toString(16)}:${(dev.deviceId || 0).toString(16)}`} driver ${dev.driverVersion || '?'}; video decode ${st.video_decode}, compositing ${st.gpu_compositing}`;
      if (line !== lastGraphics) { lastGraphics = line; log.info(`Graphics${why}: ${line}`); }
    }).catch(e => log.warn(`Graphics: not read (${e.message})`));
    setTimeout(() => graphics(''), 10000);
    app.on('gpu-info-update', () => { if (process.uptime() > 15) graphics(' changed'); });
    app.on('child-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') log.error(`${d.type} process gone: ${d.reason}${d.exitCode != null ? ` (${d.exitCode})` : ''}${d.name ? ` ${d.name}` : ''}`); });
    app.on('render-process-gone', (_e, wc, d) => { if (wc !== win.webContents && d.reason !== 'clean-exit') { log.error(`Service page gone: ${d.reason} (${(() => { try { return new URL(wc.getURL()).hostname; } catch { return '?'; } })()})`); if (!wc.isDestroyed()) wc.reload(); } });
  }
  reviews.init(win, payload => win && !win.isDestroyed() && win.webContents.send('reviews:event', payload));
  quick.init(payload => win && !win.isDestroyed() && win.webContents.send('quick:state', payload));
  // Quick buttons work on every screen; while the screen is black, any key brings it back.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || quick.isLearning()) return;
    const action = remoteAction(input);
    const quickAction = action === 'blackout' || action === 'mute' ? action : quick.isBlackout() ? 'lift' : null;
    if (quickAction && quick.handle(quickAction, win)) event.preventDefault();
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    const t0 = performance.now();
    try { return { ok: true, data: await fn(...args) }; }
    catch (err) {
      const code = String(err.code || err.message);
      if (!['ADMIN_LOCKED', 'BAD_PIN', 'PIN_COOLDOWN', 'TMDB_KEY_MISSING', 'NOT_WIREGUARD'].includes(code) && !code.startsWith('REGION_')) log.warn(`${channel}: ${err.message}`);
      return { ok: false, error: err.code || err.message };
    }
    finally { if (!WAITS_ON_PERSON.test(channel)) perf.call(channel, performance.now() - t0); }
  });
}
// Calls that wait on a person (a dialog, a game, a sign-in) or a download are not timed.
const WAITS_ON_PERSON = /choose|pick|launch|open|login|signIn|backup|restore|import|export|update|install|download|test|where|tunnel/i;

function registerIpc() {
  ipcMain.on('perf:screen', (_e, report) => perf.fromScreen(report));
  // Profiles & parental controls
  handle('profiles:list', () => store.get('profiles').map(publicProfile));
  handle('profiles:active', () => { const p = activeProfile(); return p ? publicProfile(p) : null; });
  handle('profiles:select', (id, pin) => {
    const p = store.get('profiles').find(x => x.id === id);
    if (!p) throw new Error('NOT_FOUND');
    if (p.pinHash && !parental.verifyPin(pin || '', p.pinHash)) throw new Error('BAD_PIN');
    parental.clearGrants(); // a new viewer starts without mature-title permissions
    store.set('activeProfileId', id);
    return publicProfile(p);
  });
  handle('profiles:save', profile => {
    requireAdmin();
    store.update('profiles', list => {
      const existing = list.find(p => p.id === profile.id);
      const { pin, hasPin, ...data } = profile;
      const next = { ...(existing || { id: `p-${Date.now().toString(36)}`, pinHash: null, blockedServices: [] }), ...data };
      if (pin && !/^\d{6}$/.test(pin)) throw new Error('Profile PINs must be 6 digits.');
      if (pin === '') next.pinHash = null; else if (pin) next.pinHash = parental.hashPin(pin);
      return existing ? list.map(p => p.id === next.id ? next : p) : [...list, next];
    });
    return store.get('profiles').map(publicProfile);
  });
  handle('profiles:remove', id => {
    requireAdmin();
    store.update('profiles', list => list.length > 1 ? list.filter(p => p.id !== id) : list);
    if (store.get('activeProfileId') === id) store.set('activeProfileId', null);
    store.update('watchlist', w => { const { [id]: _gone, ...rest } = w; return rest; });
    return store.get('profiles').map(publicProfile);
  });
  handle('parental:get', () => { const { adminPinHash, ...rest } = store.get('parental'); return { ...rest, hasAdminPin: Boolean(adminPinHash), unlocked: !adminPinHash || Date.now() < adminUnlockedUntil, ratings: { movie: parental.MOVIE_RATINGS, tv: parental.TV_RATINGS } }; });
  // Five wrong admin PINs in a row pause further attempts for a minute.
  let pinFailures = 0, pinBlockedUntil = 0;
  const checkAdminPin = pin => {
    if (Date.now() < pinBlockedUntil) throw new Error('PIN_COOLDOWN');
    if (!parental.verifyPin(pin, store.get('parental').adminPinHash)) {
      if (++pinFailures >= 5) { pinFailures = 0; pinBlockedUntil = Date.now() + 60 * 1000; log.warn('Admin PIN: too many attempts'); }
      throw new Error('BAD_PIN');
    }
    pinFailures = 0;
  };
  handle('parental:unlock', pin => {
    checkAdminPin(pin);
    adminUnlockedUntil = Date.now() + 10 * 60 * 1000;
    return true;
  });
  // Allows one title without unlocking settings.
  handle('parental:verify', pin => { checkAdminPin(pin); return true; });
  // Allows mature titles (local item ids or catalog keys) for a few hours.
  handle('parental:allowMature', (pin, keys) => {
    checkAdminPin(pin);
    if (!Array.isArray(keys) || keys.length > 2000) throw new Error('BAD_KEYS');
    parental.grant(keys);
    return true;
  });
  handle('parental:lock', () => { adminUnlockedUntil = 0; parental.clearGrants(); return true; });
  handle('parental:save', patch => {
    requireAdmin();
    const { adminPin, ...rest } = patch;
    store.update('parental', p => {
      const next = { ...p, ...rest };
      if (adminPin === '') next.adminPinHash = null; else if (adminPin) next.adminPinHash = parental.hashPin(adminPin);
      return next;
    });
    return true;
  });

  // Streaming services
  handle('quick:press', action => (['blackout', 'mute', 'lift'].includes(action) ? (quick.handle(action, win), quick.state()) : quick.state()));
  handle('quick:state', () => quick.state());
  handle('quick:learning', on => { quick.setLearning(on); return true; });
  // Watch history: recorded on every profile; only the Main profile may read or edit it.
  const requireMain = () => { const p = activeProfile(); if (!p || !isMainProfile(p)) throw new Error('MAIN_ONLY'); };
  handle('history:add', entry => history.add({ ...(entry || {}), source: 'local' }, activeProfile()));
  handle('history:list', () => { requireMain(); return history.list(); });
  handle('history:remove', ids => { requireMain(); requireAdmin(); return history.remove(ids); });
  // The active profile's own recent titles, for the home page's "Recently watched".
  handle('history:mine', () => { const p = activeProfile(); return p ? history.list().filter(e => e.profileId === p.id).slice(0, 200) : []; });
  handle('history:clear', profileId => { requireMain(); requireAdmin(); return history.clear(typeof profileId === 'string' ? profileId : null); });
  handle('services:list', () => services.list());
  handle('services:configure', (id, patch) => { requireAdmin(); return services.configure(id, patch); });
  handle('services:signIn', (id, o) => services.signIn(id, win, { skipRegionCheck: Boolean(o && o.skipRegionCheck) }));
  handle('services:signOut', id => services.signOut(id));
  handle('services:markSignedIn', id => services.markSignedIn(id));
  handle('services:launch', (id, opts) => {
    const p = activeProfile();
    if (p && p.blockedServices.includes(id)) throw new Error('BLOCKED_BY_PROFILE');
    const o = opts || {};
    const it = o.item && typeof o.item === 'object' ? o.item : null;
    const item = it && typeof it.title === 'string' ? { title: it.title.slice(0, 200), year: Number(it.year) || null, type: it.type === 'tv' ? 'tv' : 'movie' } : null;
    if (item) history.add({ ...item, source: 'stream', service: id, tmdbId: it.tmdbId, poster: it.poster }, p);
    return services.launch(id, { query: typeof o.query === 'string' ? o.query : undefined, url: typeof o.url === 'string' && /^https:\/\//.test(o.url) ? o.url : undefined, item, skipRegionCheck: Boolean(o.skipRegionCheck) }, win);
  });
  handle('ads:get', () => {
    const s = store.get('streaming') || {};
    return { enabled: require('./ads').enabled(), notes: require('fs').existsSync(require('./ads').notesFile()), music: s.adMusic !== false, volume: s.adMusicLevel ?? 1, autoPlay: s.autoPlayMovies !== false, ytQuality: s.ytQuality || 'auto' };
  });
  handle('streaming:setYtQuality', q => { requireAdmin(); const v = ['auto', 'hd1440', 'hd1080'].includes(q) ? q : 'auto'; store.update('streaming', s => ({ ...s, ytQuality: v })); return v; });
  handle('streaming:setAutoPlay', on => { requireAdmin(); store.update('streaming', s => ({ ...s, autoPlayMovies: Boolean(on) })); return Boolean(on); });
  handle('ads:setMusic', ({ music, volume } = {}) => {
    requireAdmin();
    store.update('streaming', s => ({ ...s,
      ...(music === undefined ? {} : { adMusic: Boolean(music) }),
      ...(volume === undefined ? {} : { adMusicLevel: Math.min(1, Math.max(0.05, Number(volume) || 1)) }) }));
    const s = store.get('streaming');
    return { music: s.adMusic !== false, volume: s.adMusicLevel ?? 1 };
  });
  handle('music:openFolder', () => require('./music').openFolder());
  handle('ads:set', on => { requireAdmin(); store.update('streaming', s => ({ ...s, adCover: Boolean(on) })); if (!on) require('./ads').finish(); return { enabled: Boolean(on) }; });
  handle('ads:openNotes', () => require('./ads').openNotes());
  handle('services:setAdReduction', (id, on) => { requireAdmin(); return services.setAdReduction(id, on); });

  // Region connection (WireGuard config routed per service)
  handle('tunnel:status', () => tunnel.status());
  handle('tunnel:import', async name => {
    requireAdmin();
    const res = await dialog.showOpenDialog(win, { title: 'Choose a WireGuard configuration', filters: [{ name: 'WireGuard configuration', extensions: ['conf'] }], properties: ['openFile'] });
    if (res.canceled) return null;
    return tunnel.importConfig(res.filePaths[0], name);
  });
  handle('tunnel:remove', () => { requireAdmin(); return tunnel.removeConfig(); });
  handle('tunnel:setMode', mode => { requireAdmin(); return tunnel.setMode(mode); });
  handle('tunnel:setCountry', code => { requireAdmin(); return tunnel.setCountry(code); });
  // The country Belvedere's own connection currently leaves from (e.g. through the Surfshark app).
  handle('tunnel:where', () => tunnel.where(session.defaultSession));
  handle('tunnel:setName', name => { requireAdmin(); return tunnel.setName(name); });
  handle('tunnel:setServices', ids => {
    requireAdmin();
    if (!Array.isArray(ids) || ids.some(id => !services.SERVICES.some(s => s.id === id))) throw new Error('UNKNOWN_SERVICE');
    return tunnel.setServices(ids);
  });
  // Reports the country the tunnel exits in, using Cloudflare's public trace page.
  handle('tunnel:test', async () => {
    const port = await tunnel.ensure();
    const ses = session.fromPartition('belvedere-tunnel-test');
    await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${port}` });
    await ses.closeAllConnections();
    return tunnel.where(ses, 10000);
  });

  // Content reviews (embedded page inside the main window)
  handle('reviews:lookup', (source, item) => reviews.lookup(source, item));
  handle('reviews:show', (url, bounds) => reviews.show(url, bounds));
  handle('reviews:bounds', bounds => reviews.setBounds(bounds));
  handle('reviews:focus', () => reviews.focusPage());
  handle('reviews:hide', () => reviews.hide());
  handle('reviews:external', () => reviews.openExternal());

  // Catalog
  handle('catalog:discover', f => catalog.discover(catalog.forProfile(activeProfile(), f)));
  handle('catalog:trending', t => catalog.trending(t));
  handle('catalog:search', q => catalog.search(q, { kidsOnly: catalog.kidsOnly(activeProfile()) }));
  handle('catalog:details', (type, id) => catalog.details(type, id));
  handle('catalog:genres', t => catalog.genres(t));
  handle('catalog:ratings', items => catalog.ratings(items));
  handle('catalog:providers', items => catalog.providers(items));
  handle('catalog:test', () => catalog.test());
  handle('catalog:config', () => { const c = store.get('catalog'); return { ...c, tmdbApiKey: c.tmdbApiKey ? '••••' + c.tmdbApiKey.slice(-4) : '', hasKey: Boolean(c.tmdbApiKey) }; });
  handle('catalog:setConfig', patch => { requireAdmin(); store.update('catalog', c => ({ ...c, ...patch })); physical.run(); return true; });

  // Local library
  handle('library:get', () => store.get('library'));
  handle('library:scan', () => library.scan({ onProgress: (done, total) => win && win.webContents.send('library:progress', { done, total }) }));
  handle('library:addFolder', async () => {
    requireAdmin();
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return res.canceled ? store.get('library') : library.addFolder(res.filePaths[0]);
  });
  handle('library:removeFolder', f => { requireAdmin(); return library.removeFolder(f); });
  handle('library:setMeta', (id, patch) => { requireAdmin(); return library.setItemMeta(id, patch); });
  handle('library:setMatching', on => { requireAdmin(); store.update('library', l => ({ ...l, matchMetadata: Boolean(on) })); return true; });
  handle('library:rematch', async () => { requireAdmin(); store.update('library', l => ({ ...l, items: l.items.map(i => (i.meta && i.meta.user ? i : { ...i, meta: null })) })); return library.scan(); });
  // Change source title: the right film or show for a title Belvedere matched wrongly.
  //   local:    the library files (all episodes of a show) take the chosen title's details
  //   physical: the discs on the shelf are matched to it
  //   catalog:  this title's page opens the chosen title instead, from now on
  handle('titles:fix', async (target, pick) => {
    requireAdmin();
    const type = pick && pick.type === 'tv' ? 'tv' : 'movie', tmdbId = Number(pick && pick.tmdbId);
    if (!tmdbId) throw new Error('No title chosen.');
    if (target.source === 'local') {
      const d = await catalog.details(type, tmdbId);
      const meta = { tmdbId, poster: d.poster, backdrop: d.backdrop, overview: d.overview, genres: d.genres || [], score: d.score, rating: d.rating, year: d.year, runtime: d.runtime || null, title: d.title, user: true };
      const ids = new Set(target.ids || []);
      store.update('library', l => ({ ...l, items: l.items.map(i => (ids.has(i.id) ? { ...i, meta, ...(d.rating && i.ratingSource !== 'user' ? { rating: d.rating, ratingSource: 'tmdb' } : {}) } : i)) }));
      return { source: 'local' };
    }
    if (target.source === 'physical') {
      for (const id of target.ids || []) await physical.setMatch(String(id), { type, tmdbId });
      return { source: 'physical', type, tmdbId };
    }
    // Kept for the service whose card it was (a movie can be matched wrongly on
    // one service and rightly everywhere else); choosing the original undoes it.
    const origType = target.type === 'tv' ? 'tv' : 'movie', origId = Number(target.tmdbId);
    const svc = typeof target.service === 'string' && /^[a-z0-9-]+$/.test(target.service) ? target.service : '';
    const key = `${svc ? `${svc}|` : ''}${origType}:${origId}`;
    const undo = type === origType && tmdbId === origId;
    store.update('titleFixes', f => {
      const next = { ...(f || {}) };
      // Undoing also clears an older match for every service, and one saved
      // under the wrong type by an earlier version.
      if (undo) { delete next[key]; delete next[`${origType}:${origId}`]; }
      else next[key] = { type, tmdbId };
      return next;
    });
    return { source: 'catalog', type, tmdbId, undone: undo };
  });
  handle('titles:fixes', () => store.get('titleFixes') || {});
  // Matches an earlier version saved under the wrong type when one was undone
  // ("tv:671" sending to movie 671, the same number): removed.
  {
    const f = store.get('titleFixes') || {};
    const bad = Object.keys(f).filter(k => { const m = /(movie|tv):(\d+)$/.exec(k); return m && f[k] && Number(m[2]) === f[k].tmdbId && m[1] !== f[k].type; });
    if (bad.length) { const next = { ...f }; for (const k of bad) delete next[k]; store.set('titleFixes', next); log.info(`titles: ${bad.length} broken match(es) removed`); }
  }

  // Physical media: shared by every profile; changes need the settings PIN.
  handle('physical:list', () => { physical.run(); return { items: physical.list(), ...physical.status(), formats: physical.FORMATS }; });
  handle('physical:add', entry => { requireAdmin(); return physical.add(entry || {}); });
  handle('physical:update', (id, entry) => { requireAdmin(); return physical.update(String(id), entry || {}); });
  handle('physical:remove', id => { requireAdmin(); return physical.remove(String(id)); });
  handle('physical:setMatch', (id, m) => { requireAdmin(); return physical.setMatch(String(id), m || {}); });
  handle('physical:rematch', id => { requireAdmin(); return physical.rematch(String(id)); });

  // Titles hidden from the home page, per profile. Restored from Settings.
  const HIDE_KEYS = ['id', 'source', 'type', 'tmdbId', 'title', 'year', 'poster', 'posterId', 'service', 'videoId', 'thumb', 'channelName'];
  handle('feed:hidden', () => store.get('hidden')[store.get('activeProfileId')] || []);
  handle('feed:hide', item => {
    const pid = store.get('activeProfileId');
    if (!pid) throw new Error('NO_PROFILE');
    if (!item || typeof item.id !== 'string') throw new Error('BAD_ITEM');
    const keep = Object.fromEntries(HIDE_KEYS.map(k => [k, item[k] ?? null]));
    store.update('hidden', all => {
      const list = (all || {})[pid] || [];
      return { ...all, [pid]: [{ ...keep, hiddenAt: Date.now() }, ...list.filter(i => i.id !== item.id)] };
    });
    return store.get('hidden')[pid];
  });
  handle('feed:unhide', ids => {
    const pid = store.get('activeProfileId');
    const drop = new Set([].concat(ids || []));
    store.update('hidden', all => ({ ...all, [pid]: ((all || {})[pid] || []).filter(i => !drop.has(i.id)) }));
    return store.get('hidden')[pid] || [];
  });
  handle('home:boot', () => store.get('homeBoot') || 0);

  // Trusted YouTube channels (shared; changed in Settings) and each profile's Watch later.
  const youtube = require('./youtube');
  handle('yt:channels', () => youtube.list());
  // Games: emulators and their games (games.js).
  const games = require('./games');
  games.init(() => win, (payload, channel = 'games:state') => win && !win.isDestroyed() && win.webContents.send(channel, payload));
  // The other screens go black while Belvedere is up (Settings → Display).
  require('./screencover').init(() => win, () => Boolean(games.status().running));
  handle('games:list', opts => games.list(opts));
  handle('games:status', () => games.status());
  handle('games:launch', (system, game) => games.launch(system, game));
  handle('games:quit', () => games.quit());
  handle('games:stopAll', () => games.stopAll());
  handle('games:launchSteam', () => games.launchSteam());
  // Player 1 to 4 slots in use, while the Games tab is open.
  const pads = require('./pads');
  require('./notice').init(() => win);
  require('./gamemenu').init(() => win);
  pads.init(payload => win && !win.isDestroyed() && win.webContents.send('games:pads', payload));
  handle('games:pads', on => pads.watch(Boolean(on)));
  handle('games:details', id => games.details(id));
  // Locking a game, and starting a locked one, take the settings PIN on any profile.
  const gamePin = pin => { if (!store.get('parental').adminPinHash) throw Object.assign(new Error('Set a settings PIN first (Settings → Profiles).'), { code: 'NO_PIN' }); checkAdminPin(String(pin || '')); };
  handle('games:setLock', (id, on, pin) => { gamePin(pin); return games.setLock(id, Boolean(on)); });
  handle('games:unlockPlay', (id, pin) => { gamePin(pin); games.allowOnce(id); return true; });
  handle('games:media', id => games.media(id));
  handle('games:search', (id, text) => games.searchFor(id, text));
  handle('games:setMatch', (id, igdbId) => { requireAdmin(); return games.setMatch(id, igdbId); });
  handle('games:igdb', () => { const k = (store.get('games') || {}).igdb || {}; return { clientId: k.clientId || '', hasSecret: Boolean(k.clientSecret) }; });
  handle('games:setIgdb', async (clientId, clientSecret) => {
    requireAdmin();
    const prev = (store.get('games') || {}).igdb || {};
    store.update('games', g => ({ ...(g || {}), igdb: { clientId: String(clientId || '').trim(), clientSecret: clientSecret ? String(clientSecret).trim() : prev.clientSecret || '' } }));
    await require('./igdb').test();
    games.rematch();
    return true;
  });
  handle('games:setMode', (system, mode) => { requireAdmin(); return games.setMode(system, mode); });
  handle('games:chooseRoot', async () => {
    requireAdmin();
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: games.status().root });
    return res.canceled ? games.list() : games.setRoot(res.filePaths[0]);
  });
  handle('games:openFolder', () => { const r = games.status().root; return require('fs').existsSync(r) ? shell.openPath(r).then(() => true) : false; });
  handle('yt:add', link => { requireAdmin(); return youtube.add(link); });
  handle('yt:remove', id => { requireAdmin(); return youtube.remove(id); });
  handle('yt:setKids', (id, on) => { requireAdmin(); return youtube.setKids(id, on); });
  handle('yt:move', (id, by) => { requireAdmin(); return youtube.move(id, by === -1 ? -1 : 1); });
  handle('yt:feeds', opts => youtube.feeds(activeProfile(), opts || {}));
  handle('yt:setTags', (id, tags) => { requireAdmin(); return youtube.setTags(String(id), tags); });
  handle('yt:watched', channelId => youtube.watched(store.get('activeProfileId'), channelId));
  handle('yt:watchCounts', () => youtube.watchCounts(store.get('activeProfileId')));
  handle('yt:later', () => youtube.later(store.get('activeProfileId')));
  handle('yt:toggleLater', item => youtube.toggleLater(store.get('activeProfileId'), item));

  // Watchlist, per profile
  handle('watchlist:get', () => store.get('watchlist')[store.get('activeProfileId')] || []);
  handle('watchlist:toggle', item => {
    const pid = store.get('activeProfileId');
    if (!pid) throw new Error('NO_PROFILE');
    const keep = ({ id, source, type, tmdbId, title, year, poster, posterId, backdrop, service, rating, overview }) => ({ id, source, type, tmdbId, title, year, poster, posterId, backdrop, service, rating, overview, addedAt: Date.now() });
    store.update('watchlist', all => {
      const list = all[pid] || [];
      const has = list.some(i => i.id === item.id);
      return { ...all, [pid]: has ? list.filter(i => i.id !== item.id) : [keep(item), ...list] };
    });
    return store.get('watchlist')[pid];
  });

  // First-run setup
  handle('setup:status', () => ({ complete: store.get('setupComplete') }));
  handle('setup:complete', () => { store.set('setupComplete', true); return true; });

  // Playback progress
  handle('progress:get', () => store.get('progress'));
  handle('progress:set', (key, value) => { store.update('progress', p => ({ ...p, [key]: { ...value, updatedAt: Date.now() } })); return true; });

  // Settings
  handle('settings:get', () => ({ remote: store.get('remote'), display: store.get('display'), updates: store.get('updates') }));
  // Choosing the controller is not a protected setting (it changes guidance and controller support only).
  handle('settings:setDevice', device => {
    if (!['remote', 'xbox'].includes(device)) throw new Error('BAD_DEVICE');
    store.update('remote', r => ({ ...r, device }));
    return device;
  });
  handle('display:list', () => require('./displays').list(win));
  handle('display:size', () => require('./displays').sizeInfo(win));
  handle('display:setSize', v => { requireAdmin(); return require('./displays').setSize(v, win); });
  handle('display:choose', id => { requireAdmin(); return require('./displays').choose(id, win); });
  handle('settings:set', (key, value) => { requireAdmin(); if (!['remote', 'display', 'updates'].includes(key)) throw new Error('BAD_KEY'); const out = store.set(key, value); if (key === 'display') require('./screencover').refresh(); return out; });

  // Updates
  handle('updates:status', () => updater.getStatus());
  handle('updates:check', () => updater.check());
  handle('updates:download', () => updater.download());
  handle('updates:install', () => updater.install());
  handle('updates:updateNow', () => updater.updateNow());
  handle('updates:installFromFile', async () => {
    const res = await dialog.showOpenDialog(win, { filters: [{ name: 'Installer', extensions: ['exe'] }], properties: ['openFile'] });
    if (!res.canceled) await updater.installFromFile(res.filePaths[0]);
    return !res.canceled;
  });

  // Window
  handle('app:toggleFullscreen', () => { win.setFullScreen(!win.isFullScreen()); return win.isFullScreen(); });
  handle('app:quit', () => app.quit());
  handle('app:minimize', () => { win.setFullScreen(false); win.minimize(); return true; });
  handle('app:openExternal', url => { openExternal(url); return true; });
  handle('app:sleepPc', () => {
    if (process.platform !== 'win32') throw new Error('UNSUPPORTED');
    // Sleeps the PC (hibernates instead if Windows hibernation is turned on).
    execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']);
    return true;
  });
  handle('app:getStartup', () => app.getLoginItemSettings().openAtLogin);
  handle('app:setStartup', on => { requireAdmin(); app.setLoginItemSettings({ openAtLogin: Boolean(on) }); return app.getLoginItemSettings().openAtLogin; });
  handle('app:openLogs', () => shell.openPath(log.dir()));
  handle('app:report', (kind, text, where) => log.report(kind, text, where));
  handle('app:reports', () => log.reports(10));

  // Keep the display awake while a local video plays (streaming sites do this themselves).
  handle('power:keepAwake', on => {
    if (on && awakeId === null) awakeId = powerSaveBlocker.start('prevent-display-sleep');
    if (!on && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
    return true;
  });

  // Backup and restore (PIN hashes included, so PINs keep working after a reinstall).
  handle('backup:export', async () => {
    requireAdmin();
    const res = await dialog.showSaveDialog(win, { defaultPath: `belvedere-backup-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'Belvedere backup', extensions: ['json'] }] });
    if (res.canceled) return false;
    await fs.writeFile(res.filePath, store.exportData());
    return res.filePath;
  });
  handle('backup:import', async () => {
    requireAdmin();
    const res = await dialog.showOpenDialog(win, { filters: [{ name: 'Belvedere backup', extensions: ['json'] }], properties: ['openFile'] });
    if (res.canceled) return false;
    store.importData(await fs.readFile(res.filePaths[0], 'utf8'));
    win.reload();
    return true;
  });
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, electron: process.versions.electron, widevine, packaged: app.isPackaged, dataDir: app.getPath('userData') }));
}

app.whenReady().then(async () => {
  log.init();
  // castlabs Electron ships the Widevine CDM that Netflix, Disney+, HBO Max etc. require.
  if (components && components.whenReady) {
    await components.whenReady()
      .then(() => { widevine = 'ready'; log.info('Widevine ready'); })
      .catch(err => { widevine = 'unavailable'; log.warn(`Widevine unavailable: ${err.message}`); });
  } else widevine = 'missing';
  store.load();
  perf.start();
  store.update('homeBoot', n => (Number(n) || 0) + 1); // rotates the home page's genres
  // With several profiles, every start begins at "Who's watching?" with no one
  // signed in, so a profile's PIN can't be skipped by backing out of the picker.
  if (store.get('profiles').length > 1) store.set('activeProfileId', null);
  library.registerProtocol();
  library.useCatalog(catalog);
  services.setKeyHandler(remoteAction);
  services.registerPadBridge();
  services.initAds();
  physical.init(catalog, () => win && !win.isDestroyed() && win.webContents.send('physical:changed', physical.status()));
  registerIpc();
  updater.init((ch, payload) => win && win.webContents.send(ch, payload));
  createWindow();
  updater.watch();
});

// Media keys reach the focused window as ordinary key events, so no system-wide capture is needed
// (a global shortcut would steal Play/Pause from other apps such as Spotify).
app.on('before-quit', () => { store.flush(); services.flushAll(); tunnel.stop(); if (awakeId !== null) powerSaveBlocker.stop(awakeId); if (watchAwakeId !== null) powerSaveBlocker.stop(watchAwakeId); });
app.on('will-quit', () => store.flush()); // what the other quit handlers changed
// Quitting never hangs: if something holds it up (a window that won't close, a
// page that doesn't answer), Belvedere ends anyway after a few seconds.
let quitTimer = null;
app.on('before-quit', () => {
  if (quitTimer) return;
  quitTimer = setTimeout(() => { log.warn('quit: still running after 5 s, ending'); try { store.flush(); } catch { /* ending anyway */ } app.exit(0); }, 5000);
});
app.on('quit', () => { setTimeout(() => process.exit(0), 2000).unref(); });

// The display kept awake (no screen saver, no display sleep) while a streaming
// service is open or a game runs. Windows doesn't count the controller, or the
// keys Belvedere presses for it, as use of the PC, and a streaming site's own
// request lapses while its video is muted or covered (the ad cover). After the
// display sleeps, hardware-decoded video can stay black until it is reopened.
let watchAwakeId = null;
setInterval(() => {
  let busy = false;
  try {
    busy = BrowserWindow.getAllWindows().some(w => !w.isDestroyed() && w.isVisible() && services.serviceIdOf(w.webContents))
      || Boolean(require('./games').status().running);
  } catch { /* next time */ }
  if (busy && watchAwakeId === null) watchAwakeId = powerSaveBlocker.start('prevent-display-sleep');
  if (!busy && watchAwakeId !== null) { powerSaveBlocker.stop(watchAwakeId); watchAwakeId = null; }
}, 5000);

// Sleep, waking, locking and screen changes, for the log.
app.whenReady().then(() => {
  const { powerMonitor, screen } = require('electron');
  for (const ev of ['suspend', 'resume', 'lock-screen', 'unlock-screen', 'user-did-become-active', 'user-did-resign-active']) powerMonitor.on(ev, () => log.info(`power: ${ev}`));
  const desc = d => `${d.bounds.width}x${d.bounds.height} at ${d.bounds.x},${d.bounds.y} (${Math.round(d.scaleFactor * 100)}%)`;
  screen.on('display-added', (_e, d) => log.info(`screen added: ${desc(d)}`));
  screen.on('display-removed', (_e, d) => log.info(`screen removed: ${desc(d)}`));
  screen.on('display-metrics-changed', (_e, d, changed) => log.info(`screen changed (${changed.join(', ')}): ${desc(d)}`));
  app.on('gpu-info-update', () => { if (process.uptime() > 30) log.info('graphics: GPU information changed (driver reset or device change)'); });
});
app.on('window-all-closed', () => app.quit());
// Stopping Belvedere from its console (Ctrl+C, or closing the PowerShell window
// that ran npm start) quits normally, so logins are written to disk first.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => app.quit());

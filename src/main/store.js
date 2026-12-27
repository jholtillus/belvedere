'use strict';
// Small JSON-file store kept in the user's AppData folder.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  version: 1,
  setupComplete: false,
  activeProfileId: null,
  profiles: [
    { id: 'p-main', name: 'Main', color: '#D4B07A', kind: 'adult', maxMovieRating: 'NC-17', maxTvRating: 'TV-MA', pinHash: null, blockedServices: [], allowLocalUnrated: true },
    { id: 'p-kids', name: 'Kids', color: '#F2B872', kind: 'kids', familyOnly: true, maxMovieRating: 'PG', maxTvRating: 'TV-Y7', pinHash: null, blockedServices: [], allowLocalUnrated: false }
  ],
  parental: {
    adminPinHash: null,          // required to edit profiles / settings when set
    matureGate: true             // R, NC-17, TV-MA and unrated titles ask for the admin PIN on every profile
  },
  services: {},                  // { [serviceId]: { enabled, signedInOverride } }
  library: { folders: [], items: [], lastScan: null, matchMetadata: true },
  progress: {},                  // { [itemKey]: { position, duration, watched, updatedAt } }
  watchlist: {},                 // { [profileId]: [item, …] }
  history: [],                   // watch history, newest first (see history.js)
  physical: { seeded: false, items: [] }, // DVDs, Blu-rays and 4K discs (see physical.js)
  hidden: {},                    // { [profileId]: [item, …] } titles hidden from the home page
  youtube: { channels: [] },     // trusted YouTube channels (see youtube.js)
  youtubeLater: {},
  youtubeWatch: {},              // { [profileId]: { [channelId]: { n, last } } } videos played from each channel (Favorites order)              // { [profileId]: [video, …] } the YouTube tab's Watch later list
  games: { root: 'C:\\emulation', modes: {}, igdb: { clientId: '', clientSecret: '' } }, // emulators and games (see games.js)
  gameMeta: {},                  // { [game id]: IGDB match } (see games.js)
  titleFixes: {},                // { 'max|movie:123': { type, tmdbId } } a service's card matched by hand to another title
  homeBoot: 0,                   // counts launches; picks which genres the home page shows
  catalog: { tmdbApiKey: '', region: 'US', language: 'en-US' },
  remote: {
    keymap: {
      up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'],
      select: ['Enter', 'NumpadEnter', ' '],
      back: ['Escape', 'Backspace', 'BrowserBack', 'GoBack'],
      home: ['BrowserHome', 'Home'],
      playPause: ['MediaPlayPause', 'k'],
      menu: ['ContextMenu', 'm'],
      // Quick buttons for ads; "PadN" is controller button N (6 = LT, 7 = RT).
      blackout: ['F7', 'Pad6'],
      mute: ['F8', 'Pad7'],
      save: ['F6', 'Pad5'],      // Save to My List (RB on the controller)
      hide: ['F9', 'Pad3']       // Hide title (Y on the controller)
    },
    device: null                 // 'remote' (Bluetooth remote) or 'xbox' (Xbox controller); chosen in setup
  },
  // Per-service ad reduction; on by default for the ad-supported services.
  streaming: { adReduction: { tubi: true, pluto: true }, adCover: true, adMusic: true, adMusicLevel: 1, autoPlayMovies: true },
  // Region connection (WireGuard config, e.g. a Surfshark server) and the services routed through it.
  tunnel: { mode: 'app', country: 'IT', configured: false, name: 'Italy', endpoint: null, services: [] },
  // uiScale: interface size; monitor: the chosen screen (displays.js); cover*: other screens black while Belvedere is up (screencover.js)
  display: { startFullscreen: true, reduceMotion: false, monitor: null, uiScale: 'auto', coverOthers: true, coverAfter: 60, coverDim: false },
  screenBrightness: {},          // monitors' brightness to put back (screencover.js)
  updates: { channel: 'latest', lastChecked: null }
};

let state = null;
let file = null;
let writeTimer = null;

function deepMerge(base, extra) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return extra === undefined ? base : extra;
  const out = { ...base };
  for (const key of Object.keys(extra || {})) out[key] = deepMerge(base[key], extra[key]);
  return out;
}

function load() {
  file = path.join(app.getPath('userData'), 'belvedere-store.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    state = deepMerge(DEFAULTS, raw);
    // Profiles are user-owned; never merge the defaults into a saved list.
    if (Array.isArray(raw.profiles)) state.profiles = raw.profiles;
  } catch {
    state = structuredClone(DEFAULTS);
  }
  return state;
}

function writeNow() {
  clearTimeout(writeTimer);
  writeTimer = null;
  if (!state || !file) return;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

// Written a second after the last change (several changes, one write).
function save() {
  if (!writeTimer) writeTimer = setTimeout(writeNow, 1000);
}

// Called before quit so a change made in the last second is not lost.
function flush() { if (writeTimer) writeNow(); }

// Backup / restore: the whole store except PIN hashes stays portable.
function exportData() { return JSON.stringify({ ...get(), exportedAt: new Date().toISOString() }, null, 2); }
function importData(text) {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.profiles)) throw new Error('NOT_A_BACKUP');
  delete raw.exportedAt;
  state = deepMerge(DEFAULTS, raw);
  state.profiles = raw.profiles;
  writeNow();
  return state;
}

function get(key) {
  if (!state) load();
  return key ? state[key] : state;
}

function set(key, value) {
  if (!state) load();
  state[key] = value;
  save();
  return state[key];
}

function update(key, fn) {
  return set(key, fn(structuredClone(get(key))));
}

module.exports = { load, get, set, update, flush, exportData, importData, DEFAULTS };

'use strict';
// Ad reduction for streaming windows, using the Ghostery filter engine
// (EasyList, EasyPrivacy and related lists, the same family uBlock Origin uses).
//
// The library's own enableBlockingInSession() registers global IPC handlers per
// session and throws when a second session is enabled, so blocking is wired up
// here instead: one set of IPC handlers, and per-session request listeners and
// cosmetic-filter preloads that can be switched on and off independently.
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
const log = require('./logger');

const MAX_AGE = 7 * 24 * 60 * 60 * 1000; // refresh filter lists weekly
const COSMETIC_CHANNELS = ['@ghostery/adblocker/inject-cosmetic-filters', '@ghostery/adblocker/is-mutation-observer-enabled'];

let blockerPromise = null;
let ipcReady = false;
const active = new Map(); // session -> preload script id

function cacheFile() { return path.join(app.getPath('userData'), 'adblock', 'engine.bin'); }

function loadBlocker() {
  if (!blockerPromise) {
    blockerPromise = (async () => {
      const { ElectronBlocker } = require('@ghostery/adblocker-electron');
      const file = cacheFile();
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      try {
        const age = Date.now() - (await fs.promises.stat(file)).mtimeMs;
        if (age > MAX_AGE) await fs.promises.rm(file, { force: true });
      } catch { /* no cache yet */ }
      const timedFetch = (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
      const blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(timedFetch, {
        path: file, read: fs.promises.readFile, write: fs.promises.writeFile
      });
      log.info('Ad reduction filters loaded');
      return blocker;
    })().catch(err => { blockerPromise = null; log.warn(`Ad reduction unavailable: ${err.message}`); throw err; });
  }
  return blockerPromise;
}

function ensureIpc(blocker) {
  if (ipcReady) return;
  ipcReady = true;
  // Cosmetic filtering answers only frames whose session has ad reduction on.
  ipcMain.handle(COSMETIC_CHANNELS[0], (event, url, msg) => active.has(event.sender.session) ? blocker.onInjectCosmeticFilters(event, url, msg) : undefined);
  ipcMain.handle(COSMETIC_CHANNELS[1], event => active.has(event.sender.session) ? blocker.onIsMutationObserverEnabled(event) : false);
}

async function enable(ses) {
  if (active.has(ses)) return true;
  const blocker = await loadBlocker();
  ensureIpc(blocker);
  const id = ses.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => blocker.onBeforeRequest(d, cb));
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => blocker.onHeadersReceived(d, cb));
  active.set(ses, id);
  return true;
}

function disable(ses) {
  if (!active.has(ses)) return;
  ses.webRequest.onBeforeRequest(null);
  ses.webRequest.onHeadersReceived(null);
  try { ses.unregisterPreloadScript(active.get(ses)); } catch { /* already gone */ }
  active.delete(ses);
}

// Waits at most a few seconds: on a first run the filter lists are still downloading, and the
// service should not be held up. Blocking then starts as soon as they arrive.
async function set(ses, on) {
  if (!on) { disable(ses); return false; }
  const pending = enable(ses);
  pending.catch(() => {});
  return Promise.race([pending, new Promise(resolve => setTimeout(() => resolve(false), 4000))]);
}

module.exports = { set, isOn: ses => active.has(ses), warmUp: () => loadBlocker().catch(() => {}) };

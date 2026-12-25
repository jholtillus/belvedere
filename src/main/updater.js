'use strict';
// User-driven updates. Belvedere looks for new versions by itself, but nothing
// downloads or installs until "Update now" is pressed.
const { app, shell } = require('electron');
const store = require('./store');

let autoUpdater = null;
let installWhenReady = false;
let downloaded = null; // the version downloaded and ready to install
let send = () => {};
let status = { state: 'idle', version: app.getVersion(), available: null, progress: 0, error: null };

function emit(patch) {
  status = { ...status, ...patch };
  send('updates:status', status);
}

function init(sender) {
  send = sender;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    emit({ state: 'unavailable', error: 'electron-updater is not installed.' });
    return;
  }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = store.get('updates').channel === 'beta';
  autoUpdater.on('checking-for-update', () => emit({ state: 'checking', error: null }));
  autoUpdater.on('update-available', info => emit({ state: 'available', available: { version: info.version, notes: stripHtml(info.releaseNotes), date: info.releaseDate } }));
  autoUpdater.on('update-not-available', () => emit({ state: 'current', available: null }));
  autoUpdater.on('download-progress', p => emit({ state: 'downloading', progress: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', info => {
    downloaded = info && info.version;
    emit({ state: 'ready', progress: 100 });
    if (installWhenReady) setTimeout(install, 1200); // "Update now": restart straight into the new version
  });
  autoUpdater.on('error', err => emit({ state: 'error', error: err.message }));
}

function stripHtml(notes) {
  if (!notes) return '';
  const text = Array.isArray(notes) ? notes.map(n => n.note).join('\n') : notes;
  return String(text).replace(/<[^>]+>/g, '').trim();
}

async function check() {
  store.update('updates', u => ({ ...u, lastChecked: Date.now() }));
  if (!app.isPackaged) { emit({ state: 'error', error: 'Update checks run in the installed app only.' }); return status; }
  if (!autoUpdater) return status;
  await autoUpdater.checkForUpdates().catch(err => emit({ state: 'error', error: err.message }));
  return status;
}

async function download() {
  if (autoUpdater && status.state === 'available') await autoUpdater.downloadUpdate().catch(err => emit({ state: 'error', error: err.message }));
  return status;
}

// One press: look again for the newest version (one found earlier may have been
// followed by others since), download it, then restart into it.
async function updateNow() {
  installWhenReady = true;
  const had = status.state === 'ready' ? status.available && status.available.version : null;
  await check();
  if (status.state === 'available' && had && status.available && status.available.version === had && downloaded === had) { status.state = 'ready'; install(); return status; }
  if (status.state === 'available') return download();
  if (status.state === 'current' && had) { status.state = 'ready'; install(); return status; } // nothing newer than what is downloaded
  return status;
}

// Looks for a new version shortly after start and every hour, without
// downloading anything; the window says when one is available (always the newest).
function watch() {
  if (!app.isPackaged || !autoUpdater) return;
  const quiet = async () => {
    if (['checking', 'downloading'].includes(status.state)) return;
    if (status.state === 'ready') { // downloaded: only say so if something newer has come out since
      try { const r = await autoUpdater.checkForUpdates(); if (r && r.updateInfo && r.updateInfo.version === downloaded) emit({ state: 'ready' }); } catch { /* later */ }
      return;
    }
    try { await autoUpdater.checkForUpdates(); store.update('updates', u => ({ ...u, lastChecked: Date.now() })); }
    catch { /* offline: try again later */ }
  };
  setTimeout(quiet, 15 * 1000);
  setInterval(quiet, 60 * 60 * 1000);
}

function install() {
  if (autoUpdater && status.state === 'ready') autoUpdater.quitAndInstall(false, true);
}

// Offline path: run an installer the user downloaded themselves.
async function installFromFile(file) {
  if (!/\.exe$/i.test(file)) throw new Error('Choose a Belvedere installer (.exe).');
  await shell.openPath(file);
  setTimeout(() => app.quit(), 1500);
}

function getStatus() { return { ...status, lastChecked: store.get('updates').lastChecked }; }

module.exports = { init, check, download, install, updateNow, watch, installFromFile, getStatus };

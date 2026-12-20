'use strict';
// Manual, user-driven updates. Nothing downloads or installs unless the user asks.
const { app, shell } = require('electron');
const store = require('./store');

let autoUpdater = null;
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
  autoUpdater.on('update-downloaded', () => emit({ state: 'ready', progress: 100 }));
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

module.exports = { init, check, download, install, installFromFile, getStatus };

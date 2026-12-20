'use strict';
// Plain-text log in %APPDATA%\Belvedere\logs, rotated at 1 MB. Used by Settings → About → Open logs.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

let file = null;

function init() {
  const dir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'belvedere.log');
  try { if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.1'); } catch { /* new log */ }
  process.on('uncaughtException', err => write('error', err.stack || String(err)));
  process.on('unhandledRejection', err => write('error', (err && err.stack) || String(err)));
  write('info', `Belvedere ${app.getVersion()} started (Electron ${process.versions.electron}, ${process.platform})`);
  return dir;
}

function write(level, message) {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`;
  if (level === 'error') process.stderr.write(line);
  if (file) fs.appendFile(file, line, () => {});
}

module.exports = { init, info: m => write('info', m), warn: m => write('warn', m), error: m => write('error', m), dir: () => file && path.dirname(file) };

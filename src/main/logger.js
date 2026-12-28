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

// Bug reports and feature requests written in Settings → About, kept apart from
// the technical log in reports.log (same folder). Never rotated.
const KINDS = { bug: 'Bug', feature: 'Feature', polish: 'Polish' };
function report(kind, text, where) {
  if (!file) throw new Error('NO_LOG');
  const body = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);
  if (!body) throw new Error('EMPTY');
  const head = `${new Date().toISOString()} [${KINDS[kind] || 'Bug'}] Belvedere ${app.getVersion()}${where ? ` · on ${String(where).slice(0, 40)}` : ''}`;
  fs.appendFileSync(path.join(path.dirname(file), 'reports.log'), `${head}\n${body.split('\n').map(l => `  ${l}`).join('\n')}\n\n`);
  return true;
}
// The latest reports, newest first: [{ at, kind, where, text }].
function reports(limit = 10) {
  if (!file) return [];
  let raw = '';
  try { raw = fs.readFileSync(path.join(path.dirname(file), 'reports.log'), 'utf8'); } catch { return []; }
  return raw.split(/\n\n+/).map(block => {
    const m = /^(\S+) \[(\w+)\][^\n]*?(?: · on ([^\n]*))?\n([\s\S]*)$/.exec(block.trim());
    return m ? { at: m[1], kind: m[2], where: m[3] || '', text: m[4].split('\n').map(l => l.replace(/^ {2}/, '')).join('\n') } : null;
  }).filter(Boolean).reverse().slice(0, limit);
}

module.exports = { report, reports, init, info: m => write('info', m), warn: m => write('warn', m), error: m => write('error', m), dir: () => file && path.dirname(file) };

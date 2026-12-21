'use strict';
// Music for ad breaks: the pieces bundled with Belvedere (the repository's
// music folder) and any the viewer adds to the "music" folder in Belvedere's
// data folder. Served to the ad cover as media://music/<id>.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EXT = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wav']);
const MIME = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.wav': 'audio/wav' };

const bundled = () => (app.isPackaged ? path.join(process.resourcesPath, 'music') : path.join(__dirname, '..', '..', 'music'));
const userFolder = () => path.join(app.getPath('userData'), 'music');

// "Classicals.de - Debussy - Clair de Lune - L. 75 - Concert Grand Version.mp3"
//   -> { composer: 'Debussy', piece: 'Clair de Lune · L. 75 · Concert Grand Version', credit: 'Classicals.de' }
function describe(file) {
  const base = path.basename(file, path.extname(file)).replace(/_/g, ' ').trim();
  const parts = base.split(/\s+-\s+/).map(s => s.trim()).filter(Boolean);
  let credit = null;
  if (parts.length > 1 && /^classicals\.de$/i.test(parts[0])) credit = parts.shift();
  if (parts.length === 1) return { composer: '', piece: parts[0], credit };
  return { composer: parts[0], piece: parts.slice(1).join(' · '), credit };
}

let cache = null, cachedAt = 0;
function list() {
  if (cache && Date.now() - cachedAt < 60000) return cache;
  const out = [];
  for (const dir of [bundled(), userFolder()]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!EXT.has(path.extname(name).toLowerCase())) continue;
      const file = path.join(dir, name);
      out.push({ id: crypto.createHash('sha1').update(file).digest('hex').slice(0, 16), file, ...describe(file) });
    }
  }
  cache = out; cachedAt = Date.now();
  return out;
}

const fileFor = id => (list().find(t => t.id === id) || {}).file || null;
const mimeFor = file => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';

// A random piece, not the one just played when there is a choice.
let last = null;
function pick() {
  const all = list();
  if (!all.length) return null;
  const choices = all.length > 1 ? all.filter(t => t.id !== last) : all;
  const t = choices[Math.floor(Math.random() * choices.length)];
  last = t.id;
  return { id: t.id, composer: t.composer, piece: t.piece, credit: t.credit, url: `media://music/${t.id}` };
}

function openFolder() {
  const dir = userFolder();
  fs.mkdirSync(dir, { recursive: true });
  require('electron').shell.openPath(dir);
  cache = null;
  return dir;
}

module.exports = { list, pick, fileFor, mimeFor, describe, openFolder, userFolder };

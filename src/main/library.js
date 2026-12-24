'use strict';
// Local media library: folder scanning, file-name parsing and the media:// protocol.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { protocol } = require('electron');
const store = require('./store');
const parental = require('./parental');

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ts', '.wmv']);
const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.ts': 'video/mp2t', '.wmv': 'video/x-ms-wmv', '.vtt': 'text/vtt', '.srt': 'text/plain', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

// Renderer runs from file://, so media:// responses are cross-origin.
const CORS = { 'Access-Control-Allow-Origin': '*' };

function idFor(file) { return crypto.createHash('sha1').update(file).digest('hex').slice(0, 16); }

// "The.Expanse.S02E05.1080p.mkv" -> show episode; "Arrival (2016).mp4" -> movie
function parseName(file) {
  const base = path.basename(file, path.extname(file));
  const clean = s => s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  const ep = base.match(/^(.*?)[ ._-]*[Ss](\d{1,2})[Ee](\d{1,3})/);
  if (ep) return { type: 'tv', title: clean(ep[1]), season: Number(ep[2]), episode: Number(ep[3]) };
  const yr = base.match(/^(.*?)[ ._(\[-]*((?:19|20)\d{2})(?!\d)/);
  if (yr && clean(yr[1])) return { type: 'movie', title: clean(yr[1]), year: Number(yr[2]) };
  return { type: 'movie', title: clean(base.replace(/\b(1080p|720p|2160p|4k|x264|x265|hevc|bluray|web-?dl)\b.*$/i, '')) };
}

async function findSidecar(file, exts) {
  const stem = file.slice(0, -path.extname(file).length);
  for (const ext of exts) {
    try { await fsp.access(stem + ext); return stem + ext; } catch { /* none */ }
  }
  const dirPoster = path.join(path.dirname(file), 'poster.jpg');
  if (exts.includes('.jpg')) { try { await fsp.access(dirPoster); return dirPoster; } catch { /* none */ } }
  return null;
}

async function walk(dir, out = []) {
  let entries = [];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out);
    else if (VIDEO_EXT.has(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

let scanning = null;

// One scan at a time; a second request waits for the running one.
function scan(opts) {
  if (!scanning) scanning = doScan(opts).finally(() => { scanning = null; });
  return scanning;
}

async function doScan({ onProgress } = {}) {
  const lib = store.get('library');
  const previous = new Map(lib.items.map(i => [i.path, i]));
  const items = [];
  const missingFolders = [];
  for (const folder of lib.folders) {
    try { await fsp.access(folder); } catch { missingFolders.push(folder); continue; }
    for (const file of await walk(folder)) {
      let stat;
      try { stat = await fsp.stat(file); } catch { continue; } // unreadable file: skip it, keep scanning
      const prev = previous.get(file) || {};
      items.push({
        id: idFor(file), source: 'local', path: file, folder,
        size: stat.size, addedAt: prev.addedAt || Date.now(),
        ...parseName(file),
        rating: prev.rating || null,          // from TMDB or set by the user in the details view
        ratingSource: prev.ratingSource || null,
        meta: prev.meta || null,              // TMDB match: overview, artwork, genres
        poster: await findSidecar(file, ['.jpg', '.png', '-poster.jpg']),
        subtitles: await findSidecar(file, ['.vtt', '.en.vtt', '.srt', '.en.srt'])
      });
    }
  }
  // Keep items from folders that are offline (unplugged drive, NAS asleep) instead of losing their ratings.
  for (const prev of lib.items) if (missingFolders.includes(prev.folder)) items.push({ ...prev, offline: true });
  store.set('library', { ...store.get('library'), items, lastScan: Date.now(), missingFolders });
  if (lib.matchMetadata !== false && catalog && catalog.hasKey()) await matchMetadata(onProgress);
  return store.get('library');
}

let catalog = null;
function useCatalog(c) { catalog = c; }

// Look up each unmatched title once on TMDB: artwork, overview and the official age rating.
async function matchMetadata(onProgress) {
  const lib = store.get('library');
  const pending = new Map();
  for (const item of lib.items) {
    if (item.meta || item.offline) continue;
    const key = `${item.type}|${item.title.toLowerCase()}|${item.type === 'movie' ? item.year || '' : ''}`;
    if (!pending.has(key)) pending.set(key, item);
  }
  let done = 0;
  const results = new Map();
  for (const [key, item] of pending) {
    try { results.set(key, (await catalog.matchLocal(item)) || { none: true }); }
    catch (err) { if (err.code === 'TMDB_KEY_MISSING') break; }
    onProgress && onProgress(++done, pending.size);
  }
  store.update('library', l => ({ ...l, items: l.items.map(i => {
    const m = results.get(`${i.type}|${i.title.toLowerCase()}|${i.type === 'movie' ? i.year || '' : ''}`);
    if (!m || i.meta) return i;
    const patch = { meta: m };
    if (m.rating && i.ratingSource !== 'user') { patch.rating = m.rating; patch.ratingSource = 'tmdb'; }
    return { ...i, ...patch };
  }) }));
}

function srtToVtt(text) {
  return 'WEBVTT\n\n' + text.replace(/\r/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

// media://item/<id> streams the file with HTTP range support so seeking works.
function matureLocked(item) {
  const { adminPinHash, matureGate } = store.get('parental');
  if (!adminPinHash || matureGate === false) return false;
  return parental.isMature({ type: item.type, rating: item.rating }) && !parental.granted(item.id);
}

function registerProtocol() {
  protocol.handle('media', async request => {
    const url = new URL(request.url);
    const which = url.host; // item | poster | subs | music
    const id = url.pathname.replace(/^\/+/, '');
    let file;
    if (which === 'music') { // ad-break music (music.js)
      file = require('./music').fileFor(id);
    } else if (which === 'game') { // box art and system pictures (games.js)
      file = require('./games').fileFor(id);
    } else {
      const item = store.get('library').items.find(i => i.id === id);
      if (!item) return new Response('Not found', { status: 404 });
      file = which === 'poster' ? item.poster : which === 'subs' ? item.subtitles : item.path;
      // Mature titles stream only after the admin PIN was entered for them.
      if (which === 'item' && matureLocked(item)) return new Response('PIN required', { status: 403 });
    }
    if (!file) return new Response('Not found', { status: 404 });
    const ext = path.extname(file).toLowerCase();

    if (which === 'subs') {
      const text = await fsp.readFile(file, 'utf8');
      return new Response(ext === '.srt' ? srtToVtt(text) : text, { headers: { 'Content-Type': 'text/vtt', ...CORS } });
    }

    const { size } = await fsp.stat(file);
    const range = request.headers.get('range');
    const type = which === 'music' ? require('./music').mimeFor(file) : MIME[ext] || 'application/octet-stream';
    if (!range) {
      return new Response(fs.createReadStream(file), { headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes', ...CORS } });
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    let start, end;
    if (!m[1] && m[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; } // suffix: last N bytes
    else { start = Number(m[1] || 0); end = m[2] ? Math.min(Number(m[2]), size - 1) : Math.min(start + 8 * 1024 * 1024, size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, ...CORS } });
    return new Response(fs.createReadStream(file, { start, end }), {
      status: 206,
      headers: { 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', ...CORS }
    });
  });
}

function addFolder(folder) {
  store.update('library', lib => ({ ...lib, folders: [...new Set([...lib.folders, folder])] }));
  return scan();
}

function removeFolder(folder) {
  store.update('library', lib => ({ ...lib, folders: lib.folders.filter(f => f !== folder) }));
  return scan();
}

function setItemMeta(id, patch) {
  store.update('library', lib => ({ ...lib, items: lib.items.map(i => i.id === id ? { ...i, ...patch } : i) }));
  return store.get('library');
}

module.exports = { scan, addFolder, removeFolder, setItemMeta, registerProtocol, parseName, useCatalog };

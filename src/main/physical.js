'use strict';
// Physical media: the household's DVDs, Blu-rays and 4K discs. Each entry is
// matched to a TMDB title in the background, so it has artwork, ratings and
// genres and behaves like any other title in Belvedere. The first run loads
// the list in data/physical-seed.json.
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const log = require('./logger');

const FORMATS = ['4K UHD', 'Blu-ray', 'DVD'];
const WORKERS = 3;

let catalog = null;
let notify = () => {};
let running = false;

const str = (v, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
const items = () => store.get('physical').items || [];
const save = list => store.update('physical', p => ({ ...p, items: list }));

function clean(input, prev = {}) {
  const label = str(input.label) || prev.label;
  if (!label) throw new Error('TITLE_REQUIRED');
  const formats = (Array.isArray(input.formats) ? input.formats : prev.formats || []).filter(f => FORMATS.includes(f));
  const pick = (k, fn) => (k in input ? fn(input[k]) : prev[k] ?? null);
  return {
    label,
    query: pick('query', v => str(v)),
    typeHint: pick('typeHint', v => (v === 'tv' || v === 'movie' ? v : null)),
    yearHint: pick('yearHint', v => Number(v) || null),
    detail: pick('detail', v => str(v, 80)),
    note: pick('note', v => str(v, 200)),
    formats: formats.length ? formats : ['DVD']
  };
}

// The first run loads the household list; later runs never touch it again.
function init(cat, send) {
  catalog = cat;
  notify = send;
  const p = store.get('physical');
  if (p.seeded) return;
  let seed = [];
  try { seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'physical-seed.json'), 'utf8')); }
  catch (e) { log.warn(`Physical media seed unreadable: ${e.message}`); }
  const now = Date.now();
  const list = seed.map((s, i) => ({
    id: crypto.randomUUID(), addedAt: now + i,
    ...clean({ label: s.label, query: s.query, typeHint: s.type, yearHint: s.year, detail: s.detail, note: s.note, formats: s.formats }),
    match: s.skip ? 'none' : 'pending'
  }));
  store.set('physical', { seeded: true, items: list });
}

function list() { return items(); }

function add(input) {
  const entry = { id: crypto.randomUUID(), addedAt: Date.now(), ...clean(input), match: 'pending' };
  if (input.tmdbId && (input.type === 'movie' || input.type === 'tv')) Object.assign(entry, { match: 'user-pending', tmdbId: Number(input.tmdbId), type: input.type });
  save([entry, ...items()]);
  run();
  return entry;
}

function update(id, input) {
  let changed = null;
  save(items().map(e => {
    if (e.id !== id) return e;
    const next = { ...e, ...clean(input, e) };
    // A changed title or type searches again, unless the match was chosen by hand.
    if (e.match !== 'user' && (next.label !== e.label || next.query !== e.query || next.typeHint !== e.typeHint || next.yearHint !== e.yearHint)) next.match = 'pending';
    changed = next;
    return next;
  }));
  if (!changed) throw new Error('NOT_FOUND');
  run();
  return changed;
}

function remove(id) {
  save(items().filter(e => e.id !== id));
  return items();
}

// Choose the TMDB title by hand (or none: tmdbId null).
async function setMatch(id, { type, tmdbId } = {}) {
  const e = items().find(x => x.id === id);
  if (!e) throw new Error('NOT_FOUND');
  if (!tmdbId) {
    patch(id, { match: 'none', ...EMPTY });
    return items().find(x => x.id === id);
  }
  const meta = await describe(type === 'tv' ? 'tv' : 'movie', Number(tmdbId));
  patch(id, { match: 'user', ...meta });
  return items().find(x => x.id === id);
}

function rematch(id) {
  save(items().map(e => (e.id === id ? { ...e, match: 'pending', ...EMPTY } : e)));
  run();
  return items().find(x => x.id === id);
}

const EMPTY = { tmdbId: null, type: null, title: null, year: null, poster: null, backdrop: null, overview: null, rating: null, runtime: null, genreIds: [], score: null, popularity: null };

function patch(id, fields) {
  save(items().map(e => (e.id === id ? { ...e, ...fields } : e)));
}

// ---------- Matching ----------
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/^(the|a|an) /, '').trim();

async function describe(type, tmdbId) {
  const d = await catalog.details(type, tmdbId);
  return {
    tmdbId, type, title: d.title, year: d.year || null, poster: d.poster || null, backdrop: d.backdrop || null,
    overview: d.overview || null, rating: d.rating || null, runtime: d.runtime || null,
    genreIds: d.genreIds || [], score: d.score || null, popularity: d.popularity || null
  };
}

async function find(e) {
  const query = e.query || e.label;
  const kinds = e.typeHint ? [e.typeHint] : ['movie', 'tv'];
  const want = norm(query);
  const words = new Set(want.split(' ').filter(Boolean));
  let best = null;
  for (const type of kinds) {
    const params = { query, include_adult: false };
    if (e.yearHint) params[type === 'movie' ? 'primary_release_year' : 'first_air_date_year'] = e.yearHint;
    let results = (await catalog.raw(`/search/${type}`, params)).results || [];
    // A year that TMDB lists differently: try once more without it.
    if (!results.length && e.yearHint) results = (await catalog.raw(`/search/${type}`, { query, include_adult: false })).results || [];
    results.slice(0, 10).forEach((r, i) => {
      const title = norm(r.title || r.name);
      const year = Number((r.release_date || r.first_air_date || '').slice(0, 4)) || null;
      const tw = new Set(title.split(' ').filter(Boolean));
      const common = [...tw].filter(w => words.has(w)).length;
      const shared = common / Math.max(words.size, 1);     // how much of the query the title covers
      const covered = common / Math.max(tw.size, 1);       // how much of the title the query covers
      let score = (title === want ? 100 : 0) + shared * 40 - i * 3 + Math.log10((r.popularity || 0) + 1) * 4 + (r.vote_count > 50 ? 5 : 0);
      if (e.yearHint && year) score += Math.abs(year - e.yearHint) <= 1 ? 30 : -20;
      if (!e.typeHint && type === 'movie') score += 2; // single discs are usually films
      if (title !== want && (shared < 0.6 || covered < 0.6)) return; // not the same title: leave it for a hand match
      if (!best || score > best.score) best = { score, type, id: r.id };
    });
  }
  return best;
}

async function matchOne(e) {
  try {
    if (e.match === 'user-pending') { patch(e.id, { match: 'user', ...(await describe(e.type, e.tmdbId)) }); return; }
    const hit = await find(e);
    if (!hit) { patch(e.id, { match: 'none', ...EMPTY }); return; }
    patch(e.id, { match: 'auto', ...(await describe(hit.type, hit.id)) });
  } catch (err) {
    if (err.code === 'TMDB_KEY_MISSING' || err.code === 'TMDB_KEY_INVALID') throw err;
    log.warn(`Physical media match failed for "${e.label}": ${err.message}`);
    patch(e.id, { match: 'failed' }); // tried again next launch
  }
}

// Matches every waiting entry, a few at a time, and tells the window as it goes.
async function run() {
  if (running || !catalog || !catalog.hasKey()) return;
  running = true;
  try {
    let lastSent = 0;
    const queue = items().filter(e => e.match === 'pending' || e.match === 'user-pending' || e.match === 'failed');
    const worker = async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        await matchOne(e);
        if (Date.now() - lastSent > 1500) { lastSent = Date.now(); notify(); }
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, worker));
  } catch (err) {
    log.warn(`Physical media matching stopped: ${err.message}`);
  } finally {
    running = false;
    notify();
  }
}

const status = () => ({ running, waiting: items().filter(e => /pending|failed/.test(e.match)).length });

module.exports = { init, list, add, update, remove, setMatch, rematch, run, status, FORMATS };

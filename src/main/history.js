'use strict';
// Watch history: every title started in Belvedere, on any profile, from a
// streaming service or the library. Only the Main profile can see and edit it.
const crypto = require('crypto');
const store = require('./store');

const MAX = 1000;            // oldest entries drop off beyond this
const MERGE_MS = 30 * 60e3;  // starting the same title again within 30 minutes updates the entry

const str = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : null);

// entry: { title, type, year, source: 'stream' | 'local', service, tmdbId, itemId, poster }
function add(entry, profile) {
  const title = str(entry && entry.title);
  if (!title) return null;
  const clean = {
    title,
    type: entry.type === 'tv' ? 'tv' : 'movie',
    year: Number(entry.year) || null,
    source: entry.source === 'local' ? 'local' : 'stream',
    service: str(entry.service, 40),
    tmdbId: Number(entry.tmdbId) || null,
    itemId: str(entry.itemId, 300),
    episode: str(entry.episode, 40),
    poster: /^https:\/\//.test(entry.poster || '') ? str(entry.poster, 500) : null,
    profileId: profile ? profile.id : null,
    profileName: profile ? profile.name : 'Unknown'
  };
  const now = Date.now();
  let saved = null;
  store.update('history', list => {
    const all = Array.isArray(list) ? list : [];
    const same = all.find(e => e.title === clean.title && e.profileId === clean.profileId && e.service === clean.service && e.episode === clean.episode && now - e.at < MERGE_MS);
    if (same) { same.at = now; saved = same; return [same, ...all.filter(e => e !== same)]; }
    saved = { id: crypto.randomUUID(), at: now, ...clean };
    return [saved, ...all].slice(0, MAX);
  });
  return saved;
}

const list = () => store.get('history') || [];
function remove(ids) {
  const drop = new Set(Array.isArray(ids) ? ids : [ids]);
  store.update('history', all => (all || []).filter(e => !drop.has(e.id)));
  return list();
}
function clear(profileId) {
  store.update('history', all => (profileId ? (all || []).filter(e => e.profileId !== profileId) : []));
  return list();
}

module.exports = { add, list, remove, clear };

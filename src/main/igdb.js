'use strict';
// IGDB (Twitch): box art, summaries, release years, genres and ratings for the
// games on the Games tab. Needs a Twitch application's Client ID and Client
// Secret (Settings → Games). The app token is fetched from Twitch and renewed
// before it runs out.
const store = require('./store');
const log = require('./logger');

const PLATFORMS = { nes: 18, snes: 19, n64: 4, gba: 24, xbox: 11, gc: 21 }; // IGDB platform ids
const IMAGE = id => (id ? `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${id}.jpg` : null);
const SHOT = id => (id ? `https://images.igdb.com/igdb/image/upload/t_1080p/${id}.jpg` : null);
const FIELDS = 'name,first_release_date,summary,cover.image_id,artworks.image_id,screenshots.image_id,genres.name,total_rating,involved_companies.company.name,involved_companies.developer,platforms';

const keys = () => ({ clientId: '', clientSecret: '', ...((store.get('games') || {}).igdb || {}) });
const hasKeys = () => Boolean(keys().clientId && keys().clientSecret);

let token = null; // { value, expires }
async function appToken(force = false) {
  if (!force && token && token.expires > Date.now() + 60000) return token.value;
  const { clientId, clientSecret } = keys();
  if (!clientId || !clientSecret) throw Object.assign(new Error('Add your Twitch Client ID and Client Secret in Settings → Games.'), { code: 'IGDB_KEYS_MISSING' });
  const res = await fetch(`https://id.twitch.tv/oauth2/token?client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}&grant_type=client_credentials`, { method: 'POST', signal: AbortSignal.timeout(10000) });
  if (res.status === 400 || res.status === 403) throw Object.assign(new Error('Twitch didn’t accept the Client ID and Client Secret.'), { code: 'IGDB_KEYS_BAD' });
  if (!res.ok) throw new Error(`Twitch sign-in failed (${res.status})`);
  const j = await res.json();
  token = { value: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
  return token.value;
}

// IGDB allows four requests a second; requests are spaced out.
let last = 0;
async function query(endpoint, body, retry = true) {
  const wait = last + 280 - Date.now();
  last = Date.now() + Math.max(0, wait);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  const res = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
    method: 'POST', body, signal: AbortSignal.timeout(12000),
    headers: { 'Client-ID': keys().clientId, Authorization: `Bearer ${await appToken()}`, Accept: 'application/json' }
  });
  if (res.status === 401 && retry) { await appToken(true); return query(endpoint, body, false); }
  if (res.status === 429 && retry) { await new Promise(r => setTimeout(r, 1200)); return query(endpoint, body, false); }
  if (!res.ok) throw new Error(`IGDB ${res.status}`);
  return res.json();
}

const shape = g => ({
  igdbId: g.id,
  name: g.name,
  year: g.first_release_date ? new Date(g.first_release_date * 1000).getUTCFullYear() : null,
  summary: g.summary || null,
  cover: IMAGE(g.cover && g.cover.image_id),
  backdrop: SHOT((g.artworks && g.artworks[0] && g.artworks[0].image_id) || (g.screenshots && g.screenshots[0] && g.screenshots[0].image_id)),
  genres: (g.genres || []).map(x => x.name),
  rating: g.total_rating ? Math.round(g.total_rating) / 10 : null,
  developer: ((g.involved_companies || []).find(c => c.developer) || {}).company?.name || null
});

const norm = s => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
const quote = s => String(s).replace(/["\\]/g, ' ').trim();

// Games named like the text, on that system first.
async function search(text, system) {
  const platform = PLATFORMS[system];
  const q = quote(text);
  if (!q) return [];
  const on = platform ? await query('games', `search "${q}"; fields ${FIELDS}; where platforms = (${platform}); limit 20;`) : [];
  const any = on.length < 5 ? await query('games', `search "${q}"; fields ${FIELDS}; limit 20;`) : [];
  const seen = new Set();
  return [...on, ...any].filter(g => !seen.has(g.id) && seen.add(g.id)).map(g => ({ ...shape(g), onSystem: Boolean(platform && (g.platforms || []).includes(platform)) }));
}

// The best match for a game file's title on its system: the same name if there
// is one, else IGDB's first result on that system.
async function match(title, system) {
  const list = (await search(title, system)).filter(g => g.onSystem);
  if (!list.length) return null;
  const want = norm(title);
  return list.find(g => norm(g.name) === want) || list.find(g => norm(g.name).startsWith(want) || want.startsWith(norm(g.name))) || list[0];
}

async function byId(igdbId) {
  const [g] = await query('games', `fields ${FIELDS}; where id = ${Number(igdbId)}; limit 1;`);
  return g ? shape(g) : null;
}

// Screenshots, artwork and trailers (YouTube) for a game's page.
const img = (size, id) => `https://images.igdb.com/igdb/image/upload/${size}/${id}.jpg`;
async function media(igdbId) {
  const [g] = await query('games', `fields screenshots.image_id,artworks.image_id,videos.video_id,videos.name; where id = ${Number(igdbId)}; limit 1;`);
  if (!g) return { screenshots: [], artworks: [], videos: [] };
  const pics = list => (list || []).filter(x => x.image_id).map(x => ({ thumb: img('t_screenshot_big', x.image_id), full: img('t_1080p', x.image_id) }));
  return {
    screenshots: pics(g.screenshots),
    artworks: pics(g.artworks),
    videos: (g.videos || []).filter(v => /^[\w-]{6,20}$/.test(v.video_id || '')).map(v => ({ id: v.video_id, name: v.name || 'Trailer', thumb: `https://i.ytimg.com/vi/${v.video_id}/hqdefault.jpg`, url: `https://www.youtube.com/watch?v=${v.video_id}` }))
  };
}

async function test() { await appToken(true); return true; }

module.exports = { hasKeys, search, match, byId, media, test, PLATFORMS, _log: log };

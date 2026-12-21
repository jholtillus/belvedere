'use strict';
// Trusted YouTube channels: the channels added in Settings, and their latest
// videos for the YouTube tab. A channel is found from any link to it (@handle,
// /channel/UC…, /c/…, /user/…, or a video of its own); its videos come from the
// channel's public feed, newest first, with the channel's Videos page as a
// fallback when the feed is unavailable.
const store = require('./store');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
// SOCS: skips the cookie-consent page YouTube shows European visitors first.
const HEADERS = { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+' };
const FEED_TTL = 15 * 60 * 1000;
const NEW_DAYS = 30;

async function get(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
    return await res.text();
  } finally { clearTimeout(timer); }
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
const unxml = s => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? m));
const unjson = s => { try { return JSON.parse(`"${s}"`); } catch { return s; } };

// ---------- Channels ----------
// A link (or "@handle") to the channel's address on youtube.com.
function channelUrl(link) {
  let s = String(link || '').trim();
  if (!s) throw new Error('YT_LINK_EMPTY');
  if (/^@[\w.-]+$/.test(s)) return { url: `https://www.youtube.com/${s}` };
  if (/^UC[\w-]{22}$/.test(s)) return { id: s, url: `https://www.youtube.com/channel/${s}` };
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { throw new Error('YT_LINK_BAD'); }
  if (!/(^|\.)youtube\.com$|^youtu\.be$/i.test(u.hostname)) throw new Error('YT_LINK_BAD');
  const m = /^\/channel\/(UC[\w-]{22})/.exec(u.pathname);
  if (m) return { id: m[1], url: `https://www.youtube.com/channel/${m[1]}` };
  if (u.hostname === 'youtu.be') return { url: `https://www.youtube.com/watch?v=${u.pathname.slice(1)}` };
  return { url: `https://www.youtube.com${u.pathname}${u.pathname.startsWith('/watch') ? u.search : ''}` };
}

// The channel's id, name and picture, read from its page.
async function lookup(link) {
  const target = channelUrl(link);
  const html = await get(target.url).catch(e => { throw new Error(e.status === 404 ? 'YT_NOT_FOUND' : 'YT_OFFLINE'); });
  const canonical = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html);
  const watchOwner = /"videoOwnerRenderer".{0,1500}?"browseId":"(UC[\w-]{22})"/s.exec(html) || /"channelId":"(UC[\w-]{22})"/.exec(html);
  const id = target.id || (canonical && canonical[1]) || (/"externalId":"(UC[\w-]{22})"/.exec(html) || [])[1] || (watchOwner && watchOwner[1]);
  if (!id) throw new Error('YT_NOT_FOUND');
  // A video link: the channel's own page has its name and picture.
  const page = canonical || target.id ? html : await get(`https://www.youtube.com/channel/${id}`).catch(() => html);
  const meta = p => { const m = new RegExp(`<meta property="${p}" content="([^"]*)"`).exec(page); return m ? unxml(m[1]) : null; };
  const handle = (/"canonicalBaseUrl":"\/(@[^"]+)"/.exec(page) || [])[1] || null;
  return { id, name: meta('og:title') || handle || id, avatar: meta('og:image'), handle, url: `https://www.youtube.com/channel/${id}` };
}

const list = () => (store.get('youtube') || {}).channels || [];
const save = channels => store.update('youtube', y => ({ ...(y || {}), channels }));

async function add(link) {
  const ch = await lookup(link);
  if (list().some(c => c.id === ch.id)) throw new Error('YT_ALREADY');
  save([...list(), { ...ch, kids: false, addedAt: Date.now() }]);
  cache.delete(ch.id);
  return list();
}
function remove(id) { save(list().filter(c => c.id !== id)); cache.delete(id); return list(); }
function setKids(id, on) { save(list().map(c => c.id === id ? { ...c, kids: Boolean(on) } : c)); return list(); }
function move(id, by) {
  const all = list(); const i = all.findIndex(c => c.id === id); const j = i + by;
  if (i < 0 || j < 0 || j >= all.length) return all;
  [all[i], all[j]] = [all[j], all[i]];
  save(all);
  return list();
}

// ---------- Videos ----------
const video = (ch, v) => ({
  id: `yt-${v.videoId}`, source: 'youtube', videoId: v.videoId, title: v.title,
  channelId: ch.id, channelName: ch.name, published: v.published || null,
  views: v.views ?? null, short: Boolean(v.short),
  thumb: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
  url: `https://www.youtube.com/watch?v=${v.videoId}`
});

// The channel's public feed: its latest 15 uploads.
function parseFeed(xml) {
  const out = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const pick = re => { const r = re.exec(e); return r ? unxml(r[1]) : null; };
    const videoId = pick(/<yt:videoId>([\w-]{11})<\/yt:videoId>/);
    if (!videoId) continue;
    const link = pick(/<link rel="alternate" href="([^"]+)"/) || '';
    out.push({
      videoId, title: pick(/<title>([\s\S]*?)<\/title>/) || '',
      published: Date.parse(pick(/<published>([^<]+)<\/published>/)) || null,
      views: Number(pick(/<media:statistics views="(\d+)"/)) || null,
      short: link.includes('/shorts/')
    });
  }
  return out;
}

// "3 days ago" -> a time, for the Videos page fallback.
function ago(text, now = Date.now()) {
  const m = /(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(String(text || ''));
  if (!m) return null;
  const unit = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[m[2].toLowerCase()];
  return now - Number(m[1]) * unit;
}
function parseVideosPage(html) {
  const out = [], seen = new Set();
  // Older layout: videoRenderer; newer: lockupViewModel.
  for (const m of html.matchAll(/"videoRenderer":\{"videoId":"([\w-]{11})"([\s\S]{0,4000}?)"navigationEndpoint"/g)) {
    if (seen.has(m[1])) continue; seen.add(m[1]);
    const title = (/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(m[2]) || [])[1];
    const when = (/"publishedTimeText":\{"simpleText":"([^"]*)"/.exec(m[2]) || [])[1];
    out.push({ videoId: m[1], title: unjson(title || ''), published: ago(when) });
  }
  if (!out.length) for (const m of html.matchAll(/"lockupViewModel":\{"contentImage"[\s\S]{0,6000}?"contentId":"([\w-]{11})"/g)) {
    if (seen.has(m[1])) continue; seen.add(m[1]);
    const rest = html.slice(m.index, m.index + 9000);
    const title = (/"title":\{"content":"((?:[^"\\]|\\.)*)"/.exec(rest) || [])[1];
    const when = (/"text":\{"content":"([^"]*ago)"/.exec(rest) || [])[1];
    out.push({ videoId: m[1], title: unjson(title || ''), published: ago(when) });
  }
  return out;
}

const cache = new Map(); // channel id -> { at, videos }
async function videosOf(ch) {
  const hit = cache.get(ch.id);
  if (hit && Date.now() - hit.at < FEED_TTL) return hit.videos;
  let raw = [];
  try { raw = parseFeed(await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.id}`)); } catch { /* feed down: the Videos page */ }
  if (!raw.length) raw = parseVideosPage(await get(`https://www.youtube.com/channel/${ch.id}/videos`).catch(() => ''));
  const videos = raw.map(v => video(ch, v)).sort((a, b) => (b.published || 0) - (a.published || 0));
  if (videos.length) cache.set(ch.id, { at: Date.now(), videos });
  else if (hit) return hit.videos; // offline: the last list
  return videos;
}

// Every channel the profile may see, with its videos, newest first.
async function feeds(profile, { refresh = false } = {}) {
  if (refresh) cache.clear();
  const kids = profile && profile.kind === 'kids';
  const channels = list().filter(c => !kids || c.kids);
  const cutoff = Date.now() - NEW_DAYS * 864e5;
  return Promise.all(channels.map(async ch => {
    try {
      const videos = (await videosOf(ch)).map(v => ({ ...v, isNew: Boolean(v.published && v.published >= cutoff) }));
      return { channel: ch, videos, error: null };
    } catch { return { channel: ch, videos: [], error: 'offline' }; }
  }));
}

// ---------- Watch later (per profile, apart from My List) ----------
const KEEP = ['id', 'source', 'videoId', 'title', 'channelId', 'channelName', 'published', 'thumb', 'url', 'short'];
function later(pid) { return ((store.get('youtubeLater') || {})[pid]) || []; }
function toggleLater(pid, item) {
  if (!pid) throw new Error('NO_PROFILE');
  if (!item || !/^yt-[\w-]{11}$/.test(String(item.id))) throw new Error('BAD_ITEM');
  store.update('youtubeLater', all => {
    const mine = (all || {})[pid] || [];
    const has = mine.some(i => i.id === item.id);
    const keep = { ...Object.fromEntries(KEEP.map(k => [k, item[k] ?? null])), addedAt: Date.now() };
    return { ...(all || {}), [pid]: has ? mine.filter(i => i.id !== item.id) : [keep, ...mine] };
  });
  return later(pid);
}

module.exports = { channelUrl, lookup, list, add, remove, setKids, move, feeds, later, toggleLater, parseFeed, parseVideosPage, ago };

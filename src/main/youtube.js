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
  views: v.views ?? null, short: Boolean(v.short), duration: v.duration ?? null,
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
// "12:34" or "1:02:03" -> seconds.
const clock = t => { const p = String(t || '').split(':').map(Number); return p.length > 1 && p.every(Number.isFinite) ? p.reduce((a, n) => a * 60 + n, 0) : null; };

// The channel's Videos page: long-form uploads only (Shorts are on their own
// tab), each with its length; dates are relative ("3 days ago").
function parseVideosPage(html) {
  const out = [], seen = new Set();
  const chunks = String(html).split(/"(?:videoRenderer|gridVideoRenderer|lockupViewModel)":\{/).slice(1);
  for (const c of chunks) {
    const part = c.slice(0, 12000);
    const id = (/^"videoId":"([\w-]{11})"/.exec(part) || /"contentId":"([\w-]{11})"/.exec(part) || [])[1];
    if (!id || seen.has(id)) continue;
    if (/"contentType":"LOCKUP_CONTENT_TYPE_(?!VIDEO)/.test(part.slice(0, 3000))) continue; // playlists, channels
    const title = (/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(part) || /"title":\{"content":"((?:[^"\\]|\\.)*)"/.exec(part) || /"title":\{[^{}]*?"simpleText":"((?:[^"\\]|\\.)*)"/.exec(part) || [])[1];
    if (!title) continue;
    seen.add(id);
    const when = (/"publishedTimeText":\{"simpleText":"([^"]*)"/.exec(part) || /"(?:text|content)":"([^"]*\bago)"/.exec(part) || [])[1];
    const length = (/"lengthText":\{[\s\S]{0,600}?"simpleText":"(\d{1,2}(?::\d{2}){1,2})"/.exec(part) || /"thumbnailBadgeViewModel":\{[^{}]*?"text":"(\d{1,2}(?::\d{2}){1,2})"/.exec(part) || /"text":"(\d{1,2}(?::\d{2}){1,2})"/.exec(part) || [])[1];
    const live = /"(?:UPCOMING|LIVE)"|BADGE_STYLE_TYPE_LIVE_NOW/.test(part.slice(0, 6000));
    out.push({ videoId: id, title: unjson(title), published: ago(when), duration: clock(length), live });
  }
  return out;
}

const cache = new Map(); // channel id -> { at, videos }
async function videosOf(ch) {
  const hit = cache.get(ch.id);
  if (hit && Date.now() - hit.at < FEED_TTL) return hit.videos;
  // The feed has exact dates; the Videos page has lengths, leaves Shorts out and
  // reaches further back. Together: long-form videos only, each with its length.
  const [feed, page] = await Promise.all([
    get(`https://www.youtube.com/feeds/videos.xml?channel_id=${ch.id}`).then(parseFeed).catch(() => []),
    get(`https://www.youtube.com/channel/${ch.id}/videos`).then(parseVideosPage).catch(() => [])
  ]);
  const fromPage = new Map(page.map(v => [v.videoId, v]));
  const merged = [];
  for (const v of feed) {
    if (v.short) continue;
    const p = fromPage.get(v.videoId);
    // With the Videos page read, a feed entry missing from it is a Short (or a stream).
    if (page.length >= 5 && !p && v.published && v.published > Math.min(...page.map(x => x.published || Infinity))) continue;
    merged.push({ ...v, duration: p ? p.duration : null });
    fromPage.delete(v.videoId);
  }
  for (const p of fromPage.values()) if (!p.live && p.duration !== 0) merged.push(p);
  const videos = merged.map(v => video(ch, v)).sort((a, b) => (b.published || 0) - (a.published || 0));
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

// ---------- Tags (custom, per channel; shared by every profile) ----------
const cleanTag = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 24);
function setTags(id, tags) {
  const next = [...new Set((Array.isArray(tags) ? tags : []).map(cleanTag).filter(Boolean))].slice(0, 12);
  save(list().map(c => (c.id === id ? { ...c, tags: next } : c)));
  return list();
}

// ---------- Favorites: how often each profile watches each channel ----------
function watched(pid, channelId) {
  if (!pid || !/^UC[\w-]{22}$/.test(String(channelId))) return;
  store.update('youtubeWatch', all => {
    const mine = { ...((all || {})[pid] || {}) };
    const was = mine[channelId] || { n: 0, last: 0 };
    mine[channelId] = { n: was.n + 1, last: Date.now() };
    return { ...(all || {}), [pid]: mine };
  });
}
const watchCounts = pid => ((store.get('youtubeWatch') || {})[pid]) || {};

// ---------- Watch later (per profile, apart from My List) ----------
const KEEP = ['id', 'source', 'videoId', 'title', 'channelId', 'channelName', 'published', 'thumb', 'url', 'short', 'duration'];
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

module.exports = { clock, channelUrl, lookup, list, add, remove, setKids, move, feeds, later, toggleLater, setTags, watched, watchCounts, parseFeed, parseVideosPage, ago };

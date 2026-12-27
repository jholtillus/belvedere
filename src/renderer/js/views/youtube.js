// The YouTube tab: the trusted channels added in Settings, each a row of its
// videos, newest first. Videos from the last 30 days are marked New. Save (the
// My List button) puts a video on this tab's own Watch later list, which is kept
// apart from the movie and TV My List.
// The channels can be ordered (your order from Settings, latest upload,
// favorites: the ones this profile watches most, or random) and filtered by
// tags of your own, given to each channel with its Tags button.
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, inWatchlist, isHidden, serviceById } from '../core/state.js';
import { registerCard, listedMark } from '../components/card.js';
import { openService } from './services.js';
import { choice, chip } from '../components/controls.js';
import { openOverlay, toast } from '../core/ui.js';
import { withAdmin } from '../components/disc-editor.js';
import * as focus from '../core/focus.js';
import * as router from '../core/router.js';

const NEW_MS = 30 * 864e5;

export function age(ms, now = Date.now()) {
  if (!ms) return '';
  const d = Math.max(0, now - ms), day = 864e5;
  if (d < 36e5) return `${Math.max(1, Math.round(d / 6e4))} min ago`;
  if (d < day) return `${Math.round(d / 36e5)} h ago`;
  if (d < 2 * day) return 'Yesterday';
  if (d < 14 * day) return `${Math.round(d / day)} days ago`;
  if (d < 60 * day) return `${Math.round(d / (7 * day))} weeks ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function thumb(v) {
  const art = h('div.card-art');
  const img = h('img', { src: v.thumb, alt: '', loading: 'lazy', decoding: 'async' });
  img.addEventListener('error', () => img.replaceWith(h('div.card-placeholder', h('span', '▶'))), { once: true });
  art.append(img);
  if (v.published && Date.now() - v.published < NEW_MS) art.append(h('span.card-new', 'New'));
  if (inWatchlist(v)) art.append(listedMark());
  return art;
}

export function length(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const h_ = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
  return h_ ? `${h_}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// Played: counted for the channel (Favorites order).
const play = v => { if (v.channelId) api.youtube.watched(v.channelId).catch(() => {}); openService('youtube', { url: v.url }); };

// This profile's order and tag choice, kept between visits.
const prefsKey = () => `bv-yt-view-${state.profile ? state.profile.id : 'none'}`;
const loadPrefs = () => { try { return { sort: 'order', tags: [], ...JSON.parse(localStorage.getItem(prefsKey()) || '{}') }; } catch { return { sort: 'order', tags: [] }; } };
const savePrefs = p => { try { localStorage.setItem(prefsKey(), JSON.stringify(p)); } catch { /* not kept */ } };

const SORTS = [['order', 'Your order'], ['latest', 'Latest upload'], ['favorites', 'Favorites'], ['random', 'Random']];
// Random: a new shuffle each time Random is pressed, kept while tags change.
let shuffleRank = new Map();
const reshuffle = () => { shuffleRank = new Map(); };
function ordered(feeds, sort, counts) {
  const newest = f => Math.max(0, ...f.videos.filter(v => !v.short).map(v => v.published || 0));
  if (sort === 'latest') return [...feeds].sort((a, b) => newest(b) - newest(a));
  if (sort === 'favorites') {
    const n = f => (counts[f.channel.id] || {}).n || 0, last = f => (counts[f.channel.id] || {}).last || 0;
    return [...feeds].sort((a, b) => n(b) - n(a) || last(b) - last(a));
  }
  if (sort === 'random') {
    for (const f of feeds) if (!shuffleRank.has(f.channel.id)) shuffleRank.set(f.channel.id, Math.random());
    return [...feeds].sort((a, b) => shuffleRank.get(a.channel.id) - shuffleRank.get(b.channel.id));
  }
  return feeds;
}

// A channel's tags: pick from the tags already in use, or make a new one.
function editTags(channel, allTags, onDone) {
  let chosen = new Set(channel.tags || []);
  const pool = [...new Set([...allTags, ...chosen])].sort((a, b) => a.localeCompare(b));
  const set = h('div.chip-set', { 'data-nav-group': '' });
  const paintSet = () => set.replaceChildren(...pool.map(t => chip(t, chosen.has(t), on => { if (on) chosen.add(t); else chosen.delete(t); })));
  paintSet();
  const input = h('input.input', { placeholder: 'New tag', maxlength: 24, 'data-nav': '' });
  const addTag = () => {
    const t = input.value.replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (!pool.some(x => x.toLowerCase() === t.toLowerCase())) pool.push(t);
    chosen.add(pool.find(x => x.toLowerCase() === t.toLowerCase()));
    input.value = '';
    paintSet();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } });
  const save = async () => {
    try {
      const done = await withAdmin(() => api.youtube.setTags(channel.id, [...chosen]));
      if (done === undefined) return;
      dlg.close(); toast('Tags saved'); onDone();
    } catch { toast('Could not save the tags.', { error: true }); }
  };
  const dlg = openOverlay(h('div.modal', { role: 'dialog', 'aria-label': `Tags for ${channel.name}` },
    h('h3', `Tags · ${channel.name}`),
    h('p', pool.length ? 'Choose this channel’s tags, or add a new one.' : 'Add a tag, such as Science or Cooking.'),
    set,
    h('div.btn-row', { 'data-nav-group': '', style: { marginTop: 'var(--s-4)' } }, input, btn('Add', { icon: icon('plus'), onClick: addTag })),
    h('div.btn-row', { 'data-nav-group': '', style: { marginTop: 'var(--s-6)', justifyContent: 'flex-end' } },
      btn('Cancel', { cls: 'ghost', onClick: () => dlg.close() }),
      btn('Save', { cls: 'primary', icon: icon('check'), onClick: save }))));
}

export function videoCard(v, { channel = true } = {}) {
  const sub = [length(v.duration), channel ? v.channelName : null, age(v.published)].filter(Boolean).join(' · ');
  const el = h('button.card.card-video', { 'data-nav': '', type: 'button', 'aria-label': `${v.title}${v.channelName ? `, ${v.channelName}` : ''}`, on: { click: () => play(v) } },
    thumb(v),
    h('div.card-meta',
      h('div.card-title', { title: v.title }, v.title),
      h('div.card-sub', h('span.dot', { style: { background: '#FF0033' } }), h('span', sub))));
  return registerCard(el, v);
}

function videoRow(head, videos, opts) {
  if (!videos.length) return null;
  return h('section.row.yt-row',
    h('div.row-head', ...head),
    h('div.row-track', { 'data-nav-group': '' }, videos.map(v => videoCard(v, opts))));
}

function laterRow() {
  const list = state.ytLater.filter(v => !isHidden(v));
  return videoRow([h('h3', 'My List'), h('span.sub', `Watch later · ${list.length} saved`)], list) || h('div.yt-later-slot');
}

function channelRow({ channel, videos, error }, onTags) {
  const list = videos.filter(v => !isHidden(v) && !v.short);
  const fresh = list.filter(v => v.isNew).length;
  const head = [
    channel.avatar ? h('img.yt-avatar', { src: channel.avatar, alt: '' }) : h('span.yt-avatar'),
    h('h3', channel.name),
    h('span.sub', error ? 'Couldn’t load videos (offline?)' : fresh ? `${fresh} new` : `${list.length} videos`),
    ...(channel.tags || []).map(t => h('span.yt-tag', t)),
    onTags ? btn('Tags', { cls: 'sm ghost yt-tags-btn', icon: icon('edit'), attrs: { 'aria-label': `Tags for ${channel.name}` }, onClick: () => onTags(channel) }) : null
  ];
  if (!list.length) return h('section.row.yt-row', h('div.row-head', ...head));
  return videoRow(head, list, { channel: false });
}

export async function render(el) {
  const svc = serviceById('youtube');
  const blocked = state.profile && (state.profile.blockedServices || []).includes('youtube');
  const refresh = btn('Refresh', { cls: 'ghost', icon: icon('refresh'), onClick: () => paint(true) });
  const body = h('div');
  const bar = h('div.yt-bar');
  add(el, h('header.page-head', h('h1', 'YouTube'), h('span.sub', 'Your trusted channels'), h('span.spacer'), refresh), bar, body);
  const prefs = loadPrefs();
  let feedsNow = [], counts = {};

  if (blocked) {
    body.append(h('div.empty', icon('lock'), h('h3', 'YouTube is off for this profile'), h('p', 'It can be turned on in Settings → Profiles.')));
    return;
  }

  let laterEl = null;
  const onLater = () => { if (laterEl && laterEl.isConnected) { const next = laterRow(); laterEl.replaceWith(next); laterEl = next; } };
  document.addEventListener('yt-later-changed', onLater);

  async function paint(fresh = false) {
    body.replaceChildren(h('div.loading', h('div.spinner')));
    const feeds = await api.youtube.feeds({ refresh: fresh }).catch(() => []);
    if (!el.isConnected) return;
    laterEl = laterRow();
    if (!feeds.length) {
      const kids = state.profile && state.profile.kind === 'kids';
      body.replaceChildren(laterEl, h('div.empty', icon('play'), h('h3', kids ? 'No channels for this profile yet' : 'No channels yet'),
        h('p', kids ? 'Channels marked for kids profiles in Settings → YouTube channels appear here.' : 'Add the YouTube channels you trust in Settings → YouTube channels. Their latest videos appear here.'),
        h('div.btn-row', btn('Add channels', { cls: 'accent', icon: icon('plus'), onClick: () => router.go('settings', { section: 'youtube' }) }))));
      return;
    }
    feedsNow = feeds;
    counts = await api.youtube.watchCounts().catch(() => ({}));
    if (!el.isConnected) return;
    rows();
  }

  // The order and tag chips, and the channel rows they choose.
  const kids = state.profile && state.profile.kind === 'kids';
  function rows() {
    const tags = [...new Set(feedsNow.flatMap(f => f.channel.tags || []))].sort((a, b) => a.localeCompare(b));
    prefs.tags = prefs.tags.filter(t => tags.includes(t)); // a tag no channel has any more
    const sorts = choice(SORTS, prefs.sort, v => { if (v === 'random') reshuffle(); prefs.sort = v; savePrefs(prefs); paintRows(); });
    const tagSet = tags.length ? h('div.chip-set', { 'data-nav-group': '' },
      ...tags.map(t => chip(t, prefs.tags.includes(t), on => { prefs.tags = on ? [...prefs.tags, t] : prefs.tags.filter(x => x !== t); savePrefs(prefs); paintRows(); }))) : null;
    bar.replaceChildren(h('div.yt-bar-row', h('span.yt-bar-label', 'Order'), sorts), tagSet ? h('div.yt-bar-row', h('span.yt-bar-label', 'Tags'), tagSet) : null);
    paintRows();
  }
  function paintRows() {
    const was = focus.current && focus.current();
    const shown = feedsNow.filter(f => !prefs.tags.length || (f.channel.tags || []).some(t => prefs.tags.includes(t)));
    const onTags = kids ? null : ch => editTags(ch, feedsNow.flatMap(f => f.channel.tags || []), () => paint());
    const list = ordered(shown, prefs.sort, counts).map(f => channelRow(f, onTags)).filter(Boolean);
    body.replaceChildren(laterEl, ...(list.length ? list : [h('div.empty', icon('play'), h('h3', 'No channels with those tags'), h('p', 'Choose other tags above, or none to see every channel.'))]));
    if (svc && !svc.signedIn) body.prepend(h('p.yt-note', 'Not signed in to YouTube: videos play, but without your account (Premium, history).'));
    if (was && was.isConnected) focus.focus(was, { scroll: false });
  }
  await paint();
  return () => document.removeEventListener('yt-later-changed', onLater);
}

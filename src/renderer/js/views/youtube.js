// The YouTube tab: the trusted channels added in Settings, each a row of its
// videos, newest first. Videos from the last 30 days are marked New. Save (the
// My List button) puts a video on this tab's own Watch later list, which is kept
// apart from the movie and TV My List.
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, inWatchlist, isHidden, serviceById } from '../core/state.js';
import { registerCard, listedMark } from '../components/card.js';
import { openService } from './services.js';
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

const play = v => openService('youtube', { url: v.url });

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

function channelRow({ channel, videos, error }) {
  const list = videos.filter(v => !isHidden(v) && !v.short);
  const fresh = list.filter(v => v.isNew).length;
  const head = [
    channel.avatar ? h('img.yt-avatar', { src: channel.avatar, alt: '' }) : h('span.yt-avatar'),
    h('h3', channel.name),
    h('span.sub', error ? 'Couldn’t load videos (offline?)' : fresh ? `${fresh} new` : `${list.length} videos`)
  ];
  if (!list.length) return h('section.row.yt-row', h('div.row-head', ...head));
  return videoRow(head, list, { channel: false });
}

export async function render(el) {
  const svc = serviceById('youtube');
  const blocked = state.profile && (state.profile.blockedServices || []).includes('youtube');
  const refresh = btn('Refresh', { cls: 'ghost', icon: icon('refresh'), onClick: () => paint(true) });
  const body = h('div');
  add(el, h('header.page-head', h('h1', 'YouTube'), h('span.sub', 'Your trusted channels, newest first'), h('span.spacer'), refresh), body);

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
    body.replaceChildren(laterEl, ...feeds.map(channelRow).filter(Boolean));
    if (svc && !svc.signedIn) body.prepend(h('p.yt-note', 'Not signed in to YouTube: videos play, but without your account (Premium, history).'));
  }
  await paint();
  return () => document.removeEventListener('yt-later-changed', onLater);
}

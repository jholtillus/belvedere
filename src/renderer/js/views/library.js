import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, isAllowed, refreshLibrary } from '../core/state.js';
import { grid } from '../components/card.js';
import { segmented } from '../components/controls.js';
import { toast } from '../core/ui.js';
import * as router from '../core/router.js';

// Episodes are grouped into one entry per show.
export function libraryEntries() {
  const shows = new Map();
  const out = [];
  for (const item of state.library.items) {
    if (item.type !== 'tv') { out.push(item); continue; }
    const key = item.title.toLowerCase();
    if (!shows.has(key)) {
      const show = { id: `show-${key}`, source: 'local', type: 'tv', title: item.title, rating: item.rating, poster: item.poster || null, posterId: item.id, episodes: [], addedAt: item.addedAt };
      shows.set(key, show); out.push(show);
    }
    const show = shows.get(key);
    show.episodes.push(item);
    if (!show.poster && item.poster) { show.poster = item.poster; show.posterId = item.id; }
    show.addedAt = Math.max(show.addedAt || 0, item.addedAt || 0);
  }
  for (const s of shows.values()) {
    s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
    s.sub = `${s.episodes.length} episode${s.episodes.length === 1 ? '' : 's'}`;
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

export async function render(el, params) {
  let filter = params.filter || 'all';
  const body = h('div');
  const paint = () => {
    const items = libraryEntries().filter(i => isAllowed(i)).filter(i => filter === 'all' || i.type === filter);
    body.replaceChildren(items.length ? grid(items, { onSelect: item => router.go('details', { item }) }) : empty());
  };
  const empty = () => h('div.empty', icon('folder'),
    h('h3', state.library.folders.length ? 'Nothing here yet' : 'Add your video folders'),
    h('p', state.library.folders.length ? 'No videos match this view. Rescan after adding files to your folders.' : 'Point Belvedere at the folders that hold your movies and shows. Files named like “Title (2016).mp4” or “Show S01E02.mkv” are recognised automatically.'),
    h('div.btn-row', btn('Manage folders', { cls: 'accent', onClick: () => router.go('settings', { section: 'library' }) })));

  const rescan = async () => {
    toast('Scanning library…');
    await api.library.scan(); await refreshLibrary(); paint();
    toast(`Library updated · ${state.library.items.length} files`);
  };

  el.append(
    h('header.page-head',
      h('h1', 'Library'),
      segmented([['all', 'All'], ['movie', 'Movies'], ['tv', 'Shows']], filter, v => { filter = v; paint(); }),
      h('span.spacer'),
      btn('Rescan', { cls: 'ghost', icon: icon('refresh'), onClick: rescan }),
      btn('Folders', { cls: 'ghost', icon: icon('folder'), onClick: () => router.go('settings', { section: 'library' }) })),
    body);
  paint();
}

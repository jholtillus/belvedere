// Shared app state and parental rules used across views.
import { api } from './bridge.js';

export const MOVIE_RATINGS = ['G', 'PG', 'PG-13', 'R', 'NC-17'];
export const TV_RATINGS = ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'];

export const state = {
  profile: null,
  services: [],
  library: { folders: [], items: [] },
  progress: {},
  catalog: { hasKey: false },
  watchlist: [],
  ytLater: [],   // YouTube's Watch later, kept apart from My List
  hidden: [],
  physical: { items: [], waiting: 0, running: false, formats: ['4K UHD', 'Blu-ray', 'DVD'] }
};

// ---------- Physical media ----------
// Disc entries are grouped into titles: every season of a show on disc is one
// title, under the same id a streaming title has ("movie-603"), so My List,
// Hide from feed and the title page treat them alike. Entries without a TMDB
// match get their own id.
let shelf = new Map(); // "type-tmdbId" -> title
const FORMAT_ORDER = ['4K UHD', 'Blu-ray', 'DVD'];
export async function refreshPhysical() {
  state.physical = await api.physical.list().catch(() => state.physical);
  shelf = new Map();
  for (const t of physicalTitles()) if (t.tmdbId) shelf.set(t.id, t);
  return state.physical;
}
export function physicalTitles() {
  const groups = new Map();
  for (const e of state.physical.items) {
    const matched = e.tmdbId && e.type && (e.match === 'auto' || e.match === 'user');
    const id = matched ? `${e.type}-${e.tmdbId}` : `disc-${e.id}`;
    let t = groups.get(id);
    if (!t) {
      t = matched
        ? { id, source: 'physical', type: e.type, tmdbId: e.tmdbId, title: e.title || e.label, year: e.year, poster: e.poster, backdrop: e.backdrop, overview: e.overview, rating: e.rating, runtime: e.runtime, genreIds: e.genreIds || [], score: e.score, popularity: e.popularity, addedAt: e.addedAt, entries: [] }
        : { id, source: 'physical', type: e.typeHint || 'movie', tmdbId: null, title: e.label, year: e.yearHint, poster: null, rating: null, genreIds: [], addedAt: e.addedAt, unmatched: true, matching: /pending|failed/.test(e.match), entries: [] };
      groups.set(id, t);
    }
    t.entries.push(e);
    t.addedAt = Math.max(t.addedAt || 0, e.addedAt || 0);
  }
  for (const t of groups.values()) {
    t.formats = FORMAT_ORDER.filter(f => t.entries.some(e => e.formats.includes(f)));
    const details = t.entries.map(e => e.detail).filter(Boolean);
    t.discs = details.length ? details.join(', ') : null;
    t.sub = t.entries.length > 1 ? `${t.entries.length} sets` : (t.discs || (t.year ? String(t.year) : ''));
  }
  return [...groups.values()];
}
// The shelf copy of a title, if there is one; it takes precedence over streaming.
export function onShelf(item) {
  if (!item) return null;
  if (item.source === 'physical' && item.entries) return item;
  return item.tmdbId && item.type ? shelf.get(`${item.type}-${item.tmdbId}`) || null : null;
}

export async function refreshServices() { state.services = await api.services.list(); return state.services; }
export async function refreshLibrary() { state.library = await api.library.get(); return state.library; }
export async function refreshProgress() { state.progress = await api.progress.get(); return state.progress; }

export async function boot() {
  [state.services, state.library, state.progress, state.catalog] = await Promise.all([
    api.services.list(), api.library.get(), api.progress.get(), api.catalog.config()
  ]);
  await refreshPhysical();
}

// Per-profile list; reload after every profile switch.
export async function refreshWatchlist() {
  [state.watchlist, state.hidden, state.ytLater] = state.profile
    ? await Promise.all([api.watchlist.get().catch(() => []), api.feed.hidden().catch(() => []), api.youtube ? api.youtube.later().catch(() => []) : []])
    : [[], [], []];
  return state.watchlist;
}
// Titles this profile hid from the home page (restored in Settings → Hidden titles).
export function isHidden(item) { return state.hidden.some(i => i.id === item.id); }
export async function hideFromFeed(item) { state.hidden = await api.feed.hide(item); }
export async function unhide(ids) { state.hidden = await api.feed.unhide(ids); return state.hidden; }
// YouTube videos go on the YouTube tab's own Watch later list; everything else on My List.
export function inWatchlist(item) { return (item.source === 'youtube' ? state.ytLater : state.watchlist).some(i => i.id === item.id); }
export async function toggleWatchlist(item) {
  if (item.source === 'youtube') state.ytLater = await api.youtube.toggleLater(item);
  else state.watchlist = await api.watchlist.toggle(item);
  return inWatchlist(item);
}

export function isAllowed(item, profile = state.profile) {
  if (!profile) return true;
  // Catalog lists are filtered by rating in the query itself; details re-check the exact rating.
  if (!item.rating) return item.source === 'stream' || (item.source === 'physical' && !item.unmatched) || profile.kind !== 'kids' || profile.allowLocalUnrated;
  const scale = item.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = item.type === 'tv' ? profile.maxTvRating : profile.maxMovieRating;
  const idx = scale.indexOf(item.rating);
  if (idx === -1) return profile.kind !== 'kids';
  return idx <= scale.indexOf(limit);
}

// Services usable by the current profile: signed in and not blocked.
// When a title is on several services, the first of these is used (a disc on the
// shelf comes before all of them). Services not listed follow in their usual order.
export const SERVICE_PRIORITY = ['youtube', 'max', 'tubi', 'disney', 'netflix', 'pluto'];
const rank = id => { const i = SERVICE_PRIORITY.indexOf(id); return i === -1 ? SERVICE_PRIORITY.length : i; };

// Services usable by the current profile, in priority order.
export function activeServices() {
  const blocked = state.profile?.blockedServices || [];
  return state.services.filter(s => s.signedIn && !blocked.includes(s.id))
    .map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.id) - rank(b.s.id) || a.i - b.i).map(x => x.s);
}

export function serviceById(id) { return state.services.find(s => s.id === id); }

export function progressFor(item) { return state.progress[item.id]; }

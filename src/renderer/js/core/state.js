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
  hidden: []
};

export async function refreshServices() { state.services = await api.services.list(); return state.services; }
export async function refreshLibrary() { state.library = await api.library.get(); return state.library; }
export async function refreshProgress() { state.progress = await api.progress.get(); return state.progress; }

export async function boot() {
  [state.services, state.library, state.progress, state.catalog] = await Promise.all([
    api.services.list(), api.library.get(), api.progress.get(), api.catalog.config()
  ]);
}

// Per-profile list; reload after every profile switch.
export async function refreshWatchlist() {
  [state.watchlist, state.hidden] = state.profile
    ? await Promise.all([api.watchlist.get().catch(() => []), api.feed.hidden().catch(() => [])])
    : [[], []];
  return state.watchlist;
}
// Titles this profile hid from the home page (restored in Settings → Hidden titles).
export function isHidden(item) { return state.hidden.some(i => i.id === item.id); }
export async function hideFromFeed(item) { state.hidden = await api.feed.hide(item); }
export async function unhide(ids) { state.hidden = await api.feed.unhide(ids); return state.hidden; }
export function inWatchlist(item) { return state.watchlist.some(i => i.id === item.id); }
export async function toggleWatchlist(item) {
  state.watchlist = await api.watchlist.toggle(item);
  return inWatchlist(item);
}

export function isAllowed(item, profile = state.profile) {
  if (!profile) return true;
  // Catalog lists are filtered by rating in the query itself; details re-check the exact rating.
  if (!item.rating) return item.source === 'stream' || profile.kind !== 'kids' || profile.allowLocalUnrated;
  const scale = item.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = item.type === 'tv' ? profile.maxTvRating : profile.maxMovieRating;
  const idx = scale.indexOf(item.rating);
  if (idx === -1) return profile.kind !== 'kids';
  return idx <= scale.indexOf(limit);
}

// Services usable by the current profile: signed in and not blocked.
export function activeServices() {
  const blocked = state.profile?.blockedServices || [];
  return state.services.filter(s => s.signedIn && !blocked.includes(s.id));
}

export function serviceById(id) { return state.services.find(s => s.id === id); }

export function progressFor(item) { return state.progress[item.id]; }

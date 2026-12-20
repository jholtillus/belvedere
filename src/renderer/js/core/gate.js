// Mature-title safeguard: R, NC-17, TV-MA and unrated titles ask for the admin
// (settings) PIN before they play, on every profile. One PIN entry covers the
// title (or the whole show) for a few hours, until the profile changes or
// parental controls are locked. Local files are also enforced in the main
// process, which refuses to stream them without that permission.
import { api } from './bridge.js';
import { state } from './state.js';
import { pinPrompt } from './ui.js';

const MATURE = new Set(['R', 'NC-17', 'TV-MA', 'X']);
const KNOWN = new Set(['G', 'PG', 'PG-13', 'R', 'NC-17', 'TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA']);
const GRANT_MS = 4 * 60 * 60 * 1000;
const granted = new Map(); // key -> expiry (mirrors the main process for snappy repeat plays)

export const isMature = item => !item.rating || MATURE.has(item.rating) || !KNOWN.has(item.rating);

// The permission keys for a title: every episode of a local show, the file id
// of a local movie, or the catalog id of a streaming title.
export function gateKeys(item) {
  if (item.source === 'local' || item.path || item.episodes) {
    if (item.episodes) return item.episodes.map(e => e.id);
    if (item.type === 'tv' && item.season) {
      return state.library.items.filter(i => i.type === 'tv' && i.title.toLowerCase() === item.title.toLowerCase()).map(i => i.id);
    }
    return [item.id];
  }
  return [`tmdb:${item.type}:${item.tmdbId || item.id}`];
}

export function clearGrants() { granted.clear(); }
document.addEventListener('profile-changed', clearGrants);

const label = item => item.rating ? `rated ${item.rating}` : 'unrated';

// Resolves true when the title may play. Asks for the PIN only when needed.
export async function matureGate(item) {
  if (!isMature(item)) return true;
  const p = await api.parental.get().catch(() => null);
  if (!p || !p.hasAdminPin || p.matureGate === false) return true;
  const keys = gateKeys(item);
  if (keys.every(k => (granted.get(k) || 0) > Date.now())) return true;
  const pin = await pinPrompt({
    title: 'Settings PIN required',
    message: `${item.title} is ${label(item)}. Enter the settings PIN to play it.`,
    verify: async v => { try { await api.parental.allowMature(v, keys); return true; } catch { return false; } }
  });
  if (!pin) return false;
  const until = Date.now() + GRANT_MS;
  for (const k of keys) granted.set(k, until);
  return true;
}

// Records a permission already given by another PIN prompt (e.g. "Unlock with PIN").
export function noteGranted(item) { const until = Date.now() + GRANT_MS; for (const k of gateKeys(item)) granted.set(k, until); }

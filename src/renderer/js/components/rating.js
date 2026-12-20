// Setting the age rating of a local file, movie or show. Used by the title
// page and Settings → Library. Ratings drive both profile limits and the
// settings-PIN safeguard for R, NC-17, TV-MA and unrated titles.
import { h, btn } from '../core/dom.js';
import { api } from '../core/bridge.js';
import { refreshLibrary, MOVIE_RATINGS, TV_RATINGS } from '../core/state.js';
import { openOverlay, pinPrompt, toast } from '../core/ui.js';
import { choice } from './controls.js';

async function save(targets, value) {
  for (const t of targets) await api.library.setMeta(t.id, { rating: value, ratingSource: 'user' });
}

export function setRating(item, onDone = () => {}) {
  const scale = item.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const episodes = item.episodes || null;
  const seasons = episodes ? [...new Set(episodes.map(e => e.season))].sort((a, b) => a - b) : [];
  let value = item.rating || null;
  let scope = 'all';
  const ov = openOverlay(h('div.modal',
    h('h3', `Age rating · ${item.title}`),
    h('p', 'Used by profile limits. R, NC-17, TV-MA and unrated titles also ask for the settings PIN before playing, when that is on.'),
    choice([[null, 'Unrated'], ...scale.map(r => [r, r])], value, v => { value = v; }),
    seasons.length > 1 ? h('div', { style: { marginTop: 'var(--s-5)' } },
      h('div.section-label', { style: { marginTop: 0, marginBottom: 'var(--s-3)' } }, 'Apply to'),
      choice([['all', 'All episodes'], ...seasons.map(s => [s, `Season ${s}`])], scope, v => { scope = v; })) : null,
    h('div.btn-row', btn('Cancel', { cls: 'ghost', onClick: () => ov.close() }),
      btn('Save', { cls: 'accent', onClick: async () => {
        const targets = episodes ? episodes.filter(e => scope === 'all' || e.season === scope) : [item];
        try { await save(targets, value); }
        catch (e) {
          if (e.code !== 'ADMIN_LOCKED') return toast('Could not save the rating.', { error: true });
          // Settings are locked: ask for the PIN once, then save.
          const pin = await pinPrompt({ title: 'Settings PIN', message: 'Enter the settings PIN to change age ratings.', verify: async p => { try { await api.parental.unlock(p); return true; } catch { return false; } } });
          if (!pin) return;
          try { await save(targets, value); } catch { return toast('Could not save the rating.', { error: true }); }
        }
        for (const t of targets) t.rating = value;
        if (!episodes || scope === 'all') item.rating = value;
        await refreshLibrary();
        ov.close();
        toast(value ? `Rated ${value}` : 'Marked as unrated');
        onDone(value, scope);
      } }))));
}

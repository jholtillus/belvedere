import { h, set } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { labelCards } from '../core/labels.js';
import { state, isAllowed, isHidden, physicalTitles } from '../core/state.js';
import { grid } from '../components/card.js';
import { keyboard } from '../components/keyboard.js';
import { libraryEntries } from './library.js';
import * as router from '../core/router.js';

let lastQuery = '';

export async function render(el) {
  const field = h('input', { type: 'text', placeholder: 'Titles, shows, files', value: lastQuery, 'data-nav': '', spellcheck: false, 'aria-label': 'Search' });
  const results = h('div.search-results');
  let timer = null, seq = 0;

  const run = async () => {
    const q = field.value.trim(); lastQuery = q;
    const mine = ++seq;
    if (q.length < 2) { set(results, h('div.empty', { style: { margin: '0', maxWidth: 'none' } }, icon('search'), h('h3', 'Search everything'), h('p', 'Results include your physical media, your local library and titles on your streaming services.'))); return; }
    const local = libraryEntries().filter(i => isAllowed(i) && !isHidden(i) && i.title.toLowerCase().includes(q.toLowerCase()));
    const ql = q.toLowerCase();
    const shelf = physicalTitles().filter(t => isAllowed(t) && !isHidden(t) && (t.title.toLowerCase().includes(ql) || t.entries.some(e => e.label.toLowerCase().includes(ql))));
    const shelfIds = new Set(shelf.map(t => t.id));
    const stream = state.catalog.hasKey || isMock ? await api.catalog.search(q).catch(() => []) : [];
    if (mine !== seq) return;
    // Search has no rating filter on TMDB's side: restricted profiles check each result's rating first.
    const restricted = state.profile && (state.profile.kind === 'kids' || state.profile.maxMovieRating !== 'NC-17' || state.profile.maxTvRating !== 'TV-MA');
    const rated = restricted && stream.length ? await api.catalog.ratings(stream.slice(0, 20)).catch(() => []) : stream;
    if (mine !== seq) return;
    const allowedStream = rated.filter(i => !shelfIds.has(i.id) && !isHidden(i)).filter(i => restricted ? i.rating && isAllowed({ ...i, source: 'catalog' }) : isAllowed(i));
    const open = item => router.go('details', { item });
    set(results,
      shelf.length ? h('h3', 'Physical media') : null, shelf.length ? grid(shelf, { onSelect: open }) : null,
      local.length ? h('h3', 'In your library') : null, local.length ? grid(local, { onSelect: open }) : null,
      allowedStream.length ? h('h3', 'Streaming') : null, allowedStream.length ? grid(allowedStream, { onSelect: open }) : null,
      !shelf.length && !local.length && !allowedStream.length ? h('div.empty', { style: { margin: '0', maxWidth: 'none' } }, icon('search'), h('h3', 'No results'), h('p', `Nothing matched “${q}”.`)) : null);
    labelCards(results);
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(run, 280); };
  field.addEventListener('input', schedule);

  const onKey = v => {
    if (v === 'del') field.value = field.value.slice(0, -1);
    else if (v === 'clr') field.value = '';
    else field.value += v;
    schedule();
  };

  el.append(h('div.search-layout',
    h('aside.search-side', h('label.search-box', icon('search'), field), keyboard(onKey)),
    results));
  await run();
  // Start on the keyboard, unless coming back to a result (focus already there).
  requestAnimationFrame(() => { if (!results.contains(document.activeElement)) el.querySelector('.osk [data-nav]')?.focus(); });
}

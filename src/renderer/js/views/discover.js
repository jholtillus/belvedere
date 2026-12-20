import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { state, activeServices, isAllowed, physicalTitles, MOVIE_RATINGS, TV_RATINGS } from '../core/state.js';
import { card } from '../components/card.js';
import { segmented, chip, choice } from '../components/controls.js';
import { openFilters, defaultFilters, familyCap, activeCount, SORTS } from '../components/filters.js';
import * as input from '../core/input.js';
import * as router from '../core/router.js';

let saved = null; // filters persist while the app is open
let savedServices = null; // the signed-in services when they were saved

// Titles on the shelf that pass the same filters as the catalog, sorted the same way.
function shelfMatches(f, cap) {
  const scale = f.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const max = cap ? scale.indexOf(cap) : -1;
  const by = { 'vote_average.desc': t => t.score || 0, 'primary_release_date.desc': t => t.year || 0 }[f.sort] || (t => t.popularity || 0);
  return physicalTitles()
    .filter(t => !t.unmatched && t.type === f.type)
    .filter(t => !f.genres.length || f.genres.some(g => t.genreIds.includes(g)))
    .filter(t => (!f.yearFrom || (t.year && t.year >= f.yearFrom)) && (!f.yearTo || (t.year && t.year <= f.yearTo)))
    .filter(t => !f.minScore || (t.score || 0) >= f.minScore)
    .filter(t => !f.maxRuntime || !t.runtime || t.runtime <= f.maxRuntime)
    .filter(t => max < 0 || (scale.indexOf(t.rating) >= 0 && scale.indexOf(t.rating) <= max))
    .sort((a, b) => by(b) - by(a));
}

function profileLimit(type) {
  const p = state.profile; if (!p) return null;
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = type === 'tv' ? p.maxTvRating : p.maxMovieRating;
  return scale.indexOf(limit) === scale.length - 1 ? null : limit;
}

// Discover results don't say which service each title is on, so look that up
// afterwards and label each card, as Home does. Prefers the services chosen in
// the filter, then the profile's other services.
async function labelSources(items, cards, chosen) {
  const todo = items.map((item, i) => ({ item, el: cards[i] })).filter(x => !x.item.service && x.item.source !== 'physical');
  if (!todo.length) return;
  const found = await api.catalog.providers(todo.map(x => ({ type: x.item.type, tmdbId: x.item.tmdbId }))).catch(() => null);
  if (!found) return;
  const order = [...(chosen || []), ...activeServices().map(s => s.id)];
  for (const { item, el } of todo) {
    const on = found[`${item.type}-${item.tmdbId}`] || [];
    const pick = order.find(id => on.includes(id));
    if (!pick || !el.isConnected) continue;
    item.service = pick;
    el.querySelector('.card-sub')?.replaceWith(card(item).querySelector('.card-sub'));
  }
}

export async function render(el, params = {}) {
  if (!state.catalog.hasKey && !isMock) {
    el.append(h('h1', { style: { marginBottom: 'var(--s-6)' } }, 'Discover'), h('div.empty', icon('compass'),
      h('h3', 'Connect a catalog'),
      h('p', 'Discover uses TMDB, whose streaming availability comes from JustWatch. Add a free API key to browse and filter titles across your services.'),
      h('div.btn-row', btn('Open settings', { cls: 'accent', onClick: () => router.go('settings', { section: 'catalog' }) }))));
    return;
  }

  // Services signed in or out since the filters were saved join or leave them.
  const activeIds = activeServices().map(s => s.id);
  if (saved && savedServices !== activeIds.join()) {
    const before = (savedServices || '').split(',');
    saved = { ...saved, services: activeIds.filter(id => saved.services.includes(id) || !before.includes(id)) };
  }
  savedServices = activeIds.join();
  // "See more" on Home opens Discover with that row's filters. Applied once, so
  // coming back to Discover later keeps any changes made here.
  if (params.preset) {
    saved = { ...defaultFilters(params.preset.type), services: activeIds, ...params.preset };
    delete params.preset;
  }
  let f = saved || { ...defaultFilters('movie'), services: activeIds };
  let page = 1, totalPages = 1, genres = [];
  const results = h('div.grid', { 'data-nav-group': '' });
  const footer = h('div', { style: { display: 'flex', justifyContent: 'center', marginTop: 'var(--s-7)' } });
  const filterBtn = h('span');
  const serviceBar = h('div.chip-set', { 'data-nav-group': '', style: { marginBottom: 'var(--s-6)' } });
  const status = h('div');

  const paintChrome = () => {
    const n = activeCount(f);
    filterBtn.replaceChildren(btn('Filters', { cls: n ? 'accent' : '', icon: icon('filter'), onClick: () => openFilters(f, genres, apply) }));
    if (n) filterBtn.firstChild.append(h('span.count', { style: { background: 'var(--accent-ink)', color: 'var(--accent)' } }, n));
    const available = activeServices();
    serviceBar.replaceChildren(chip('Physical media', f.physical !== false, on => apply({ ...f, physical: on }), { color: 'var(--accent)' }), ...available.map(s => chip(s.name, f.services.includes(s.id), on => {
      f.services = on ? [...f.services, s.id] : f.services.filter(x => x !== s.id); apply(f);
    }, { color: s.color })));
  };

  const load = async (reset) => {
    if (reset) { page = 1; results.replaceChildren(); status.replaceChildren(h('div.loading', h('div.spinner'))); }
    saved = f;
    try {
      const cap = f.certificationLte || profileLimit(f.type) || null;
      const withShelf = f.physical !== false;
      // Discs come first, on the first page; the same titles are left out of the streaming results.
      const shelf = withShelf && page === 1 ? shelfMatches(f, cap) : [];
      const onShelfIds = new Set(withShelf ? physicalTitles().filter(t => t.tmdbId).map(t => t.id) : []);
      const res = f.services.length ? await api.catalog.discover({ ...f, page, certificationLte: cap }) : { results: [], totalPages: 1, page: 1 };
      totalPages = res.totalPages; page = res.page || page; // the catalog may have read ahead
      const tag = f.services.length === 1 ? f.services[0] : null;
      const streamed = res.results.filter(r => !onShelfIds.has(r.id)).map(r => ({ ...r, service: r.service || tag }));
      const items = [...shelf, ...streamed].filter(i => isAllowed(i));
      status.replaceChildren();
      if (reset && !items.length) status.replaceChildren(h('div.empty', icon('filter'), h('h3', 'No matches'), h('p', 'Try fewer filters, or include more services or your physical media.'), h('div.btn-row', btn('Reset filters', { cls: 'accent', onClick: () => apply(defaultFilters(f.type)) }))));
      const cards = items.map(i => card(i, { onSelect: open }));
      const first = cards[0] || null;
      results.append(...cards);
      labelSources(items, cards, f.services);
      footer.replaceChildren(page < totalPages ? btn('Load more', { onClick: () => { page++; params.pages = page; load(false).then(() => first && first.focus()); } }) : '');
    } catch (e) {
      status.replaceChildren(h('div.empty', icon('info'), h('h3', 'Catalog unavailable'), h('p', String(e.message || e))));
    }
  };

  const apply = next => { f = next; params.pages = 1; paintChrome(); load(true); };
  const open = item => router.go('details', { item });
  genres = await api.catalog.genres(f.type).catch(() => []);

  el.append(
    h('header.page-head',
      h('h1', 'Discover'),
      segmented([['movie', 'Movies'], ['tv', 'Shows']], f.type, type => {
        saved = { ...f, type, genres: [], maxRuntime: null, certificationLte: familyCap(type) };
        router.reload();
      }),
      h('span.spacer'),
      choice(SORTS.filter(([v]) => f.type === 'movie' || v !== 'revenue.desc'), f.sort, sort => apply({ ...f, sort })),
      filterBtn),
    serviceBar, status, results, footer);
  paintChrome();
  await load(true);
  // Coming back to Discover: load as many pages as were showing, so the list is where it was.
  while (params.pages && page < params.pages && page < totalPages) { page++; await load(false); }

  // Remote "menu" opens filters on this screen.
  return input.pushHandler(action => {
    if (action === 'menu' && !document.querySelector('[data-nav-scope]')) { openFilters(f, genres, apply); return true; }
    return false;
  });
}

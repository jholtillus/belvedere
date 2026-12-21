import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { state, activeServices, isAllowed, isHidden, physicalTitles, MOVIE_RATINGS, TV_RATINGS } from '../core/state.js';
import { card } from '../components/card.js';
import { segmented, chip, choice } from '../components/controls.js';
import { openFilters, defaultFilters, familyCap, activeCount, SORTS } from '../components/filters.js';
import * as input from '../core/input.js';
import * as router from '../core/router.js';
import * as focus from '../core/focus.js';

let saved = null; // filters persist while the app is open
let savedServices = null; // the signed-in services when they were saved

// ---------- Mixing physical media into the results ----------
// Discs take the same sort as the catalog and are merged into each page at
// their place in that order, so neither source crowds out the other.
const SORTS_OK = new Set(SORTS.map(([v]) => v));
const keyFor = sort => /^vote_average/.test(sort) ? i => i.score ?? null : /release_date/.test(sort) ? i => i.year ?? null : null;
const descending = sort => !/\.asc$/.test(sort);
// a before b in this order? Titles without a value go last.
function earlier(sort) {
  const key = keyFor(sort), desc = descending(sort);
  return (a, b) => {
    const ka = key(a), kb = key(b);
    if (ka == null) return false;
    if (kb == null) return true;
    return desc ? ka > kb : ka < kb;
  };
}
function seeded(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffled(list, seed) {
  const rand = seeded(seed), out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
const SHELF_PAGE = 40; // discs per page when no streaming service is selected

// Titles on the shelf that pass the same filters as the catalog, in the chosen order.
function shelfMatches(f, cap) {
  const scale = f.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const max = cap ? scale.indexOf(cap) : -1;
  const list = physicalTitles()
    .filter(t => !t.unmatched && t.type === f.type)
    .filter(t => !f.genres.length || f.genres.some(g => t.genreIds.includes(g)))
    .filter(t => (!f.yearFrom || (t.year && t.year >= f.yearFrom)) && (!f.yearTo || (t.year && t.year <= f.yearTo)))
    .filter(t => !f.minScore || (t.score || 0) >= f.minScore)
    .filter(t => !f.maxRuntime || !t.runtime || t.runtime <= f.maxRuntime)
    .filter(t => max < 0 || (scale.indexOf(t.rating) >= 0 && scale.indexOf(t.rating) <= max));
  if (f.sort === 'random') return shuffled(list, f.seed || 1);
  const before = earlier(f.sort);
  return list.sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
}

// The discs that belong on this page of results, merged in order.
function mergePage(streamed, queue, f, { lastPage, pageNo }) {
  if (!queue.length) return streamed;
  if (!streamed.length) return queue.splice(0, lastPage ? queue.length : SHELF_PAGE);
  if (f.sort === 'random') {
    // Spread the shuffled discs evenly over the pages, at random places within each.
    const take = lastPage ? queue.length : Math.ceil(queue.length / Math.max(1, f.pagesLeft));
    const out = [...streamed], rand = seeded((f.seed || 1) * 97 + pageNo);
    for (const t of queue.splice(0, take)) out.splice(Math.floor(rand() * (out.length + 1)), 0, t);
    return out;
  }
  const before = earlier(f.sort);
  const last = streamed[streamed.length - 1];
  // Discs that sort before the end of this page (all that remain, on the last page).
  let n = 0;
  while (n < queue.length && (lastPage || !before(last, queue[n]))) n++;
  const mine = queue.splice(0, n), out = [];
  let i = 0, j = 0;
  while (i < streamed.length || j < mine.length) {
    if (j >= mine.length || (i < streamed.length && !before(mine[j], streamed[i]))) out.push(streamed[i++]);
    else out.push(mine[j++]);
  }
  return out;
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
  if (!SORTS_OK.has(f.sort)) f = { ...f, sort: 'vote_average.desc' }; // e.g. Popular from Home's rows
  if (f.sort === 'random' && !f.seed) f = { ...f, seed: Math.floor(Math.random() * 2 ** 31) };
  let shelfQueue = [];
  let page = 1, totalPages = 1, genres = [];
  const results = h('div.grid', { 'data-nav-group': '' });
  const footer = h('div', { style: { display: 'flex', justifyContent: 'center', marginTop: 'var(--s-7)' } });
  const filterBtn = h('span');
  const serviceBar = h('div.chip-set', { 'data-nav-group': '', style: { marginBottom: 'var(--s-6)' } });
  const status = h('div');

  const paintChrome = () => {
    // Redrawing the chips and the Filters button keeps the selection where it was.
    const was = document.activeElement;
    const chipAt = serviceBar.contains(was) ? [...serviceBar.children].indexOf(was) : -1;
    const onFilters = filterBtn.contains(was);
    const n = activeCount(f);
    filterBtn.replaceChildren(btn('Filters', { cls: n ? 'accent' : '', icon: icon('filter'), onClick: () => openFilters(f, genres, apply) }));
    if (n) filterBtn.firstChild.append(h('span.count', { style: { background: 'var(--accent-ink)', color: 'var(--accent)' } }, n));
    const available = activeServices();
    serviceBar.replaceChildren(chip('Physical media', f.physical !== false, on => apply({ ...f, physical: on }), { color: 'var(--accent)' }), ...available.map(s => chip(s.name, f.services.includes(s.id), on => {
      f.services = on ? [...f.services, s.id] : f.services.filter(x => x !== s.id); apply(f);
    }, { color: s.color })));
    if (chipAt >= 0 && serviceBar.children[chipAt]) focus.focus(serviceBar.children[chipAt], { scroll: false });
    else if (onFilters && filterBtn.firstChild) focus.focus(filterBtn.firstChild, { scroll: false });
  };

  const load = async (reset) => {
    if (reset) { page = 1; results.replaceChildren(); status.replaceChildren(h('div.loading', h('div.spinner'))); }
    saved = f;
    try {
      const cap = f.certificationLte || profileLimit(f.type) || null;
      const withShelf = f.physical !== false;
      if (reset) shelfQueue = withShelf ? shelfMatches(f, cap) : [];
      // A title on the shelf appears once, as the disc.
      const onShelfIds = new Set(withShelf ? physicalTitles().filter(t => t.tmdbId).map(t => t.id) : []);
      const res = f.services.length ? await api.catalog.discover({ ...f, page, certificationLte: cap }) : null;
      const shelfOnly = !res;
      if (res) { totalPages = Math.max(1, res.totalPages || 1); page = res.page || page; } // the catalog may have read ahead
      const tag = f.services.length === 1 ? f.services[0] : null;
      const streamed = (res ? res.results : []).filter(r => !onShelfIds.has(r.id)).map(r => ({ ...r, service: r.service || tag }));
      const items = mergePage(streamed, shelfQueue, { ...f, pagesLeft: totalPages - page + 1 }, { lastPage: !shelfOnly && page >= totalPages, pageNo: page })
        .filter(i => isAllowed(i) && !isHidden(i));
      if (shelfOnly) totalPages = page + (shelfQueue.length ? 1 : 0); // discs only: 40 a page
      status.replaceChildren();
      if (reset && !items.length) status.replaceChildren(h('div.empty', icon('filter'), h('h3', 'No matches'), h('p', 'Try fewer filters, or include more services or your physical media.'), h('div.btn-row', btn('Reset filters', { cls: 'accent', onClick: () => apply(defaultFilters(f.type)) }))));
      const cards = items.map(i => card(i, { onSelect: open }));
      results.append(...cards);
      labelSources(items, cards, f.services);
      // Load more moves the selection to the first new title, just below where you were.
      footer.replaceChildren(page < totalPages ? btn('Load more', { onClick: () => { page++; params.pages = page; load(false).then(added => added && focus.focus(added)); } }) : '');
      return cards[0] || null;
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
      h('span.sort-label', 'Sort'),
      // Choosing Random again shuffles again.
      choice(SORTS, f.sort, sort => apply({ ...f, sort, seed: sort === 'random' ? Math.floor(Math.random() * 2 ** 31) : f.seed })),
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

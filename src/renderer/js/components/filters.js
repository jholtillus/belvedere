// JustWatch-style filter drawer: services, price type, genres, year, score, runtime, age rating.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { openOverlay } from '../core/ui.js';
import { chip, choice, stepper } from './controls.js';
import { state, MOVIE_RATINGS, TV_RATINGS } from '../core/state.js';

// Default price types: what a signed-in or free service includes at no extra cost.
const INCLUDED = ['subscription', 'free', 'ads'];

const THIS_YEAR = new Date().getFullYear();
// Five-year steps from 1950 to the current five-year block.
const YEARS = Array.from({ length: Math.floor((THIS_YEAR - 1950) / 5) + 1 }, (_, i) => 1950 + i * 5);
export const PRICE = [['subscription', 'Subscription'], ['free', 'Free'], ['ads', 'Free with ads']];
// Rentals and purchases cost extra, so they are off by default and kept behind their own menu.
export const PAID = [['rent', 'Rent'], ['buy', 'Buy']];
// Discover's sort orders. Random reshuffles each time it is chosen.
export const SORTS = [['vote_average.desc', 'Highest rated'], ['vote_average.asc', 'Lowest rated'], ['primary_release_date.desc', 'Newest'], ['primary_release_date.asc', 'Oldest'], ['random', 'Randomize']];

// Discover starts family-friendly: movies up to PG-13 and shows up to TV-14,
// until "Any" is chosen under Age rating. A profile with a stricter limit keeps it.
const FAMILY_CAP = { movie: 'PG-13', tv: 'TV-14' };
export function familyCap(type) {
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const cap = FAMILY_CAP[type === 'tv' ? 'tv' : 'movie'];
  const limit = state.profile ? (type === 'tv' ? state.profile.maxTvRating : state.profile.maxMovieRating) : null;
  return limit && scale.indexOf(limit) >= 0 && scale.indexOf(limit) <= scale.indexOf(cap) ? null : cap;
}

export function defaultFilters(type = 'movie') {
  return { type, physical: true, services: [], monetization: [...INCLUDED], genres: [], genreMatch: 'any', yearFrom: null, yearTo: null, minScore: 0, maxRuntime: null, certificationLte: familyCap(type), sort: 'vote_average.desc' };
}

export function activeCount(f) {
  return (f.genres.length ? 1 : 0) + (f.yearFrom || f.yearTo ? 1 : 0) + (f.minScore ? 1 : 0) + (f.maxRuntime ? 1 : 0) + (f.certificationLte ? 1 : 0) + (f.monetization.slice().sort().join() !== INCLUDED.slice().sort().join() ? 1 : 0);
}

export function openFilters(current, genres, onApply) {
  const f = structuredClone(current);
  const ratingScale = f.type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = state.profile ? (f.type === 'tv' ? state.profile.maxTvRating : state.profile.maxMovieRating) : null;
  const allowed = limit ? ratingScale.slice(0, ratingScale.indexOf(limit) + 1) : ratingScale;
  const toggleIn = (arr, val, on) => on ? [...new Set([...arr, val])] : arr.filter(v => v !== val);

  const svcList = state.services.filter(s => !(state.profile?.blockedServices || []).includes(s.id));
  const section = (title, ...body) => h('section.filter-section', h('h4', title), ...body);

  const paidChips = h('div.chip-set.paid-chips', { 'data-nav-group': '' }, PAID.map(([v, l]) => chip(l, f.monetization.includes(v), on => { f.monetization = toggleIn(f.monetization, v, on); })));
  let paidOpen = PAID.some(([v]) => f.monetization.includes(v));
  const paidToggle = btn('', { cls: 'ghost sm paid-toggle', onClick: () => { paidOpen = !paidOpen; paintPaid(); } });
  const paidMenu = h('div.paid-menu', h('div', { 'data-nav-group': '' }, paidToggle), paidChips);
  const paintPaid = () => {
    paidToggle.replaceChildren(icon(paidOpen ? 'minus' : 'plus'), paidOpen ? 'Hide rent and buy' : 'Rent or buy');
    paidChips.hidden = !paidOpen;
  };
  paintPaid();

  const body = h('div.drawer-body',
    section('Services',
      h('div.chip-set', { 'data-nav-group': '' },
        chip('Physical media', f.physical !== false, on => { f.physical = on; }, { color: 'var(--accent)' }),
        svcList.map(s => chip(s.name, f.services.includes(s.id), on => { f.services = toggleIn(f.services, s.id, on); }, { color: s.color })))),
    section('Price',
      h('div.chip-set', { 'data-nav-group': '' }, PRICE.map(([v, l]) => chip(l, f.monetization.includes(v), on => { f.monetization = toggleIn(f.monetization, v, on); }))),
      paidMenu),
    // Anything from: a title in any of the chosen genres. Only matches: in every one of them.
    section('Genres',
      h('div.genre-match', choice([['any', 'Anything from'], ['all', 'Only matches']], f.genreMatch === 'all' ? 'all' : 'any', v => { f.genreMatch = v; })),
      h('div.chip-set', { 'data-nav-group': '' }, genres.map(g => chip(g.name, f.genres.includes(g.id), on => { f.genres = toggleIn(f.genres, g.id, on); })))),
    section('Release year',
      h('div.filter-range', h('span', 'From'), stepper({ values: [null, ...YEARS], value: f.yearFrom, format: v => v || 'Any', onChange: v => { f.yearFrom = v; } })),
      h('div.filter-range', h('span', 'To'), stepper({ values: [...YEARS, null], value: f.yearTo, format: v => v || 'Now', onChange: v => { f.yearTo = v; } }))),
    section('Minimum score',
      h('div.filter-range', h('span', 'TMDB score'), stepper({ values: [0, 5, 6, 6.5, 7, 7.5, 8, 8.5, 9], value: f.minScore, format: v => v ? `${v.toFixed(1)}+` : 'Any', onChange: v => { f.minScore = v; } }))),
    f.type === 'movie' ? section('Runtime',
      choice([[null, 'Any'], [90, 'Under 90 min'], [120, 'Under 2 hrs'], [150, 'Under 2.5 hrs']], f.maxRuntime, v => { f.maxRuntime = v; })) : null,
    section('Age rating',
      choice([[null, limit && limit !== ratingScale[ratingScale.length - 1] ? `Profile limit (${limit})` : 'Any'], ...allowed.filter(r => r !== limit).map(r => [r, `Up to ${r}`])], f.certificationLte, v => { f.certificationLte = v; }))
  );

  const ov = openOverlay(h('aside.drawer',
    h('header.drawer-head', h('h3', 'Filters'), btn('', { cls: 'icon ghost', icon: icon('x'), onClick: () => ov.close(), attrs: { 'aria-label': 'Close' } })),
    body,
    h('footer.drawer-foot',
      btn('Reset', { cls: 'ghost', onClick: () => { ov.close(); onApply(defaultFilters(f.type)); } }),
      btn('Show results', { cls: 'accent', onClick: () => { ov.close(); onApply(f); } }))
  ), { drawer: true });
  body.querySelector('[data-nav]')?.setAttribute('data-nav-autofocus', '');
}

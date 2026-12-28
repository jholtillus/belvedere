import { h, btn, hueFor, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { labelCards } from '../core/labels.js';
import { state, activeServices, isAllowed, isHidden, MOVIE_RATINGS, TV_RATINGS } from '../core/state.js';
import { row } from '../components/card.js';
import { defaultFilters, familyCap } from '../components/filters.js';
import { libraryEntries } from './library.js';
import * as router from '../core/router.js';

const open = item => router.go('details', { item });

function heroContent(item, kicker) {
  const meta = [item.year, item.type === 'tv' ? 'Series' : 'Movie', item.score ? `★ ${item.score}` : null].filter(Boolean);
  return [
    h('span.hero-kicker', item.source === 'local' ? 'From Media' : kicker),
    h('h1', item.title),
    h('div.meta-line', meta.flatMap((m, i) => i ? [h('span.sep'), h('span', m)] : [h('span', m)])),
    item.overview ? h('p', item.overview) : null,
    h('div.btn-row', { 'data-nav-group': '' },
      btn(item.source === 'local' ? 'Play' : 'Watch', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => item.source === 'local' ? router.go('player', { item: item.episodes ? item.episodes[0] : item }) : open(item) }),
      btn('Details', { cls: 'lg', icon: icon('info'), onClick: () => open(item) }))
  ].filter(Boolean);
}
const heroBg = item => item.backdrop
  ? { backgroundImage: `url("${item.backdrop}")` }
  : { background: `radial-gradient(120% 120% at 80% 10%, hsl(${200 + (hueFor(item.title) % 30)} 32% 24%), var(--bg) 70%)` };

// The banner at the top of Home. It moves through new titles on your services and
// titles on My List every few seconds, fading between them. It holds still while
// one of its buttons is selected, so Watch always opens the title on show.
const HERO_MS = 9000;
function hero(slides) {
  let i = 0;
  const bgs = [h('div.hero-bg', { style: heroBg(slides[0].item) }), h('div.hero-bg', { style: { opacity: 0 } })];
  const body = h('div.hero-body', heroContent(slides[0].item, slides[0].kicker));
  const dots = slides.length > 1 ? h('div.hero-dots', { 'aria-hidden': 'true' }, slides.map((_, k) => h('span', { class: k ? '' : 'is-on' }))) : null;
  const el = h('section.hero', { 'data-scroll-top': '' }, ...bgs, body, dots);
  if (slides.length < 2) return el;
  let front = 0;
  const show = k => {
    i = (k + slides.length) % slides.length;
    const { item, kicker } = slides[i];
    const back = 1 - front;
    Object.assign(bgs[back].style, { backgroundImage: '', background: '' }, heroBg(item));
    bgs[back].style.opacity = 1; bgs[front].style.opacity = 0; front = back;
    body.classList.add('is-changing');
    setTimeout(() => {
      if (!el.isConnected) return;
      const had = body.contains(document.activeElement);
      body.replaceChildren(...heroContent(item, kicker));
      if (had) body.querySelector('[data-nav]')?.focus({ preventScroll: true });
      body.classList.remove('is-changing');
    }, 350);
    [...dots.children].forEach((d, n) => d.classList.toggle('is-on', n === i));
  };
  const timer = setInterval(() => {
    if (!el.isConnected) { clearInterval(timer); return; }
    if (body.contains(document.activeElement) || document.hidden || !document.hasFocus()) return; // holding still while chosen, or behind a service or game
    show(i + 1);
  }, HERO_MS);
  return el;
}

function keyNotice() {
  return h('section.panel', { style: { marginTop: 'var(--s-7)' } },
    h('div.panel-head',
      h('div', h('h3', 'See what’s on your services'), h('p', 'Add a free TMDB API key to load titles, artwork and availability for the services you are signed in to.')),
      btn('Add key', { cls: 'accent', onClick: () => router.go('settings', { section: 'catalog' }) })));
}

// Genre rows: the best-rated titles on your services, a few genres at a time.
// Which genres appear moves on by three each time Belvedere starts.
const MOVIE_GENRES = [[28, 'action'], [35, 'comedy'], [18, 'drama'], [16, 'animated'], [878, 'science fiction'], [80, 'crime'], [10751, 'family'],
  [53, 'thriller'], [12, 'adventure'], [99, 'documentary'], [14, 'fantasy'], [10749, 'romance'], [9648, 'mystery'], [36, 'history'], [10752, 'war'], [37, 'western'], [10402, 'music']];
const TV_GENRES = [[18, 'drama'], [35, 'comedy'], [10759, 'action & adventure'], [80, 'crime'], [16, 'animated'], [10765, 'sci-fi & fantasy'],
  [99, 'documentary'], [10751, 'family'], [9648, 'mystery'], [10762, 'kids'], [10768, 'war & politics'], [37, 'western']];
const PER_BOOT = 3;
const ROW_SIZE = 12;
const pick = (list, boot) => Array.from({ length: PER_BOOT }, (_, i) => list[(boot * PER_BOOT + i) % list.length]);

function profileLimit(type) {
  const p = state.profile; if (!p) return null;
  const scale = type === 'tv' ? TV_RATINGS : MOVIE_RATINGS;
  const limit = type === 'tv' ? p.maxTvRating : p.maxMovieRating;
  return scale.indexOf(limit) === scale.length - 1 ? null : limit;
}

const shown = items => items.filter(i => isAllowed(i) && !isHidden(i));

// Where the New row starts, chosen at random once per start of Belvedere.
const NEW_START = Math.random();
const rotated = (list, at) => { const n = Math.floor(at * Math.min(list.length, ROW_SIZE)); return [...list.slice(n), ...list.slice(0, n)]; };

export async function render(el) {
  const services = activeServices();
  const ids = services.map(s => s.id);
  const local = libraryEntries().filter(i => isAllowed(i));
  const canBrowse = (state.catalog.hasKey || !window.belvedere) && ids.length > 0;
  const boot = await api.feed.boot().catch(() => 0);
  const year = new Date().getFullYear();

  // The filters behind each row; "See more" opens Discover with exactly these.
  const filtersFor = (type, extra) => ({ ...defaultFilters(type), services: ids, ...extra });
  const fetchRow = f => api.catalog.discover({ ...f, page: 1, certificationLte: f.certificationLte || profileLimit(f.type) })
    .then(r => r.results).catch(() => []);

  const genreRows = [];
  if (canBrowse) {
    const movies = pick(MOVIE_GENRES, boot), shows = pick(TV_GENRES, boot);
    for (let i = 0; i < PER_BOOT; i++) {
      genreRows.push({ type: 'movie', genre: movies[i] }, { type: 'tv', genre: shows[i] });
    }
  }
  // Newest first (already out), with at least 10 votes on TMDB.
  const newFilters = { movie: filtersFor('movie', { yearFrom: year - 1, sort: 'primary_release_date.desc', fresh: true, minVotes: 10 }), tv: filtersFor('tv', { yearFrom: year - 1, sort: 'primary_release_date.desc', fresh: true, minVotes: 10 }) };

  const [newMovies, newShows, genreItems, mine] = await Promise.all([
    canBrowse ? fetchRow(newFilters.movie) : [],
    canBrowse ? fetchRow(newFilters.tv) : [],
    Promise.all(genreRows.map(g => fetchRow(filtersFor(g.type, { genres: [g.genre[0]], sort: 'vote_average.desc' })))),
    api.history.mine().catch(() => [])
  ]);

  // New to your services: this year's and last year's releases, movies and shows in turn.
  const fresh = [];
  for (let i = 0; i < Math.max(newMovies.length, newShows.length); i++) fresh.push(newMovies[i], newShows[i]);
  // A different title first at each start of Belvedere (the same while it runs).
  const newItems = rotated(shown(fresh.filter(Boolean)), NEW_START);

  // Recently watched, from this profile's own history: each title once, newest first.
  const seen = new Set();
  const byId = new Map([...libraryEntries(), ...state.library.items].map(i => [i.id, i]));
  const recentlyWatched = [];
  for (const e of mine) {
    let item = null;
    if (e.source === 'local') {
      const it = byId.get(e.itemId);
      item = it && it.type === 'tv' ? (libraryEntries().find(x => x.episodes && x.episodes.some(ep => ep.id === it.id)) || it) : it;
    } else if (e.tmdbId) {
      item = { id: `${e.type}-${e.tmdbId}`, source: 'stream', type: e.type, tmdbId: e.tmdbId, title: e.title, year: e.year, poster: e.poster, service: e.service, serviceFixed: Boolean(e.service) };
    }
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    recentlyWatched.push(item);
  }

  const episodes = state.library.items.filter(i => i.type === 'tv' && isAllowed(i));
  const continueWatching = shown([...local, ...episodes]
    .filter(i => !i.episodes && state.progress[i.id] && state.progress[i.id].position > 30 && !state.progress[i.id].watched)
    .sort((a, b) => state.progress[b.id].updatedAt - state.progress[a.id].updatedAt));
  const recentFiles = shown([...local.filter(i => !i.offline)].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))).slice(0, 20);
  // The banner: new titles on your services and titles saved to My List, in turn.
  const NEW_KICKER = 'New on your services', SAVED_KICKER = 'From your saved titles';
  const freshSlides = newItems.filter(t => t.backdrop).slice(0, 6).map(item => ({ item, kicker: NEW_KICKER }));
  const savedSlides = shown(state.watchlist).filter(t => t.backdrop).slice(0, 6).map(item => ({ item, kicker: SAVED_KICKER }));
  const slides = [];
  for (let k = 0; k < Math.max(freshSlides.length, savedSlides.length); k++) slides.push(freshSlides[k], savedSlides[k]);
  const fallback = genreItems.flat().find(t => t.backdrop && isAllowed(t) && !isHidden(t)) || continueWatching[0] || local[0];
  const heroSlides = slides.filter(Boolean).length ? slides.filter(Boolean) : fallback ? [{ item: fallback, kicker: NEW_KICKER }] : [];

  const discover = (type, extra) => () => router.go('discover', { preset: { type, ...extra } });
  const label = g => g.type === 'tv' ? `Top rated ${g.genre[1]} shows` : `Top rated ${g.genre[1]} movies`;

  // Name each card after a service the title is really on, a row at a time.
  queueMicrotask(async () => { for (const r of el.querySelectorAll('section.row')) { if (!el.isConnected) return; await labelCards(r); } });
  add(el,
    heroSlides.length ? hero(heroSlides) : null,
    !state.catalog.hasKey && window.belvedere ? keyNotice() : null,
    row('Continue watching', continueWatching, { onSelect: i => router.go('player', { item: i }) }),
    row('New to your services', newItems.slice(0, ROW_SIZE), { onSelect: open, more: discover('movie', { yearFrom: year - 1, sort: 'primary_release_date.desc', minVotes: 10 }) }),
    row('Recently watched', shown(recentlyWatched).slice(0, 20), { onSelect: open }),
    row('My List', shown(state.watchlist), { sub: `${state.watchlist.length} saved`, onSelect: open }),
    ...genreRows.map((g, i) => row(label(g), shown(genreItems[i]).slice(0, ROW_SIZE), {
      onSelect: open, more: discover(g.type, { genres: [g.genre[0]], sort: 'vote_average.desc' })
    })),
    row('Recently added to Media', recentFiles, { sub: `${local.length} titles`, onSelect: open })
  );
}

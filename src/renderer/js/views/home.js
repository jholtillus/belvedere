import { h, btn, hueFor, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, activeServices, isAllowed } from '../core/state.js';
import { row } from '../components/card.js';
import { libraryEntries } from './library.js';
import * as router from '../core/router.js';

const open = item => router.go('details', { item });

function hero(item) {
  const bg = item.backdrop
    ? { backgroundImage: `url("${item.backdrop}")` }
    : { background: `radial-gradient(120% 120% at 80% 10%, hsl(${200 + (hueFor(item.title) % 30)} 32% 24%), var(--bg) 70%)` };
  const meta = [item.year, item.type === 'tv' ? 'Series' : 'Movie', item.score ? `★ ${item.score}` : null].filter(Boolean);
  return h('section.hero', { 'data-scroll-top': '' },
    h('div.hero-bg', { style: bg }),
    h('div.hero-body',
      h('span.hero-kicker', item.source === 'local' ? 'From your library' : 'Featured this week'),
      h('h1', item.title),
      h('div.meta-line', meta.flatMap((m, i) => i ? [h('span.sep'), h('span', m)] : [h('span', m)])),
      item.overview ? h('p', item.overview) : null,
      h('div.btn-row',
        btn(item.source === 'local' ? 'Play' : 'Watch', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => item.source === 'local' ? router.go('player', { item: item.episodes ? item.episodes[0] : item }) : open(item) }),
        btn('Details', { cls: 'lg', icon: icon('info'), onClick: () => open(item) }))));
}

function keyNotice() {
  return h('section.panel', { style: { marginTop: 'var(--s-7)' } },
    h('div.panel-head',
      h('div', h('h3', 'See what’s on your services'), h('p', 'Add a free TMDB API key to load titles, artwork and availability for the services you are signed in to.')),
      btn('Add key', { cls: 'accent', onClick: () => router.go('settings', { section: 'catalog' }) })));
}

export async function render(el) {
  const services = activeServices();
  const local = libraryEntries().filter(i => isAllowed(i));
  const limit = state.profile && state.profile.kind === 'kids' ? state.profile.maxMovieRating : null;

  const [trending, perService] = await Promise.all([
    state.catalog.hasKey || !window.belvedere ? api.catalog.trending('all').catch(() => []) : [],
    // Paid services first; free ones (Tubi, Pluto TV) list their titles as free or with ads.
    Promise.all([...services].sort((a, b) => (a.free ? 1 : 0) - (b.free ? 1 : 0)).slice(0, 6).map(s =>
      api.catalog.discover({ type: 'movie', services: [s.id], monetization: s.free ? ['free', 'ads'] : ['subscription'], certificationLte: limit })
        .then(r => ({ service: s, items: r.results.map(x => ({ ...x, service: x.service || s.id })) }))
        .catch(() => ({ service: s, items: [] }))))
  ]);

  const episodes = state.library.items.filter(i => i.type === 'tv' && isAllowed(i));
  const continueWatching = [...local, ...episodes]
    .filter(i => !i.episodes && state.progress[i.id] && state.progress[i.id].position > 30 && !state.progress[i.id].watched)
    .sort((a, b) => state.progress[b.id].updatedAt - state.progress[a.id].updatedAt);
  const recent = [...local.filter(i => !i.offline)].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 20);
  const safeTrending = limit ? [] : trending.filter(i => isAllowed(i)); // trending has no rating filter
  const featured = safeTrending.find(t => t.backdrop) || perService.flatMap(p => p.items).find(t => t.backdrop) || perService[0]?.items[0] || continueWatching[0] || local[0];

  add(el,
    featured ? hero(featured) : null,
    !state.catalog.hasKey && window.belvedere ? keyNotice() : null,
    row('Continue watching', continueWatching, { onSelect: i => router.go('player', { item: i }) }),
    row('My List', state.watchlist.filter(i => isAllowed(i)), { sub: `${state.watchlist.length} saved`, onSelect: open }),
    ...perService.map(({ service, items }) => row(`Popular on ${service.name}`, items.filter(i => isAllowed(i)), { onSelect: open })),
    row('Trending this week', safeTrending, { onSelect: open }),
    row('Recently added to your library', recent, { sub: `${local.length} titles`, onSelect: open })
  );
}

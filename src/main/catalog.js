'use strict';
// Catalog metadata from TMDB. Its watch-provider data is supplied by JustWatch,
// which gives the same "where to watch" and filter dimensions JustWatch offers.
const store = require('./store');
const services = require('./services');
const parental = require('./parental');

const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const cache = new Map();

function cfg() { return store.get('catalog'); }

async function tmdb(pathname, params = {}) {
  const { tmdbApiKey, language } = cfg();
  if (!tmdbApiKey) { const e = new Error('TMDB_KEY_MISSING'); e.code = 'TMDB_KEY_MISSING'; throw e; }
  const url = new URL(API + pathname);
  const isBearer = tmdbApiKey.length > 40; // v4 read token vs v3 key
  if (!isBearer) url.searchParams.set('api_key', tmdbApiKey);
  url.searchParams.set('language', language);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  const key = url.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const get = () => fetch(url, { headers: isBearer ? { Authorization: `Bearer ${tmdbApiKey}` } : {} });
  let res = await get();
  if (res.status === 429) { await new Promise(r => setTimeout(r, 2000)); res = await get(); } // rate limited: wait once
  if (res.status === 401) { const e = new Error('TMDB_KEY_INVALID'); e.code = 'TMDB_KEY_INVALID'; throw e; }
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  const data = await res.json();
  cache.set(key, { at: Date.now(), data });
  // Belvedere runs for days: answers older than ten minutes go, and the oldest
  // beyond 400.
  if (cache.size > 400) {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.at >= 10 * 60 * 1000) cache.delete(k);
    while (cache.size > 400) cache.delete(cache.keys().next().value);
  }
  return data;
}

function normalize(r, type) {
  const t = r.media_type || type;
  return {
    id: `${t}-${r.id}`, tmdbId: r.id, source: 'stream', type: t,
    title: r.title || r.name,
    year: Number((r.release_date || r.first_air_date || '').slice(0, 4)) || null,
    overview: r.overview,
    score: r.vote_average ? Math.round(r.vote_average * 10) / 10 : null,
    poster: r.poster_path ? IMG + 'w342' + r.poster_path : null,
    backdrop: r.backdrop_path ? IMG + 'w1280' + r.backdrop_path : null,
    genreIds: r.genre_ids || (r.genres || []).map(g => g.id),
    popularity: r.popularity || null
  };
}

// Sort orders offered in Discover, as TMDB sort keys ("random" is ours).
function sortFor(sort, type) {
  const s = sort && sort !== 'random' ? sort : 'popularity.desc';
  return type === 'tv' ? s.replace('primary_release_date', 'first_air_date').replace('revenue.desc', 'popularity.desc') : s;
}

// Repeatable shuffle (mulberry32), so the same seed gives the same order.
function shuffle(list, seed) {
  let a = seed >>> 0;
  const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

// A kids profile sees family and children's titles only: these genres, and none of the excluded ones.
const KIDS_GENRES = { movie: [10751, 16], tv: [10762, 10751, 16] };
const NOT_FOR_KIDS = { movie: [27, 53, 80, 10752], tv: [80, 10764, 10767, 10768] }; // horror, thriller, crime, war / crime, reality, talk, politics
const kidsFit = (item, type) => {
  const ids = item.genreIds || [];
  return ids.some(g => KIDS_GENRES[type].includes(g)) && !ids.some(g => NOT_FOR_KIDS[type].includes(g));
};

// The ratings up to a cap, as TMDB's "any of" list. TMDB's own "up to" filter
// also lets in NR (not rated), which it counts as the lowest rating.
const upTo = (cap, type) => {
  const scale = type === 'tv' ? parental.TV_RATINGS : parental.MOVIE_RATINGS;
  const i = scale.indexOf(cap);
  return i < 0 ? null : scale.slice(0, i + 1).join('|');
};

// Discover's pages (see discover): the titles that passed each query's checks so far.
const PAGE_SIZE = 20, MAX_READS = 10, BUFFER_TTL = 30 * 60 * 1000;
const buffers = new Map();

const MONETIZATION = { subscription: 'flatrate', free: 'free', ads: 'ads', rent: 'rent', buy: 'buy' };

// filters: { type, services[], genres[], yearFrom, yearTo, minScore, maxRuntime, monetization[], sort, certificationLte, kidsOnly, page }
async function discover(filters = {}) {
  const { region } = cfg();
  const type = filters.type === 'tv' ? 'tv' : 'movie';
  const providerIds = services.SERVICES.filter(s => (filters.services || []).includes(s.id)).flatMap(s => s.tmdbProviderIds);
  const dateKey = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  const params = {
    page: filters.page || 1,
    sort_by: sortFor(filters.sort, type),
    watch_region: region,
    with_watch_providers: providerIds.join('|'),
    with_watch_monetization_types: (filters.monetization || []).map(m => MONETIZATION[m]).filter(Boolean).join('|'),
    // Kids: the chosen genres, else the family and children's genres (checked again below).
    // "|" any of the chosen genres; "," all of them (Only matches).
    with_genres: (filters.genres || []).length ? filters.genres.join(filters.genreMatch === 'all' ? ',' : '|') : filters.kidsOnly ? KIDS_GENRES[type].join('|') : '',
    without_genres: filters.kidsOnly ? NOT_FOR_KIDS[type].join(',') : undefined,
    [`${dateKey}.gte`]: filters.yearFrom ? `${filters.yearFrom}-01-01` : undefined,
    [`${dateKey}.lte`]: filters.yearTo ? `${filters.yearTo}-12-31` : undefined,
    'vote_average.gte': filters.minScore || undefined,
    // Rating sorts only count titles with enough votes to mean something; the
    // other orders skip titles almost nobody has seen.
    // Fresh (Home's new titles): no minimum, as a title out this week has hardly
    // any votes yet; being on one of your services is the filter.
    'vote_count.gte': filters.minScore || /^vote_average/.test(filters.sort || '') ? 100 : filters.fresh ? undefined : 20,
    'with_runtime.lte': filters.maxRuntime || undefined
  };
  if (filters.certificationLte) {
    // US ratings for both: TMDB orders TV ratings TV-Y < TV-Y7 < TV-G < TV-PG < TV-14 < TV-MA.
    params.certification_country = 'US';
    params.certification = upTo(filters.certificationLte, type) || undefined;
    if (!params.certification) params['certification.lte'] = filters.certificationLte;
  }
  // Newest first: only what has already come out.
  if (/release_date\.desc$/.test(filters.sort || '') && !filters.yearTo) params[`${dateKey}.lte`] = new Date().toISOString().slice(0, 10);
  // Random: TMDB has no random order, so pages of the popularity order are
  // visited in a shuffled sequence fixed by the seed (Load more never repeats
  // a page), and each page is shuffled too.
  const random = filters.sort === 'random';
  const seed = Number(filters.seed) || 1;
  let order = null;
  if (random) {
    const first = await tmdb(`/discover/${type}`, { ...params, page: 1 });
    const pages = Math.max(1, Math.min(first.total_pages || 1, 500));
    order = shuffle(Array.from({ length: pages }, (_, i) => i + 1), seed);
  }
  const fetchPage = async n => {
    const d = await tmdb(`/discover/${type}`, { ...params, page: random ? order[n - 1] : n });
    return random ? { ...d, page: n, total_pages: order.length, results: shuffle(d.results || [], seed * 31 + n) } : d;
  };
  // TMDB's rating filter is dependable for movies only, so a TV cap is also
  // checked against each show's US rating. Unrated shows are left out. A kids
  // profile keeps family and children's titles only. If a whole page drops out,
  // read on (up to two more pages) so it isn't empty.
  // TMDB matches "on one of these services" and "offered this way (subscription,
  // free, …)" separately, so a title rentable on YouTube but streaming on
  // Paramount+ passes for YouTube. Each title is checked against its own offers:
  // one of the chosen services, offered one of the chosen ways.
  const kinds = (filters.monetization || []).map(m => MONETIZATION[m]).filter(Boolean);
  const keep = async list => {
    let out = list.map(r => normalize(r, type));
    if (filters.kidsOnly) out = out.filter(i => kidsFit(i, type));
    if (providerIds.length) out = await offeredOn(out, providerIds, kinds.length ? kinds : ['flatrate', 'free', 'ads']);
    if (type === 'tv' && filters.certificationLte) out = await capTv(out, filters.certificationLte);
    return out;
  };
  // Pages of a fixed size: the checks above leave out a different number of
  // titles from each of TMDB's pages, so the titles that pass are gathered, in
  // order, into one list per query, and each page of Discover is the next 20 of
  // them. Load more always adds 20 (fewer only at the very end).
  const n = Math.max(1, Number(filters.page) || 1);
  const key = JSON.stringify({ ...filters, page: null, type, region });
  let buf = buffers.get(key);
  if (!buf || n === 1 || Date.now() - buf.at > BUFFER_TTL) buf = { items: [], ids: new Set(), next: 1, total: Infinity, fetched: 0, done: false, at: Date.now() };
  buffers.delete(key); buffers.set(key, buf); // most recent last
  while (buffers.size > 24) buffers.delete(buffers.keys().next().value);
  for (let reads = 0; buf.items.length < n * PAGE_SIZE && !buf.done && reads < MAX_READS; reads++) {
    const data = await fetchPage(buf.next);
    buf.total = Math.max(1, Math.min(data.total_pages || 1, 500));
    for (const item of await keep(data.results || [])) if (!buf.ids.has(item.id)) { buf.ids.add(item.id); buf.items.push(item); }
    buf.fetched++; buf.next++;
    if (buf.next > buf.total || !(data.results || []).length) buf.done = true;
  }
  buf.at = Date.now();
  const results = buf.items.slice((n - 1) * PAGE_SIZE, n * PAGE_SIZE);
  // How many pages there are likely to be, from the share of titles kept so far.
  const estimate = buf.done ? Math.ceil(buf.items.length / PAGE_SIZE)
    : Math.ceil((buf.items.length / Math.max(1, buf.fetched)) * buf.total / PAGE_SIZE);
  const more = !buf.done || buf.items.length > n * PAGE_SIZE;
  return { page: n, totalPages: more ? Math.max(n + 1, estimate) : n, results };
}

async function trending(type = 'all') {
  const data = await tmdb(`/trending/${type}/week`);
  return data.results.filter(r => r.media_type !== 'person').map(r => normalize(r));
}

async function search(query, { kidsOnly } = {}) {
  const data = await tmdb('/search/multi', { query, include_adult: false });
  return data.results.filter(r => r.media_type !== 'person').map(r => normalize(r))
    .filter(i => !kidsOnly || kidsFit(i, i.type === 'tv' ? 'tv' : 'movie'));
}

// What the profile may see, applied to every catalog list whatever the renderer asks:
// the stricter of the chosen and the profile's rating caps, and kids-only titles.
function forProfile(profile, filters = {}) {
  if (!profile) return filters;
  const type = filters.type === 'tv' ? 'tv' : 'movie';
  const scale = type === 'tv' ? parental.TV_RATINGS : parental.MOVIE_RATINGS;
  const limit = type === 'tv' ? profile.maxTvRating : profile.maxMovieRating;
  const asked = scale.indexOf(filters.certificationLte), own = scale.indexOf(limit);
  const capped = own >= 0 && own < scale.length - 1 ? (asked >= 0 && asked < own ? filters.certificationLte : limit) : filters.certificationLte;
  return { ...filters, certificationLte: capped || null, kidsOnly: kidsOnly(profile) };
}
const kidsOnly = profile => Boolean(profile && profile.kind === 'kids' && profile.familyOnly !== false);

const NETWORKS = { max: ['hbo', 'hbo max', 'max'], netflix: ['netflix'], disney: ['disney+', 'disney plus'], prime: ['prime video', 'amazon prime video', 'amazon'],
  hulu: ['hulu'], appletv: ['apple tv+', 'apple tv'], peacock: ['peacock'], paramount: ['paramount+', 'paramount plus'] };
function networkService(name) {
  const n = String(name || '').trim().toLowerCase();
  return Object.keys(NETWORKS).find(id => NETWORKS[id].includes(n)) || null;
}

async function details(type, tmdbId) {
  const { region } = cfg();
  const append = type === 'movie' ? 'release_dates,watch/providers' : 'content_ratings,watch/providers';
  const d = await tmdb(`/${type}/${tmdbId}`, { append_to_response: append });
  let rating = null;
  if (type === 'movie') {
    const us = (d.release_dates?.results || []).find(r => r.iso_3166_1 === 'US');
    rating = us?.release_dates.map(x => x.certification).find(Boolean) || null;
  } else {
    rating = (d.content_ratings?.results || []).find(r => r.iso_3166_1 === 'US')?.rating || null;
  }
  const wp = d['watch/providers']?.results?.[region] || {};
  const byProvider = id => services.SERVICES.find(s => s.tmdbProviderIds.includes(id));
  const offers = [];
  for (const [kind, label] of [['flatrate', 'Subscription'], ['free', 'Free'], ['ads', 'With ads'], ['rent', 'Rent'], ['buy', 'Buy']]) {
    for (const p of wp[kind] || []) {
      const svc = byProvider(p.provider_id);
      offers.push({ kind, label, providerId: p.provider_id, providerName: p.provider_name, logo: p.logo_path ? IMG + 'w92' + p.logo_path : null, serviceId: svc?.id || null });
    }
  }
  return {
    ...normalize(d, type), rating,
    // A show's own network, as one of the services (an HBO series is on HBO Max
    // from day one, before the streaming listings have it).
    networkServices: type === 'tv' ? [...new Set((d.networks || []).map(n => networkService(n.name)).filter(Boolean))] : [],
    runtime: d.runtime || d.episode_run_time?.[0] || null,
    genres: (d.genres || []).map(g => g.name),
    tagline: d.tagline || '',
    seasons: d.number_of_seasons || null,
    offers, justWatchLink: wp.link || null
  };
}

async function genres(type) {
  const data = await tmdb(`/genre/${type === 'tv' ? 'tv' : 'movie'}/list`);
  return data.genres;
}

// Best-effort match for local files: artwork, overview and the US age rating.
async function matchLocal(item) {
  const type = item.type === 'tv' ? 'tv' : 'movie';
  const data = await tmdb(`/search/${type}`, { query: item.title, year: type === 'movie' ? item.year : undefined, include_adult: false });
  const r = data.results[0];
  if (!r) return null;
  const d = await details(type, r.id).catch(() => null);
  const base = d || normalize(r, type);
  return { tmdbId: base.tmdbId, poster: base.poster, backdrop: base.backdrop, overview: base.overview, genres: base.genres || [], score: base.score, rating: d ? d.rating : null, year: base.year, runtime: d ? d.runtime : null };
}

function hasKey() { return Boolean(cfg().tmdbApiKey); }

// Ratings for a list of catalog items (used to filter search for restricted profiles).
async function ratings(items) {
  return Promise.all(items.map(i => details(i.type, i.tmdbId).then(d => ({ ...i, rating: d.rating })).catch(() => ({ ...i, rating: null }))));
}

async function test() {
  await tmdb('/configuration');
  return true;
}

// Where each title streams in the user's region (subscription, free or with ads),
// as Belvedere service ids, for labelling Discover results. Discover itself only
// filters by service; it doesn't say which one each result is on.
const tvRatings = new Map(); // tmdbId -> US rating or null, for the session
async function capTv(items, cap) {
  const scale = parental.TV_RATINGS;
  const max = scale.indexOf(cap);
  if (max < 0) return items;
  const queue = items.filter(i => !tvRatings.has(i.tmdbId));
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      try {
        const data = await tmdb(`/tv/${i.tmdbId}/content_ratings`);
        tvRatings.set(i.tmdbId, (data.results || []).find(r => r.iso_3166_1 === 'US')?.rating || null);
      } catch { /* unknown: left out below, not cached */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return items.filter(i => { const r = tvRatings.get(i.tmdbId); const at = scale.indexOf(r); return at >= 0 && at <= max; })
    .map(i => ({ ...i, rating: i.rating || tvRatings.get(i.tmdbId) }));
}

// The items whose own offers in the region include one of providerIds in one of kinds.
// A title whose offers can't be read is kept.
async function offeredOn(items, providerIds, kinds) {
  const { region } = cfg();
  const ok = new Map();
  const queue = [...items];
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      try {
        const data = await tmdb(`/${i.type}/${i.tmdbId}/watch/providers`);
        const wp = data.results?.[region] || {};
        ok.set(i, kinds.some(k => (wp[k] || []).some(p => providerIds.includes(p.provider_id))));
      } catch { ok.set(i, true); }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return items.filter(i => ok.get(i) !== false);
}

async function providers(items) {
  const { region } = cfg();
  const out = {};
  const queue = (items || []).filter(i => i && i.tmdbId && (i.type === 'movie' || i.type === 'tv')).slice(0, 60);
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      try {
        const data = await tmdb(`/${i.type}/${i.tmdbId}/watch/providers`);
        const wp = data.results?.[region] || {};
        const ids = [];
        for (const kind of ['flatrate', 'free', 'ads']) for (const p of wp[kind] || []) {
          const svc = services.SERVICES.find(sv => sv.tmdbProviderIds.includes(p.provider_id));
          if (svc && !ids.includes(svc.id)) ids.push(svc.id);
        }
        out[`${i.type}-${i.tmdbId}`] = ids;
      } catch { /* leave unlabelled */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

module.exports = { forProfile, kidsOnly, raw: tmdb, discover, trending, search, details, genres, matchLocal, hasKey, ratings, test, providers };

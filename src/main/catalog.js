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

const MONETIZATION = { subscription: 'flatrate', free: 'free', ads: 'ads', rent: 'rent', buy: 'buy' };

// filters: { type, services[], genres[], yearFrom, yearTo, minScore, maxRuntime, monetization[], sort, certificationLte, page }
async function discover(filters = {}) {
  const { region } = cfg();
  const type = filters.type === 'tv' ? 'tv' : 'movie';
  const providerIds = services.SERVICES.filter(s => (filters.services || []).includes(s.id)).flatMap(s => s.tmdbProviderIds);
  const dateKey = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  const params = {
    page: filters.page || 1,
    sort_by: type === 'tv' ? ({ 'primary_release_date.desc': 'first_air_date.desc', 'revenue.desc': 'popularity.desc' }[filters.sort] || filters.sort || 'popularity.desc') : (filters.sort || 'popularity.desc'),
    watch_region: region,
    with_watch_providers: providerIds.join('|'),
    with_watch_monetization_types: (filters.monetization || []).map(m => MONETIZATION[m]).filter(Boolean).join('|'),
    with_genres: (filters.genres || []).join('|'),
    [`${dateKey}.gte`]: filters.yearFrom ? `${filters.yearFrom}-01-01` : undefined,
    [`${dateKey}.lte`]: filters.yearTo ? `${filters.yearTo}-12-31` : undefined,
    'vote_average.gte': filters.minScore || undefined,
    'vote_count.gte': filters.minScore || filters.sort === 'vote_average.desc' ? 100 : undefined,
    'with_runtime.lte': filters.maxRuntime || undefined
  };
  if (filters.certificationLte) {
    // US ratings for both: TMDB orders TV ratings TV-Y < TV-Y7 < TV-G < TV-PG < TV-14 < TV-MA.
    params.certification_country = 'US';
    params['certification.lte'] = filters.certificationLte;
  }
  let data = await tmdb(`/discover/${type}`, params);
  let results = data.results.map(r => normalize(r, type));
  // TMDB's rating filter is dependable for movies only, so a TV cap is also
  // checked against each show's US rating. Unrated shows are left out. If a
  // whole page drops out, read on (up to two more pages) so it isn't empty.
  if (type === 'tv' && filters.certificationLte) {
    results = await capTv(results, filters.certificationLte);
    for (let extra = 0; !results.length && extra < 2 && data.page < data.total_pages; extra++) {
      data = await tmdb(`/discover/${type}`, { ...params, page: data.page + 1 });
      results = await capTv(data.results.map(r => normalize(r, type)), filters.certificationLte);
    }
  }
  return { page: data.page, totalPages: data.total_pages, results };
}

async function trending(type = 'all') {
  const data = await tmdb(`/trending/${type}/week`);
  return data.results.filter(r => r.media_type !== 'person').map(r => normalize(r));
}

async function search(query) {
  const data = await tmdb('/search/multi', { query, include_adult: false });
  return data.results.filter(r => r.media_type !== 'person').map(r => normalize(r));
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

module.exports = { raw: tmdb, discover, trending, search, details, genres, matchLocal, hasKey, ratings, test, providers };

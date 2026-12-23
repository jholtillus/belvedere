'use strict';
// Content reviews (Plugged In, Kids-In-Mind, Common Sense Media) shown inside
// Belvedere in an embedded page, so parents can check a title without leaving
// the couch. None of the three sites offers a lookup API, so Belvedere guesses
// each site's address for the title, confirms the page exists (and mentions
// the release year), then falls back to a search restricted to that site.
const { WebContentsView, session, shell } = require('electron');
const adblock = require('./adblock');
const log = require('./logger');
const services = require('./services');

const PARTITION = 'persist:reviews';

const SOURCES = {
  pluggedin: {
    name: 'Plugged In', origin: 'https://www.pluggedin.com',
    paths: ({ slug, year, type }) => {
      const base = type === 'tv' ? 'tv-reviews' : 'movie-reviews';
      return [`/${base}/${slug}/`, year && `/${base}/${slug}-${year}/`];
    },
    match: /^\/(movie|tv)-reviews\/[^/]+\/?$/,
    years: ({ text }) => [...text.matchAll(/(?:Release Date|Premiere Date)[^0-9]{0,40}\d{1,2},\s*((?:19|20)\d{2})/gi)].map(m => Number(m[1])),
    search: q => `https://www.pluggedin.com/?s=${encodeURIComponent(q)}`
  },
  kidsinmind: {
    name: 'Kids-In-Mind', origin: 'https://kids-in-mind.com',
    paths: ({ bare, year }) => {
      const dir = /^[a-z]/.test(bare) ? bare[0] : '0';
      // Newer reviews use the long form; older ones are /a/arrival2016.htm.
      return [`/${dir}/${bare}-parents-guide-movie-review-rating.htm`, year && `/${dir}/${bare}-${year}-parents-guide-movie-review-rating.htm`,
        year && `/${dir}/${bare.replace(/-/g, '')}${year}.htm`];
    },
    match: /(parents-guide-movie-review-rating\.htm|^\/[a-z0-9]\/[a-z0-9]+(19|20)\d{2}\.htm)$/,
    years: ({ text }) => [...text.matchAll(/\[((?:19|20)\d{2})\]/g)].slice(0, 1).map(m => Number(m[1])),
    search: null // no site search: use a site-restricted web search
  },
  commonsense: {
    name: 'Common Sense Media', origin: 'https://www.commonsensemedia.org',
    paths: ({ slug, type }) => {
      const base = type === 'tv' ? 'tv-reviews' : 'movie-reviews';
      return [`/${base}/${slug}`, `/${base}/${slug}-0`, `/${base}/${slug}-1`];
    },
    match: /^\/(movie|tv)-reviews\/[^/]+$/,
    years: ({ head }) => [...head.matchAll(/\b((?:19|20)\d{2})\b/g)].map(m => Number(m[1])),
    search: q => `https://www.commonsensemedia.org/search/${encodeURIComponent(q)}`
  }
};

let view = null;
let host = null;        // the main BrowserWindow
let notify = () => {};  // sends 'reviews:event' to the renderer
let ready = false;
const cache = new Map();

function slugify(text, { and = false, dropArticle = false } = {}) {
  let s = String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/&/g, and ? ' and ' : ' ');
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (dropArticle) s = s.replace(/^(the|a|an)-/, '');
  return s;
}

function reviewSession() {
  const ses = session.fromPartition(PARTITION);
  if (!ready) {
    ready = true;
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setUserAgent(ses.getUserAgent().replace(/\s?Electron\/\S+/, '').replace(/\s?belvedere\/\S+/i, ''));
  }
  return ses;
}

// Fetches a candidate page; resolves to its final URL if it is a review page.
async function probe(ses, src, path, year) {
  try {
    const res = await ses.fetch(src.origin + path, { redirect: 'follow', signal: AbortSignal.timeout(7000) });
    if (!res.ok) return null;
    // Electron's fetch can leave res.url empty; fall back to the requested address.
    const final = res.url || src.origin + path;
    if (!src.match.test(new URL(final).pathname)) return null;
    if (!year) return { url: final, year: 'unknown' };
    // Compare the page's own release year (not years in sidebars or footers).
    const html = await res.text();
    const head = html.split('</head>')[0];
    const text = html.slice(head.length).replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const found = src.years({ head, text });
    if (!found.length) return { url: final, year: 'unknown' };
    return { url: final, year: found.some(y => Math.abs(y - year) <= 1) ? 'match' : 'other' };
  } catch { return null; }
}

// Asks DuckDuckGo's plain-HTML results for the first review page on the site.
async function webSearch(ses, src, title, year, slugs) {
  const q = `site:${new URL(src.origin).hostname} ${title}${year ? ` ${year}` : ''}`;
  try {
    const res = await ses.fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000) });
    const html = await res.text();
    const links = [...html.matchAll(/uddg=([^&"]+)/g)].map(m => decodeURIComponent(m[1]))
      .concat([...html.matchAll(/class="result__a"[^>]*href="(https?:[^"]+)"/g)].map(m => m[1]));
    const host = new URL(src.origin).hostname.replace(/^www\./, '');
    for (const link of links) {
      try {
        const u = new URL(link);
        // Only accept a page whose address carries the title, not any review on the site.
        if (u.hostname.replace(/^www\./, '') === host && src.match.test(u.pathname) && slugs.some(sl => sl && u.pathname.includes(sl))) return u.href;
      } catch { /* not a URL */ }
    }
  } catch { /* offline or blocked */ }
  return null;
}

async function lookup(sourceId, item) {
  const src = SOURCES[sourceId];
  if (!src) throw new Error('UNKNOWN_SOURCE');
  const title = String(item?.title || '').trim();
  if (!title) throw new Error('NO_TITLE');
  const year = /^\d{4}$/.test(String(item.year || '')) ? Number(item.year) : null;
  const type = item.type === 'tv' ? 'tv' : 'movie';
  const key = `${sourceId}|${type}|${title}|${year}`;
  if (cache.has(key)) return cache.get(key);

  const ses = reviewSession();
  const variants = [
    { slug: slugify(title), bare: slugify(title, { dropArticle: true }) },
    { slug: slugify(title, { and: true }), bare: slugify(title, { and: true, dropArticle: true }) }
  ];
  const paths = [...new Set(variants.flatMap(v => src.paths({ ...v, year, type })).filter(Boolean))];
  const hits = await Promise.all(paths.map(p => probe(ses, src, p, year)));

  let result = null;
  const best = hits.find(hit => hit && hit.year === 'match') || hits.find(hit => hit && hit.year === 'unknown');
  if (best) result = { url: best.url, exact: true };
  if (!result) {
    const found = await webSearch(ses, src, title, year, variants.flatMap(v => [v.bare, v.bare.replace(/-/g, '')]));
    if (found) result = { url: found, exact: true };
  }
  if (!result) {
    const q = `${title}${year ? ` ${year}` : ''}`;
    result = { url: src.search ? src.search(q) : `https://html.duckduckgo.com/html/?q=${encodeURIComponent(`site:${new URL(src.origin).hostname} ${q}`)}`, exact: false };
  }
  log.info(`Review lookup ${src.name}: ${result.exact ? 'found' : 'search'} for "${title}"`);
  cache.set(key, result);
  return result;
}

// A link to one of Belvedere's streaming services (from a where-to-watch page):
// opened in that service's own window, with its sign-in, rather than in the panel.
function serviceFor(u) {
  try {
    const host = new URL(u).hostname;
    const svc = services.SERVICES.find(s => s.domain && (host === s.domain || host.endsWith('.' + s.domain)));
    return svc ? svc.id : null;
  } catch { return null; }
}
const handOff = (e, url) => {
  const id = serviceFor(url);
  if (!id) return false;
  if (e) e.preventDefault();
  notify({ type: 'service', id, url });
  return true;
};

const safeUrl = u => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };
// The page measures in its own (zoomed) pixels; the panel is placed in the window's.
const cleanBounds = b => {
  const z = host && !host.isDestroyed() ? host.webContents.getZoomFactor() || 1 : 1;
  return { x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.max(1, Math.round(b.width * z)), height: Math.max(1, Math.round(b.height * z)) };
};

function createView() {
  const ses = reviewSession();
  view = new WebContentsView({ webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, preload: services.PRELOAD } });
  view.setBackgroundColor('#171E2A');
  const wc = view.webContents;
  wc.setWindowOpenHandler(({ url }) => { if (!handOff(null, url) && safeUrl(url)) wc.loadURL(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!safeUrl(url)) e.preventDefault(); else handOff(e, url); });
  wc.on('will-redirect', (e, url) => { if (!safeUrl(url)) e.preventDefault(); else handOff(e, url); }); // where-to-watch links pass through a redirect
  wc.on('did-start-loading', () => notify({ type: 'loading' }));
  wc.on('did-stop-loading', () => notify({ type: 'loaded', url: wc.getURL(), canGoBack: wc.navigationHistory.canGoBack() }));
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    if (input.key === 'Backspace' || input.key.length === 1) return; // the page's own search boxes
    const action = services.keyAction(input);
    if (action === 'back') { event.preventDefault(); back(wc); }
    else if (action === 'home') { event.preventDefault(); notify({ type: 'close' }); }
  });
  adblock.set(ses, true).catch(() => {});
  return view;
}

// Back inside the page walks its history; at the first page it hands focus to Belvedere's header.
function back(wc) {
  if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else { if (host && !host.isDestroyed()) host.webContents.focus(); notify({ type: 'header' }); }
}

function show(url, bounds) {
  if (!host || host.isDestroyed()) throw new Error('NO_WINDOW');
  if (!safeUrl(url)) throw new Error('BAD_URL');
  if (!view) createView();
  if (!host.contentView.children.includes(view)) host.contentView.addChildView(view);
  view.setBounds(cleanBounds(bounds));
  view.webContents.loadURL(url).catch(() => {});
  return true;
}

function setBounds(bounds) { if (view) view.setBounds(cleanBounds(bounds)); return true; }
function focusPage() { if (view) view.webContents.focus(); return true; }

function hide() {
  if (view) {
    if (host && !host.isDestroyed() && host.contentView.children.includes(view)) host.contentView.removeChildView(view);
    view.webContents.close();
    view = null;
    if (host && !host.isDestroyed()) host.webContents.focus();
  }
  return true;
}

function openExternal() {
  const url = view && view.webContents.getURL();
  if (url && safeUrl(url)) shell.openExternal(url);
  return Boolean(url);
}

function init(win, send) {
  host = win; notify = send;
  services.addPadTarget(PARTITION, { back, home: () => notify({ type: 'close' }) });
  win.on('closed', () => { view = null; host = null; });
}

module.exports = { SOURCES, init, lookup, show, setBounds, focusPage, hide, openExternal, slugify };

'use strict';
// Finds a title's own page on a service, so "Watch" opens the title rather than
// a search page. Lookups run in the service's session (its sign-in, region and
// proxy) and give up quickly; the caller falls back to the service's search.
const crypto = require('crypto');

const TIMEOUT_MS = 7000;

const norm = s => String(s || '')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&amp;/g, '&').replace(/&#39;|&#x27;|[’']/g, '')
  .toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

const sameTitle = (a, b) => norm(a) === norm(b) || norm(a).replace(/^the /, '') === norm(b).replace(/^the /, '');

async function getText(ses, url, headers = {}) {
  const res = await ses.fetch(url, { headers: { 'Accept-Language': 'en-US,en;q=0.9', ...headers } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// Prime Video: Amazon turns away background requests, so the title is found in
// the open window instead: its search results carry each title's detail link and
// whether it is included with the signed-in account (see inPage below).
const IN_PAGE = {
  prime: `(() => {
    const norm = s => String(s || '').normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').replace(/[’']/g, '')
      .toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
    const loose = s => norm(s).replace(/^the /, '');
    const cards = [...document.querySelectorAll('[data-card-entitlement]')];
    if (!cards.length) return { ready: false };
    const title = __TITLE__;
    const links = cards.map(c => ({ c, a: c.querySelector('a[href*="/gp/video/detail/"]') })).filter(x => x.a);
    const exact = links.filter(x => norm(x.a.textContent) === norm(title));
    const found = exact.length ? exact : links.filter(x => loose(x.a.textContent) === loose(title));
    const pick = found.find(x => x.c.getAttribute('data-card-entitlement') === 'Entitled') || found[0];
    return { ready: true, href: pick ? pick.a.href : null };
  })()`
};

// Runs a service's in-page finder on its open search page and moves to the
// title's page when one matches. Leaves the search page as it is otherwise.
function inPage(serviceId, wc, item) {
  const script = IN_PAGE[serviceId];
  if (!script || !item || !item.title) return false;
  const code = script.replace('__TITLE__', JSON.stringify(String(item.title)));
  const started = Date.now();
  const tick = async () => {
    if (wc.isDestroyed()) return;
    const res = await wc.executeJavaScript(code, true).catch(() => null);
    if (res && res.ready) {
      if (res.href && /^https:\/\/www\.amazon\.com\/gp\/video\/detail\//.test(res.href)) wc.loadURL(res.href);
      return;
    }
    if (Date.now() - started < 12000) setTimeout(tick, 500);
  };
  wc.once('did-finish-load', () => setTimeout(tick, 300));
  return true;
}

// Pluto TV: its public search API (a guest session token from its boot service).
async function pluto(ses, { title, year, type, language = 'en' }) {
  const clientID = crypto.randomUUID();
  const boot = JSON.parse(await getText(ses, 'https://boot.pluto.tv/v4/start?' + new URLSearchParams({
    appName: 'web', appVersion: '9.0.0', deviceVersion: '140.0.0', deviceModel: 'web', deviceMake: 'chrome',
    deviceType: 'web', clientID, clientModelNumber: '1.0.0'
  })));
  const searchHost = boot.servers?.search || 'https://service-media-search.clusters.pluto.tv';
  const data = JSON.parse(await getText(ses, `${searchHost}/v1/search?q=${encodeURIComponent(title)}&limit=20`,
    { Authorization: `Bearer ${boot.sessionToken}` }));
  const kind = type === 'tv' ? 'series' : 'movie';
  const yearOf = r => Number((/-(\d{4})(?:-|$)/.exec(r.slug || '') || [])[1]) || null;
  const lang = String(language).slice(0, 2).toUpperCase();
  const ofKind = (data.data || []).filter(r => r.type === kind);
  const exact = ofKind.filter(r => norm(r.name) === norm(title));
  const candidates = (exact.length ? exact : ofKind.filter(r => sameTitle(r.name, title)))
    .sort((a, b) => (b.language === lang) - (a.language === lang)); // the user's language first
  const pick = candidates.find(r => year && yearOf(r) && Math.abs(yearOf(r) - year) <= 1)
    || candidates.find(r => !year || !yearOf(r))
    || (kind === 'series' ? candidates[0] : null);
  return pick ? `https://pluto.tv/on-demand/${kind === 'series' ? 'series' : 'movies'}/${pick.id}/details` : null;
}

const RESOLVERS = { pluto };

async function resolve(serviceId, ses, item) {
  const fn = RESOLVERS[serviceId];
  if (!fn || !item || !item.title) return null;
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), TIMEOUT_MS); });
  try { return await Promise.race([fn(ses, item).catch(() => null), timeout]); }
  finally { clearTimeout(timer); }
}

module.exports = { resolve, inPage, norm, sameTitle };

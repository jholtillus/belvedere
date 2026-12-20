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

// Most services turn away background requests or need the signed-in page, so
// the title is found in the open window: Belvedere opens the service's search
// for the title, waits for the results, and moves to the result whose name
// matches (and, where the label shows one, whose year matches).
const NORM = `const norm = s => String(s || '').normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').replace(/[’']/g, '')
      .toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
    const loose = s => norm(s).replace(/^the /, '');`;

// Prime Video's results also say whether a title is included with the account.
const PRIME = `(() => {
    ${NORM}
    const cards = [...document.querySelectorAll('[data-card-entitlement]')];
    if (!cards.length) return { ready: false };
    const title = __TITLE__;
    const links = cards.map(c => ({ c, a: c.querySelector('a[href*="/gp/video/detail/"]') })).filter(x => x.a);
    const exact = links.filter(x => norm(x.a.textContent) === norm(title));
    const found = exact.length ? exact : links.filter(x => loose(x.a.textContent) === loose(title));
    const pick = found.find(x => x.c.getAttribute('data-card-entitlement') === 'Entitled') || found[0];
    return { ready: true, href: pick ? pick.a.href : null };
  })()`;

// Any other service: result links matching the service's title-page address,
// named by their label, image alt text or text. A label may add details after
// the name ("Dune, Movie, 2021"), but a longer name never matches a shorter one.
const GENERIC = `(() => {
    ${NORM}
    const title = __TITLE__, year = __YEAR__, re = new RegExp(__HREF__, 'i');
    const links = [...document.querySelectorAll('a[href]')].filter(a => re.test(a.href));
    if (!links.length) return { ready: false };
    const head = l => String(l).split(/\\s*(?:,|\\(|\\||\\s[-–—]\\s|\\n)\\s*/)[0];
    const labels = a => [a.getAttribute('aria-label'), a.getAttribute('title'), a.querySelector('img[alt]') && a.querySelector('img[alt]').alt,
      a.querySelector('[aria-label]') && a.querySelector('[aria-label]').getAttribute('aria-label'), a.innerText].filter(Boolean);
    const score = a => {
      const ls = labels(a);
      if (!ls.some(l => norm(head(l)) === norm(title) || norm(l) === norm(title))) return 0;
      const text = ls.join(' ');
      return year && [year - 1, year, year + 1].some(y => text.includes(String(y))) ? 2 : 1;
    };
    const best = links.map(a => ({ a, s: score(a) })).filter(x => x.s).sort((x, y) => y.s - x.s)[0];
    return { ready: true, href: best ? best.a.href : null };
  })()`;

// href: a service's title-page address. rewrite: turns a result link into the
// title's page where the result link would start playback instead.
const IN_PAGE = {
  prime: { script: PRIME, href: '^https://www\\.amazon\\.com/gp/video/detail/' },
  netflix: { href: '^https://www\\.netflix\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:watch|title)/\\d+', rewrite: h => h.replace(/\/(?:watch|title)\/(\d+).*$/, '/title/$1') },
  max: { href: '^https://play\\.hbomax\\.com/(?:movie|show|series|feature|standalone|mini-series|video)/[^/?#]+' },
  disney: { href: '^https://www\\.disneyplus\\.com/(?:[a-z]{2}-[a-z]{2}/)?(?:browse/entity-|movies/|series/)' },
  hulu: { href: '^https://www\\.hulu\\.com/(?:movie|series)/[^/?#]+' },
  appletv: { href: '^https://tv\\.apple\\.com/(?:[a-z]{2}/)?(?:movie|show)/' },
  peacock: { href: '^https://www\\.peacocktv\\.com/watch/asset/' },
  paramount: { href: '^https://www\\.paramountplus\\.com/(?:[a-z]{2}/)?(?:movies/video|shows)/' },
  tubi: { href: '^https://tubitv\\.com/(?:movies|series)/\\d+' }
};

const WAIT_MS = 15000;

// Runs a service's finder on its open search page and moves to the title's page
// when one matches. Leaves the search page as it is otherwise, and stops once a
// title's page is open (the user may have picked one first).
function inPage(serviceId, wc, item) {
  const cfg = IN_PAGE[serviceId];
  if (!cfg || !item || !item.title) return false;
  const code = (cfg.script || GENERIC)
    .replace('__TITLE__', JSON.stringify(String(item.title)))
    .replace('__YEAR__', JSON.stringify(Number(item.year) || null))
    .replace('__HREF__', JSON.stringify(cfg.href));
  const allowed = new RegExp(cfg.href, 'i');
  const started = Date.now();
  const tick = async () => {
    if (wc.isDestroyed()) return;
    if (allowed.test(wc.getURL())) return; // already on a title's page
    const res = await wc.executeJavaScript(code, true).catch(() => null);
    if (res && res.href && allowed.test(res.href)) {
      wc.loadURL(cfg.rewrite ? cfg.rewrite(res.href) : res.href);
      return;
    }
    // Results can arrive in stages (suggestions first), so keep looking for a while.
    if (Date.now() - started < WAIT_MS) setTimeout(tick, 600);
  };
  wc.once('did-finish-load', () => setTimeout(tick, 400));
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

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
    return { ready: true, href: pick ? pick.a.href : null, entitled: Boolean(pick && pick.c.getAttribute('data-card-entitlement') === 'Entitled') };
  })()`;

// Any other service: result links matching the service's title-page address,
// named by their label, image alt text or text. A label may add details after
// the name ("Dune, Movie, 2021"), but a longer name never matches a shorter one.
// Also reports the page's search box, for services whose search link drops the
// query (Disney+), so Belvedere can type the title in instead.
const SEARCH_INPUT = 'input[type=search], input[name=q], input#search-input, input[data-testid*="search" i], input[aria-label*="search" i], input[placeholder*="search" i]';
const GENERIC = `(() => {
    ${NORM}
    const title = __TITLE__, year = __YEAR__, re = new RegExp(__HREF__, 'i');
    const input = document.querySelector('${SEARCH_INPUT}');
    const box = { input: Boolean(input), value: input ? input.value : '' };
    const head = l => String(l).split(/\\s*(?:,|\\(|\\||\\.\\s|\\s[-–—]\\s|\\n)\\s*/)[0];
    const labels = a => [a.getAttribute('aria-label'), a.getAttribute('title'), a.querySelector('img[alt]') && a.querySelector('img[alt]').alt,
      a.querySelector('[aria-label]') && a.querySelector('[aria-label]').getAttribute('aria-label'), a.innerText].filter(Boolean);
    const score = a => {
      const ls = labels(a);
      if (!ls.some(l => norm(head(l)) === norm(title) || norm(l) === norm(title))) return 0;
      const text = ls.join(' ');
      return year && [year - 1, year, year + 1].some(y => text.includes(String(y))) ? 2 : 1;
    };
    const links = [...document.querySelectorAll('a[href]')].filter(a => re.test(a.href));
    const best = links.map(a => ({ a, s: score(a) })).filter(x => x.s).sort((x, y) => y.s - x.s)[0];
    if (best) return { ready: true, href: best.a.href, first: links[0].href, ...box };
    // Tiles that navigate by script rather than by link: a clickable element (or
    // the clickable parent of an image) named after the title.
    const CLICKABLE = 'a, button, [role=link], [role=button], [role=gridcell], [role=listitem], [tabindex]';
    const tiles = new Set();
    for (const el of document.querySelectorAll('[aria-label], [title], img[alt]')) {
      const c = el.matches(CLICKABLE) ? el : el.closest(CLICKABLE);
      if (c && !c.matches('input, textarea, [role=search], nav *, header *') && c.getBoundingClientRect().width > 40) tiles.add(c);
    }
    const tile = [...tiles].map(t => ({ t, s: score(t) })).filter(x => x.s).sort((x, y) => y.s - x.s)[0];
    if (tile && __CLICK__) tile.t.click();
    return { ready: links.length > 0 || Boolean(tile), href: null, clickable: Boolean(tile), first: links[0] ? links[0].href : null, ...box };
  })()`;

// Opens the page's search (the nav's search link or button) when no search box is showing.
const OPEN_SEARCH = `(() => {
    const el = document.querySelector('a[href*="/search"], button[aria-label*="search" i], [role=button][aria-label*="search" i], [data-testid*="search" i]:not(input)');
    if (el) { el.click(); return true; }
    return false;
  })()`;
// Puts the cursor in the search box, emptied, ready for typing.
const FOCUS_SEARCH = `(() => {
    const input = document.querySelector('${SEARCH_INPUT}');
    if (!input) return false;
    input.focus();
    input.select();
    return document.activeElement === input;
  })()`;

// href: a service's title-page address. rewrite: adjusts the result link (Netflix:
// its player, so the title starts playing rather than opening its preview). type: the
// service's search link loses the query, so the title is typed into its search
// box (after any "Who's watching?" screen). firstResult: once the typed search has
// settled, take the top result if no label matched (Disney+ labels its tiles
// inconsistently).
const IN_PAGE = {
  // Prime Video: a movie included with the account opens playing (autoplay=1); a show,
  // or a movie only to rent or buy, opens its page.
  prime: { script: PRIME, href: '^https://www\\.amazon\\.com/gp/video/detail/', rewrite: (h, item, res) => {
    try { const u = new URL(h); u.searchParams.delete('autoplay'); if (item.type !== 'tv' && res.entitled && item.autoPlay) u.searchParams.set('autoplay', '1'); return u.href; } catch { return h; }
  } },
  // Netflix: straight into playback; Back goes to the title's page (/title/…), not the player.
  // Netflix: a movie straight into playback; a show to its page, to choose an episode.
  netflix: { href: '^https://www\\.netflix\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:watch|title)/\\d+', rewrite: (h, item) => h.replace(/\/(?:watch|title)\/(\d+).*$/, item.type !== 'tv' && item.autoPlay ? '/watch/$1' : '/title/$1'),
    titlePage: '^https://www\\.netflix\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?title/\\d+', titleOf: h => h.replace(/\/(?:watch|title)\/(\d+).*$/, '/title/$1') },
  // HBO Max drops the search link's query when it asks "Who's watching?" first,
  // so, as with Disney+, the title is typed into its search after the profile.
  max: { href: '^https://play\\.hbomax\\.com/(?:movie|show|series|feature|standalone|mini-series|video)/[^/?#]+', type: true },
  disney: { href: '^https://www\\.disneyplus\\.com/(?:[a-z]{2}-[a-z]{2}/)?(?:browse/entity-|movies/|series/)', type: true, firstResult: true },
  hulu: { href: '^https://www\\.hulu\\.com/(?:movie|series)/[^/?#]+' },
  appletv: { href: '^https://tv\\.apple\\.com/(?:[a-z]{2}/)?(?:movie|show)/' },
  peacock: { href: '^https://www\\.peacocktv\\.com/watch/asset/' },
  paramount: { href: '^https://www\\.paramountplus\\.com/(?:[a-z]{2}/)?(?:movies/video|shows)/' },
  tubi: { href: '^https://tubitv\\.com/(?:movies|series)/\\d+' }
};

const WAIT_MS = 15000;          // looking for a match on a search page
const PROFILE_WAIT_MS = 90000;  // time allowed for choosing a profile first (typed searches)
const SETTLE_MS = 3000;         // typed search: wait before taking the top result

// Runs a service's finder on its open search page and moves to the title's page
// when one matches. Leaves the search page as it is otherwise, and stops once a
// title's page is open (the user may have picked one first).
// onTitle(url) is told the title's page once it is found, for the Back button.
function inPage(serviceId, wc, item, onTitle = () => {}) {
  const cfg = IN_PAGE[serviceId];
  if (!cfg || !item || !item.title) return false;
  const title = String(item.title);
  const fill = click => (cfg.script || GENERIC)
    .replace('__TITLE__', JSON.stringify(title))
    .replace('__YEAR__', JSON.stringify(Number(item.year) || null))
    .replace('__HREF__', JSON.stringify(cfg.href))
    .replace('__CLICK__', click ? 'true' : 'false');
  const code = fill(false), clickCode = fill(true);
  const allowed = new RegExp(cfg.href, 'i');
  const started = Date.now();
  let typedAt = 0, searchOpenedAt = 0;
  let seenAt = 0, seenPath = null; // when results first showed, and on which page
  let clickSeen = 0, clicks = 0, clickedAt = 0, clickedPath = null;
  let done = false; // the title's page is open: stop for good
  const found = url => { done = true; onTitle(cfg.titleOf ? cfg.titleOf(url) : url); };
  const pathOf = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return u; } };
  const norm = s => String(s || '').trim().toLowerCase();
  const tick = async () => {
    if (done || wc.isDestroyed()) return;
    if (allowed.test(wc.getURL())) { found(wc.getURL()); return; } // already on a title's page
    // A tile was clicked and the page moved on: that is the title's page.
    if (clickedPath && pathOf(wc.getURL()) !== clickedPath) { found(wc.getURL()); return; }
    // Once results have shown, leaving that page means the user chose something else.
    if (!cfg.type && seenPath && pathOf(wc.getURL()) !== seenPath) return;
    const res = await wc.executeJavaScript(code, true).catch(() => null);
    if (res && res.href && allowed.test(res.href)) {
      found(res.href);
      wc.loadURL(cfg.rewrite ? cfg.rewrite(res.href, item, res) : res.href);
      return;
    }
    const now = Date.now();
    if (res && res.ready && !seenAt) { seenAt = now; seenPath = pathOf(wc.getURL()); }
    // A matching tile without a link: click it once it has been there a moment.
    if (res && res.clickable) {
      if (!clickSeen) clickSeen = now;
      else if (now - clickSeen > 1000 && clicks < 2 && now - clickedAt > 3000) {
        clicks++; clickedAt = now; clickedPath = pathOf(wc.getURL());
        await wc.executeJavaScript(clickCode, true).catch(() => null);
      }
    }
    if (cfg.type && res) {
      if (typedAt && cfg.firstResult && res.first && allowed.test(res.first) && now - typedAt > SETTLE_MS) { found(res.first); wc.loadURL(res.first); return; }
      if (res.input && norm(res.value) !== norm(title)) {
        if (await wc.executeJavaScript(FOCUS_SEARCH, true).catch(() => false)) {
          wc.insertText(title); // real typing, which the site's own search reacts to
          typedAt = now;
        }
      } else if (!res.input && now - searchOpenedAt > 4000) {
        // Not on the search page (a profile was just chosen, say): open it.
        if (await wc.executeJavaScript(OPEN_SEARCH, true).catch(() => false)) searchOpenedAt = now;
      }
    }
    // Allow time for a sign-in code or "Who's watching?" first; then a short wait
    // for the match once results are showing.
    const limit = cfg.type ? (typedAt ? typedAt + WAIT_MS : started + PROFILE_WAIT_MS) : (seenAt ? seenAt + WAIT_MS : started + PROFILE_WAIT_MS);
    if (now < limit) setTimeout(tick, 600);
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

// Services whose search page has no address of its own (Disney+ shows "page not
// found" for /search?q=): open their home page and type the title instead.
const typesSearch = id => Boolean(IN_PAGE[id] && IN_PAGE[id].type);
// A service's title-page addresses, for the Back button.
const titlePattern = id => (IN_PAGE[id] ? new RegExp(IN_PAGE[id].titlePage || IN_PAGE[id].href, 'i') : null);

module.exports = { resolve, inPage, typesSearch, titlePattern, norm, sameTitle };

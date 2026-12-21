'use strict';
// Starts a movie from its title page on a streaming service, while the loading
// screen still covers the window. TV shows are left on their page, so an
// episode can be chosen.
// Failsafe: Belvedere presses only a plain Play / Watch / Resume button, never
// one for renting, buying, subscribing or a trailer. If no such button shows, if
// the page offers only rent or buy, if the click leads to a purchase or plan
// page, or if nothing plays within a few seconds, it stops, goes back to the
// title page where needed, and the loading screen fades onto that page.

const SETTLE_MS = 1500;   // after the title page loads, before looking for its button
const FIND_MS = 7000;     // looking for a Play button
const NO_PLAY_MS = 3000;  // only rent / buy buttons for this long: give up
const PLAY_MS = 11000;    // after the click, for the video to start
const RETRY_MS = 4500;    // a second click if the first did nothing

// The page's buttons (through open shadow roots), sorted into Play buttons and
// rent / buy / subscribe offers. Returns the best Play button's centre.
const FIND = `(() => {
  const PLAY = /^[^a-z0-9]*(?:play|watch|resume|continue|start)(?:\\s+(?:now|movie|film|free|for free|from the beginning|watching|episode \\d+))?(?:\\s|$)|^(?:watch|play) (?:now|free)|^riprendi|^riproduci|^guarda|^reproducir|^ver ahora|^lecture|^regarder|^abspielen|^ansehen|^fortsetzen/i;
  const BLOCK = /\\b(?:trailers?|teasers?|preview|clips?|extras?|rent|buy|purchase|subscribe|subscription|trial|sign ?up|upgrade|join|channels?|add-?on|plans?|watchlist|my list|add to|download|share|episodes?|seasons?|audio|subtitles?|restart|noleggia|acquista|alquila|compra|louer|acheter|leihen|kaufen)\\b|[$€£¥]/i;
  const OFFER = /\\b(?:rent|buy|purchase|subscribe|upgrade|free trial|start your free|join now|get (?:it|channel)|noleggia|acquista|alquila|compra|louer|acheter|leihen|kaufen)\\b|[$€£]\\s?\\d/i;
  const TITLE = __TITLE__ || '\\u0000';
  const roots = [document];
  for (let i = 0; i < roots.length && i < 400; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  const seen = new Set(), play = [], offers = [];
  const vw = innerWidth, vh = innerHeight;
  for (const root of roots) for (const el of root.querySelectorAll('button, a[href], [role=button], [data-testid*="play" i], [aria-label*="play" i]')) {
    if (seen.has(el)) continue; seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 16 || r.bottom < 0 || r.right < 0 || r.left > vw || r.top > vh * 1.6) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || +st.opacity < 0.2 || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    // The title's own name is left out of the checks ("Play The Order" is no order button).
    const label = [text, el.getAttribute('aria-label'), el.getAttribute('title')].filter(Boolean).join(' | ').split(TITLE).join(' ');
    const id = (el.getAttribute('data-testid') || '') + ' ' + (el.getAttribute('data-automation-id') || '') + ' ' + (el.className && el.className.baseVal === undefined ? el.className : '');
    if (OFFER.test(label)) { offers.push(label.slice(0, 60)); continue; }
    if (BLOCK.test(label) || /trailer|preview|rent|buy|purchase|upsell|subscribe/i.test(id)) continue;
    const named = PLAY.test(text) || PLAY.test(el.getAttribute('aria-label') || '') || PLAY.test(el.getAttribute('title') || '');
    const tagged = !text && /(?:^|[-_ ])play(?:[-_ ]?(?:button|btn|icon|cta))?(?:$|[-_ ])/i.test(id + ' ' + (el.getAttribute('aria-label') || ''));
    if (!named && !tagged) continue;
    // The main button: named, large, in the upper part of the page.
    const score = (named ? 4 : 1) + Math.min(3, r.width * r.height / 12000) + (r.top < vh * 0.85 ? 2 : 0) + (/^(?:play|watch|resume)/i.test(text) ? 1 : 0);
    play.push({ el, score, label });
  }
  play.sort((a, b) => b.score - a.score);
  const best = play[0];
  if (!best) return { found: false, offers: offers.length, offer: offers[0] || '' };
  best.el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = best.el.getBoundingClientRect();
  window.__belvederePlay = best.el;
  return { found: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), label: best.label.slice(0, 60), offers: offers.length };
})()`;

// The feature is playing: a large video, moving, or a page asking to pay.
const STATE = `(() => {
  const area = innerWidth * innerHeight;
  const playing = [...document.querySelectorAll('video')].some(v => { const r = v.getBoundingClientRect(); return !v.paused && v.readyState >= 2 && v.currentTime > 0.3 && r.width * r.height > area * 0.45; });
  const text = document.body ? document.body.innerText.slice(0, 3000) : '';
  const paywall = /\\b(?:rent|buy) (?:this )?(?:movie|title|film) |choose (?:a |your )?plan|upgrade (?:your )?plan|subscribe to watch|start (?:your )?free trial|not available (?:to stream|in your)|available to (?:rent|buy)|purchase options|complete (?:your )?purchase/i.test(text);
  return { playing, paywall };
})()`;
const CLICK_FALLBACK = `(() => { const el = window.__belvederePlay; if (el && el.isConnected) { el.click(); return true; } return false; })()`;

// Services whose title page has a Play button Belvedere can press. Netflix and
// Prime Video start a movie from the link itself (see deeplinks).
const SERVICES = new Set(['max', 'disney', 'hulu', 'appletv', 'peacock', 'paramount', 'tubi', 'pluto']);
const enabled = store => (store.get('streaming') || {}).autoPlayMovies !== false;

const PAY_URL = /\/(?:checkout|purchase|buy|rent|signup|sign-up|subscribe|subscription|upgrade|plans?|paywall|offers?|account\/plan|store\/upgrade)(?:[/?#]|$)/i;

function trustedClick(wc, x, y) {
  wc.sendInputEvent({ type: 'mouseMove', x, y });
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
}

// Presses Play on the title page open in `wc`. done(result) is called once:
// { playing: true } or { playing: false, reason }, with the window back on the title page.
function start(wc, { title, titleUrl } = {}, done) {
  const find_ = FIND.replace('__TITLE__', JSON.stringify(String(title || '')));
  let finished = false;
  const pathOf = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return u; } };
  let titlePath = null; // taken once the title page has loaded
  const end = result => { if (finished) return; finished = true; done(result); };
  const run = js => (wc.isDestroyed() ? Promise.resolve(null) : wc.executeJavaScript(js, true).catch(() => null));
  const backToTitle = () => {
    if (wc.isDestroyed() || pathOf(wc.getURL()) === titlePath) return;
    if (wc.navigationHistory && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); else if (titleUrl) wc.loadURL(titleUrl);
  };
  const giveUp = (reason, back) => { if (back) backToTitle(); end({ playing: false, reason }); };

  const begun = Date.now();
  let offersSince = 0, clicks = 0, clickedAt = 0, paywallBefore = false;
  const find = async () => {
    if (finished || wc.isDestroyed()) return;
    if (!titlePath) titlePath = pathOf(wc.getURL());
    if (pathOf(wc.getURL()) !== titlePath) return giveUp('moved', false); // the user went elsewhere
    const r = await run(find_);
    if (finished) return;
    if (r && r.found) {
      paywallBefore = Boolean((await run(STATE) || {}).paywall); // only a newly shown offer counts
      if (finished) return;
      clicks++; clickedAt = Date.now();
      trustedClick(wc, r.x, r.y);
      return setTimeout(watch, 700);
    }
    const now = Date.now();
    if (r && r.offers) { if (!offersSince) offersSince = now; if (now - offersSince > NO_PLAY_MS) return giveUp('offer', false); }
    if (now - begun > FIND_MS) return giveUp('no-button', false);
    setTimeout(find, 700);
  };
  const watch = async () => {
    if (finished || wc.isDestroyed()) return;
    if (PAY_URL.test(wc.getURL())) return giveUp('offer', true);
    const s = await run(STATE);
    if (finished) return;
    if (s && s.playing) return end({ playing: true });
    if (s && s.paywall && !paywallBefore) { wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); return giveUp('offer', true); }
    const now = Date.now();
    // The first click may only have focused the page: once more, as a plain click.
    if (clicks === 1 && now - clickedAt > RETRY_MS && pathOf(wc.getURL()) === titlePath) {
      clicks++;
      await run(CLICK_FALLBACK);
    }
    if (now - clickedAt > PLAY_MS) return giveUp('no-play', true);
    setTimeout(watch, 600);
  };
  const go = () => setTimeout(find, SETTLE_MS);
  // A moment first, so a page Belvedere has just asked for has started loading.
  setTimeout(() => { if (wc.isDestroyed()) return; if (wc.isLoading()) wc.once('did-stop-loading', go); else go(); }, 300);
  return { cancel: () => { finished = true; } };
}

// What the loading screen says when Belvedere leaves the title on its page.
const MESSAGES = {
  offer: 'Not included to stream — opening its page',
  'no-button': 'Opening its page',
  'no-play': 'Didn’t start — opening its page'
};

module.exports = { start, MESSAGES, PAY_URL, SERVICES, enabled };

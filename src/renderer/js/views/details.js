import { h, btn, fmtTime, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { hiddenMessage, flashSaved } from '../core/titles.js';
import { state, isAllowed, activeServices, serviceById, MOVIE_RATINGS, TV_RATINGS, refreshLibrary, refreshProgress, inWatchlist, toggleWatchlist, isHidden, hideFromFeed, onShelf, refreshPhysical } from '../core/state.js';
import { openDiscEditor, openDiscList, withAdmin } from '../components/disc-editor.js';
import { artwork } from '../components/card.js';
import { pinPrompt, toast, openOverlay } from '../core/ui.js';
import { openService } from './services.js';
import { reviewButtons, openPage } from '../components/reviews.js';
import { matureGate, gateKeys, noteGranted } from '../core/gate.js';
import { setRating } from '../components/rating.js';
import { choice } from '../components/controls.js';
import * as router from '../core/router.js';
import { openSourceTitle, sourceButton } from '../components/source-title.js';

// Change source title: search TMDB for the right film or show and use it.
function changeSource(item, shown) {
  const local = item.source === 'local';
  const shelf = !local && item.source === 'physical' ? onShelf(item) : null;
  const target = local ? { source: 'local', ids: item.episodes ? item.episodes.map(e => e.id) : [item.id] }
    : shelf ? { source: 'physical', ids: shelf.entries.map(e => e.id) }
    : { source: 'catalog', type: item.origType || item.type, tmdbId: item.origTmdbId || item.tmdbId, service: item.service };
  openSourceTitle({
    current: `${shown.title}${shown.year ? ` (${shown.year})` : ''}`,
    query: shown.title,
    search: async text => (await api.catalog.search(text)).map(r => ({ ...r, key: `${r.type}-${r.tmdbId}`, sub: r.type === 'tv' ? 'Series' : 'Movie' })),
    pick: async r => {
      const res = await withAdmin(() => api.titles.fix(target, { type: r.type, tmdbId: r.tmdbId }));
      if (res === undefined) return; // PIN not given
      if (local) { await refreshLibrary(); const show = item.episodes ? { ...item, episodes: item.episodes.map(e => state.library.items.find(i => i.id === e.id) || e) } : state.library.items.find(i => i.id === item.id); router.go('details', { item: show || item }, { replace: true }); return; }
      if (shelf) await refreshPhysical();
      const hand = res.source === 'catalog' && !res.undone;
      router.go('details', { item: { id: `${r.type}-${r.tmdbId}`, source: shelf ? 'physical' : 'catalog', type: r.type, tmdbId: r.tmdbId, title: r.title, year: r.year, poster: r.poster, service: item.service,
        ...(hand ? { origType: target.type, origTmdbId: target.tmdbId, matchedByHand: true } : {}) } }, { replace: true });
    }
  });
}

// Back to the title the card had before it was matched by hand.
async function undoMatch(item) {
  const target = { source: 'catalog', type: item.origType, tmdbId: item.origTmdbId, service: item.service };
  try { if (await withAdmin(() => api.titles.fix(target, { type: item.origType, tmdbId: item.origTmdbId })) === undefined) return; }
  catch { toast('Could not undo the match.', { error: true }); return; }
  toast('Match undone');
  router.go('details', { item: { id: `${item.origType}-${item.origTmdbId}`, source: 'catalog', type: item.origType, tmdbId: item.origTmdbId, service: item.service, title: item.title } }, { replace: true });
}

// "My List" toggle shared by streaming and local titles.
function listButton(item) {
  const b = btn(inWatchlist(item) ? 'In My List' : 'My List', { cls: 'ghost lg', icon: icon(inWatchlist(item) ? 'check' : 'plus') });
  b.dataset.listButton = ''; // the Save to My List quick button presses this on a title's page
  b.addEventListener('click', async () => {
    const on = await toggleWatchlist(item).catch(() => null);
    if (on === null) return toast('Could not update My List.', { error: true });
    b.replaceChildren(icon(on ? 'check' : 'plus'), h('span', on ? 'In My List' : 'My List'));
    toast(on ? 'Added to My List' : 'Removed from My List');
    flashSaved(b.closest('.view') && b.closest('.view').querySelector('.card-art'), on);
  });
  return b;
}

// Takes a title off Home, Discover and Search for this profile; Settings → Hidden titles brings it back.
function hideButton(item) {
  if (isHidden(item)) return null;
  return btn('Hide from feed', { cls: 'ghost lg', icon: icon('eyeOff'), onClick: async () => {
    try { await hideFromFeed(item); }
    catch { return toast('Could not hide this title.', { error: true }); }
    toast(hiddenMessage(item));
    if (!router.back()) router.go('home', {}, { root: true });
  } });
}

// Runtime as "2h 4m", and when it would end if started now, from the PC clock.
// The end time stays current while the page is open.
const fmtRuntime = min => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}` : `${min} min`);
function endsAt(minutes) {
  if (!minutes || minutes <= 0) return null;
  const el = h('span.ends-at');
  const paint = () => {
    const end = new Date(Date.now() + minutes * 60000);
    el.textContent = `Ends ${end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  };
  paint();
  const timer = setInterval(() => { if (!el.isConnected) clearInterval(timer); else paint(); }, 15000); // on the page by then
  return el;
}

const sepLine = parts => h('div.meta-line', parts.filter(Boolean).flatMap((m, i) => i ? [h('span.sep'), typeof m === 'string' ? h('span', m) : m] : [typeof m === 'string' ? h('span', m) : m]));

// Unlocks a title above the profile's limit; also counts as the mature-title PIN.
async function unlock(item) {
  const keys = gateKeys(item);
  const pin = await pinPrompt({ title: 'Parental controls', message: 'Enter the settings PIN to allow this title.', verify: async p => { try { await api.parental.allowMature(p, keys); return true; } catch { return false; } } });
  if (pin) noteGranted(item);
  return Boolean(pin);
}

async function launch(serviceId, detail) {
  if (!(await matureGate(detail))) return;
  openService(serviceId, { item: { title: detail.title, year: detail.year, type: detail.type, tmdbId: detail.tmdbId, poster: detail.poster } });
}

// Included = part of a subscription, free, or free with ads. Rentals and
// purchases are kept out of the way, behind the "Rent or buy" menu.
const INCLUDED_KINDS = ['flatrate', 'free', 'ads'];
const KIND_LABEL = { flatrate: 'Subscription', free: 'Free', ads: 'Free with ads', rent: 'Rent', buy: 'Buy' };

function offerGroups(detail, kinds) {
  const mine = new Set(activeServices().map(s => s.id));
  const groups = new Map();
  for (const o of detail.offers.filter(o => kinds.includes(o.kind))) {
    const label = KIND_LABEL[o.kind] || o.label;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(o);
  }
  return h('div.offer-groups', [...groups].map(([label, offers]) =>
    h('div.offer-group', { 'data-nav-group': '' }, h('span.offer-label', label), h('div.offer-list', offers.map(o => {
      const svc = o.serviceId && serviceById(o.serviceId);
      const usable = svc && mine.has(svc.id);
      const logo = o.logo ? h('img', { src: o.logo, alt: '' }) : h('span.logo', { style: { background: svc ? svc.color : 'var(--surface-4)' } }, o.providerName.slice(0, 1));
      return usable
        ? h('button.offer', { 'data-nav': '', type: 'button', on: { click: () => launch(svc.id, detail) } }, logo, h('span.offer-name', o.providerName))
        : h('span.offer.inactive', logo, h('span.offer-name', o.providerName));
    })))));
}

const rentals = detail => detail.offers.filter(o => !INCLUDED_KINDS.includes(o.kind));

function rentalMenu(detail) {
  const ov = openOverlay(h('div.modal.wide',
    h('h3', 'Rent or buy'),
    h('p', `${detail.title} is also available to rent or buy. These cost extra and are not part of your subscriptions.`),
    offerGroups(detail, ['rent', 'buy']),
    h('div.btn-row', btn('Close', { cls: 'accent', onClick: () => ov.close(), attrs: { 'data-nav-autofocus': '' } }))));
}

function offersBlock(detail) {
  const included = detail.offers.filter(o => INCLUDED_KINDS.includes(o.kind));
  return included.length
    ? offerGroups(detail, INCLUDED_KINDS)
    : h('p', rentals(detail).length ? 'Not included with any subscription or free service. It may be available to rent or buy.' : 'No streaming availability found in your region.');
}

async function streamDetails(el, item) {
  el.append(h('div.loading', h('div.spinner')));
  let d;
  try { d = await api.catalog.details(item.type, item.tmdbId); }
  catch { d = { ...item, offers: [], genres: [] }; }
  el.replaceChildren();
  let allowed = isAllowed({ ...d, source: d.rating ? 'catalog' : 'stream' });
  // The main Watch button only ever points at something you can watch at no extra cost.
  // It is the service the card named, when the title is really there, so the card and this page agree.
  const watchable = o => INCLUDED_KINDS.includes(o.kind) && activeServices().some(s => s.id === o.serviceId);
  const mine = activeServices().map(s => s.id); // in priority order
  // A card matched by hand stays on the service it came from, even before the
  // catalog lists the new title there (a series that has just come out).
  // A show not yet in the listings, made by one of your services: that service.
  const listed = d.offers.some(o => INCLUDED_KINDS.includes(o.kind) && activeServices().some(s => s.id === o.serviceId));
  const network = !listed && (d.networkServices || []).find(id => activeServices().some(s => s.id === id));
  const handService = item.matchedByHand && item.service && activeServices().some(s => s.id === item.service) ? { serviceId: item.service, kind: 'flatrate' }
    : network ? { serviceId: network, kind: 'flatrate', network: true } : null;
  const primary = d.offers.find(o => watchable(o) && o.serviceId === item.service)
    || d.offers.filter(watchable).sort((a, b) => mine.indexOf(a.serviceId) - mine.indexOf(b.serviceId))[0]
    || handService;
  const paint = () => {
    // A disc on the shelf comes first; streaming is then the alternative.
    const shelf = onShelf(item) || onShelf(d);
    const repaint = () => { el.replaceChildren(); paint(); };
    const discButton = shelf
      ? btn(shelf.entries.length > 1 ? 'Discs' : 'Edit disc', { cls: 'lg', icon: icon('disc'), attrs: primary ? {} : { 'data-nav-autofocus': '' }, onClick: () => shelf.entries.length > 1 ? openDiscList(shelf, repaint) : openDiscEditor({ entry: shelf.entries[0], onDone: r => r?.removed ? router.back() : repaint() }) })
      : btn('Add to shelf', { cls: 'ghost lg', icon: icon('disc'), onClick: () => openDiscEditor({ prefill: { label: d.title, typeHint: d.type, match: { type: d.type, tmdbId: d.tmdbId, title: d.title, year: d.year } }, onDone: repaint }) });
    const actions = allowed
      ? h('div.btn-row', { 'data-nav-group': '' },
          primary ? btn(shelf ? `Also on ${serviceById(primary.serviceId).name}` : `Watch on ${serviceById(primary.serviceId).name}`, { cls: shelf ? 'lg' : 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => launch(primary.serviceId, d) }) : null,
          discButton,
          listButton(item),
          hideButton(item),
          rentals(d).length ? btn(`Rent or buy (${rentals(d).length})`, { cls: 'ghost lg', icon: icon('menu'), onClick: () => rentalMenu(d) }) : null,
          d.justWatchLink ? btn('All options', { cls: 'ghost lg', icon: icon('globe'), onClick: () => openPage({ url: d.justWatchLink, title: d.title, kicker: 'Where to watch' }) }) : null)
      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' } },
          h('div.lock-note', icon('lock'), `Rated ${d.rating || 'unrated'}, which is above this profile’s limit.`),
          h('div.btn-row', btn('Unlock with PIN', { cls: 'lg', icon: icon('unlock'), attrs: { 'data-nav-autofocus': '' }, onClick: async () => { if (await unlock(d)) { allowed = true; el.replaceChildren(); paint(); } } }),
            btn('Back', { cls: 'ghost lg', icon: icon('back'), onClick: () => router.back() })));
    add(el,
      d.backdrop ? h('div.details-bg', { style: { backgroundImage: `url("${d.backdrop}")` } }) : null,
      h('div.details-body',
        artwork(d),
        h('div.details-info',
          h('h1', d.title),
          d.tagline ? h('div.tagline', d.tagline) : null,
          sepLine([d.year && String(d.year), d.rating && h('span.badge', d.rating), d.runtime && (d.type === 'tv' ? `${fmtRuntime(d.runtime)} episodes` : fmtRuntime(d.runtime)), endsAt(d.runtime), d.seasons && `${d.seasons} season${d.seasons > 1 ? 's' : ''}`, d.score && `★ ${d.score}`]),
          d.genres?.length ? h('div.meta-line', { style: { color: 'var(--text-3)' } }, d.genres.join(', ')) : null,
          d.overview ? h('p', d.overview) : null,
          shelfNote(onShelf(item) || onShelf(d)),
          actions,
          allowed ? h('div.section-label', 'Where to watch') : null,
          allowed ? (handService && !d.offers.some(o => INCLUDED_KINDS.includes(o.kind)) ? h('p', handService.network ? `Made for ${serviceById(handService.serviceId).name}; not yet in the streaming listings.` : `On ${serviceById(item.service).name} (matched by hand; not yet in the streaming listings).`) : offersBlock(d)) : null,
          h('div.section-label', 'Content reviews'),
          reviewButtons(d),
          h('div.btn-row.source-row', { 'data-nav-group': '' }, sourceButton(() => changeSource(item, d)),
            item.matchedByHand ? btn('Undo match', { cls: 'ghost', icon: icon('rewind'), onClick: () => undoMatch(item) }) : null))));
    requestAnimationFrame(() => (el.querySelector('[data-nav-autofocus]') || el.querySelector('[data-nav]'))?.focus());
  };
  paint();
}

async function markWatched(item, watched) {
  const p = state.progress[item.id] || {};
  await api.progress.set(item.id, { position: 0, duration: p.duration || 0, watched });
  await refreshProgress();
  toast(watched ? 'Marked as watched' : 'Marked as unwatched');
}

function localDetails(el, item) {
  let allowed = isAllowed(item);
  const prog = state.progress[item.id];
  const meta = item.meta || (item.episodes || []).find(e => e.meta)?.meta || {};
  const play = (target, fromStart) => router.go('player', { item: target, fromStart });
  // Length from playback (once played) or the catalog match; the end time counts
  // from where a resume would start.
  const runtimeMin = prog && prog.duration ? Math.round(prog.duration / 60) : meta.runtime || null;
  const leftMin = prog && prog.duration && prog.position > 30 && !prog.watched ? Math.max(1, Math.round((prog.duration - prog.position) / 60)) : runtimeMin;
  const paint = () => {
    el.replaceChildren();
    const isShow = Boolean(item.episodes);
    const actions = !allowed
      ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' } },
          h('div.lock-note', icon('lock'), item.rating ? `Rated ${item.rating}, above this profile’s limit.` : 'Unrated titles are hidden for this profile.'),
          h('div.btn-row', btn('Unlock with PIN', { cls: 'lg', icon: icon('unlock'), attrs: { 'data-nav-autofocus': '' }, onClick: async () => { if (await unlock(item)) { allowed = true; paint(); } } }),
            btn('Age rating', { cls: 'ghost lg', icon: icon('shield'), onClick: () => setRating(item, r => { item.rating = r; allowed = isAllowed(item); paint(); }) })))
      : h('div.btn-row', { 'data-nav-group': '' },
          isShow
            ? btn('Play first episode', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => play(item.episodes[0]) })
            : btn(prog && prog.position > 30 ? `Resume from ${fmtTime(prog.position)}` : 'Play', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => play(item) }),
          !isShow && prog && prog.position > 30 ? btn('Start over', { cls: 'lg', icon: icon('rewind'), onClick: () => play(item, true) }) : null,
          listButton(item),
          !isShow ? btn(prog?.watched ? 'Watched' : 'Mark watched', { cls: 'ghost lg', icon: icon(prog?.watched ? 'check' : 'eye'), onClick: async () => { await markWatched(item, !prog?.watched); localDetails(el, item); } }) : null,
          btn('Age rating', { cls: 'ghost lg', icon: icon('shield'), onClick: () => setRating(item, r => { item.rating = r; paint(); }) }),
          hideButton(item));
    add(el, meta.backdrop ? h('div.details-bg', { style: { backgroundImage: `url("${meta.backdrop}")` } }) : null);
    add(el, h('div.details-body',
      artwork(item),
      h('div.details-info',
        h('h1', (meta.user && meta.title) || item.title),
        sepLine([(item.year || meta.year) && String(item.year || meta.year), h('span.badge', item.rating || 'Unrated'), isShow ? item.sub : 'Local file',
          !isShow && runtimeMin && fmtRuntime(runtimeMin), !isShow && endsAt(leftMin), meta.score && `★ ${meta.score}`]),
        meta.genres?.length ? h('div.meta-line', { style: { color: 'var(--text-3)' } }, meta.genres.join(', ')) : null,
        meta.overview ? h('p', meta.overview) : null,
        !isShow && item.path ? h('p.file-path', item.offline ? `${item.path} (drive not connected)` : item.path) : null,
        actions,
        h('div.section-label', 'Content reviews'),
        reviewButtons({ ...item, year: item.year || meta.year }),
        h('div.btn-row.source-row', { 'data-nav-group': '' }, sourceButton(() => changeSource(item, { title: meta.title || item.title, year: meta.year || item.year }))),
        isShow && allowed ? h('div.section-label', 'Episodes') : null,
        isShow && allowed ? h('div.episode-list', { 'data-nav-group': '' }, item.episodes.map(ep => {
          const p = state.progress[ep.id];
          return h('button.episode', { 'data-nav': '', type: 'button', on: { click: () => play(ep) } },
            h('span.num', `S${ep.season} · E${ep.episode}`), h('span.t', `Episode ${ep.episode}`),
            p && p.duration ? h('span', { style: { color: 'var(--text-3)', fontSize: 'var(--fs-sm)' } }, `${Math.round((p.position / p.duration) * 100)}%`) : null,
            icon('play'));
        })) : null)));
    requestAnimationFrame(() => (el.querySelector('[data-nav-autofocus]') || el.querySelector('[data-nav]'))?.focus());
  };
  paint();
}

// "On your shelf: Blu-ray, DVD · Season 1, Season 2", with any notes.
function shelfNote(shelf) {
  if (!shelf) return null;
  const notes = shelf.entries.map(e => e.note).filter(Boolean);
  return h('div.shelf-note', icon('disc'),
    h('div', h('strong', `On your shelf · ${shelf.formats.join(', ') || 'Disc'}`),
      shelf.discs ? h('span', shelf.discs) : null,
      notes.length ? h('span', notes.join(' · ')) : null));
}

// A disc that isn't matched to a TMDB title yet: what was typed, and a way to match it.
function discDetails(el, item) {
  const entry = item.entries[0];
  const paint = () => {
    el.replaceChildren();
    add(el, h('div.details-body',
      artwork(item),
      h('div.details-info',
        h('h1', item.title),
        sepLine([item.year && String(item.year), item.type === 'tv' ? 'Show' : 'Movie']),
        shelfNote(item),
        h('p', { style: { color: 'var(--text-3)' } }, item.matching
          ? 'Looking this disc up on TMDB. Artwork, ratings and details appear once it is matched.'
          : 'This disc isn’t matched to a title yet. Match it to show its artwork, rating and details, and to include it in Discover.'),
        h('div.btn-row', { 'data-nav-group': '' },
          btn('Match title', { cls: 'primary lg', icon: icon('search'), attrs: { 'data-nav-autofocus': '' }, onClick: () => openDiscEditor({ entry, onDone: done }) }),
          btn('Edit disc', { cls: 'lg', icon: icon('disc'), onClick: () => openDiscEditor({ entry, onDone: done }) }),
          listButton(item),
          hideButton(item)))));
    requestAnimationFrame(() => el.querySelector('[data-nav-autofocus]')?.focus());
  };
  // After a change, show the title as it now is (matched, edited or removed).
  const done = async r => {
    await refreshPhysical();
    if (r?.removed) { router.back(); return; }
    const now = state.physical.items.find(e => e.id === entry.id);
    if (now && now.tmdbId && /auto|user/.test(now.match)) router.go('details', { item: { id: `${now.type}-${now.tmdbId}`, source: 'physical', type: now.type, tmdbId: now.tmdbId, title: now.title } }, { replace: true });
    else if (now) { item.title = now.label; item.type = now.typeHint || item.type; item.entries = [now]; paint(); }
  };
  paint();
}

export async function render(el, { item }) {
  el.append(h('div.details'));
  const body = el.firstChild;
  if (item.source === 'physical' && !item.tmdbId) discDetails(body, item);
  else if (item.source === 'local') localDetails(body, item);
  else {
    // A service's card matched by hand to another title: open that one. Not for a
    // disc on the shelf (it has its own match) or a title already redirected.
    if (item.source !== 'physical' && !item.matchedByHand && item.tmdbId) {
      const fixes = await api.titles.fixes().catch(() => ({}));
      const own = `${item.type}:${item.tmdbId}`;
      const fix = (item.service && fixes[`${item.service}|${own}`]) || fixes[own];
      if (fix && !(fix.type === item.type && fix.tmdbId === item.tmdbId)) item = { ...item, id: `${fix.type}-${fix.tmdbId}`, type: fix.type, tmdbId: fix.tmdbId, origType: item.type, origTmdbId: item.tmdbId, matchedByHand: true };
    }
    await streamDetails(body, item);
  }
}

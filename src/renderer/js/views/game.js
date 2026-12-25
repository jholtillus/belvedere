// A game's page: its box art, what IGDB knows about it, Play, and Change source
// title (when IGDB matched the file to the wrong game).
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { toast, pinPrompt } from '../core/ui.js';
import { openSourceTitle, sourceButton } from '../components/source-title.js';
import * as padmode from '../core/padmode.js';
import * as router from '../core/router.js';
import { openOverlay } from '../core/ui.js';
import { openService } from './services.js';
import * as input from '../core/input.js';
import * as focus from '../core/focus.js';

// Screenshots and artwork full screen: Left and Right move through them, Back closes.
function viewer(pics, start) {
  let i = start;
  const image = h('img.game-viewer-img', { alt: '' });
  const count = h('span.game-viewer-count');
  const show = k => { i = (k + pics.length) % pics.length; image.src = pics[i].full; count.textContent = `${i + 1} / ${pics.length}`; };
  const close = btn('Close', { cls: 'sm', icon: icon('x'), onClick: () => ov.close() });
  const ov = openOverlay(h('div.game-viewer', image,
    h('div.game-viewer-bar', { 'data-nav-group': '' },
      btn('', { cls: 'icon ghost', icon: icon('back'), attrs: { 'aria-label': 'Previous' }, onClick: () => show(i - 1) }), count,
      btn('', { cls: 'icon ghost', icon: icon('arrowRight'), attrs: { 'aria-label': 'Next' }, onClick: () => show(i + 1) }), close)),
    { onClose: () => release() });
  const release = input.pushHandler(action => {
    if (action === 'left') { show(i - 1); return true; }
    if (action === 'right') { show(i + 1); return true; }
    return false;
  });
  show(i);
  focus.focus(close, { scroll: false });
}

function mediaRow(title, items, card) {
  if (!items.length) return null;
  return h('section.row.game-media',
    h('div.row-head', h('h3', title), h('span.sub', String(items.length))),
    h('div.row-track', { 'data-nav-group': '' }, items.map(card)));
}

// The page's background moves slowly through the game's artwork and screenshots.
function rotateBackdrop(el, pics) {
  if (!pics.length) return;
  const layers = [el.querySelector('.details-bg') || h('div.details-bg'), h('div.details-bg', { style: { opacity: 0 } })];
  if (!layers[0].isConnected) el.prepend(layers[0]);
  layers[0].after(layers[1]);
  for (const l of layers) l.classList.add('game-bg');
  let k = 0, front = 0;
  const next = () => {
    const back = 1 - front, pic = pics[k++ % pics.length];
    const im = new Image();
    im.onload = () => {
      if (!el.isConnected) return;
      layers[back].style.backgroundImage = `url("${pic.full}")`;
      layers[back].style.opacity = ''; layers[front].style.opacity = 0; front = back;
    };
    im.src = pic.full;
  };
  next();
  const timer = setInterval(() => { if (!el.isConnected) clearInterval(timer); else if (!document.hidden && document.hasFocus()) next(); }, 12000);
}

// A locked game: the settings PIN opens its page (and lets it play) for a while.
export async function unlockGame(gameId, label) {
  const pin = await pinPrompt({
    title: 'Game locked',
    message: `${label} is locked. Enter the settings PIN to open it.`,
    verify: async v => { try { await api.games.unlockPlay(gameId, v); return true; } catch (e) { if (e.code === 'NO_PIN' || /settings PIN first/.test(e.message || '')) { toast(e.message, { error: true }); return true; } return false; } }
  });
  return Boolean(pin);
}

export async function startGame(system, gameId, label) {
  try {
    await api.games.launch(system, gameId);
    toast(`Starting ${label}. Hold View + Menu on the controller for the game menu.`);
  } catch (e) {
    // The page was opened long ago: the PIN again, then start.
    if (e.code === 'GAME_LOCKED' || /is locked/.test(e.message || '')) { if (await unlockGame(gameId, label)) return startGame(system, gameId, label); return; }
    toast(e.message || 'The game couldn’t start.', { error: true });
  }
}

// Lock or unlock the game with the settings PIN, from any profile. A locked game
// asks for the PIN each time it starts, on every profile.
function lockButton(g) {
  const b = btn('', { cls: 'lg', icon: icon(g.locked ? 'unlock' : 'lock') });
  const paint = () => {
    b.replaceChildren(icon(g.locked ? 'unlock' : 'lock'), document.createTextNode(g.locked ? 'Unlock' : 'Lock'));
    b.setAttribute('aria-label', g.locked ? `Unlock ${g.title}` : `Lock ${g.title}`);
    document.querySelector('.game-lock-tag')?.classList.toggle('hidden', !g.locked);
  };
  b.addEventListener('click', async () => {
    const on = !g.locked;
    let missing = null;
    const pin = await pinPrompt({
      title: on ? 'Lock game' : 'Unlock game',
      message: on ? `Enter the settings PIN to lock ${g.title} on every profile.` : `Enter the settings PIN to unlock ${g.title}.`,
      verify: async v => { try { g.locked = await api.games.setLock(g.id, on, v); return true; } catch (e) { if (/settings PIN first/.test(e.message || '')) { missing = e.message; return true; } return false; } }
    });
    if (missing) { toast(missing, { error: true }); return; }
    if (!pin) return;
    paint();
    toast(g.locked ? `${g.title} is locked on every profile.` : `${g.title} is unlocked.`);
  });
  paint();
  return b;
}

export async function render(el, { id }) {
  el.append(h('div.loading', h('div.spinner')));
  let g;
  try { g = await api.games.details(id); }
  catch (e) {
    if ((e.code === 'GAME_LOCKED' || /is locked/.test(e.message || '')) && await unlockGame(id, 'This game')) { el.replaceChildren(); return render(el, { id }); }
    if (e.code === 'GAME_LOCKED' || /is locked/.test(e.message || '')) { router.back(); return; }
    el.replaceChildren(h('div.empty', icon('gamepad'), h('h3', 'Game not found'), h('p', e.message || ''))); return; }
  el.replaceChildren();
  const art = g.cover
    ? h('img', { src: g.cover, alt: '' })
    : h('div.game-placeholder', { style: { background: `linear-gradient(160deg, #2a2f3a, ${g.systemColor} 140%)` } }, h('span', g.title));
  const meta = [g.year, g.systemName, g.developer, g.rating ? `★ ${g.rating.toFixed(1)}` : null].filter(Boolean);
  const change = () => {
    if (!g.hasKeys) { toast('Add your Twitch keys in Settings → Games to look up games.', { error: true }); return; }
    openSourceTitle({
      current: g.matched ? `${g.title}${g.year ? ` (${g.year})` : ''}` : `nothing yet (the file ${g.file})`,
      query: g.matched ? g.title : g.fileTitle,
      search: async text => (await api.games.search(id, text)).map(r => ({ key: r.igdbId, title: r.name, year: r.year, poster: r.cover, sub: r.onSystem ? g.systemName : 'Other systems', igdbId: r.igdbId })),
      pick: async r => { await api.games.setMatch(id, r.none ? null : r.igdbId); router.go('game', { id }, { replace: true }); },
      extra: { label: 'Use the file name instead', result: { none: true, title: 'the file name' } }
    });
  };
  add(el, h('div.details.game-details',
    g.backdrop ? h('div.details-bg', { style: { backgroundImage: `url("${g.backdrop}")` } }) : null,
    h('div.details-body',
      h('div.card-art.game-art.game-poster', art),
      h('div.details-info',
        h('span.hero-kicker', g.systemName, h('span.game-lock-tag', { class: g.locked ? '' : 'hidden' }, icon('lock'), 'Locked')),
        h('h1', g.title),
        h('div.meta-line', meta.flatMap((m, i) => i ? [h('span.sep'), h('span', String(m))] : [h('span', String(m))])),
        g.genres.length ? h('div.genre-line', g.genres.join(' · ')) : null,
        g.summary ? h('p.overview', g.summary) : !g.hasKeys ? h('p.overview', 'Add your Twitch keys in Settings → Games for box art and a description.') : null,
        h('div.btn-row', { 'data-nav-group': '' },
          btn('Play', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => (padmode.needsController() ? toast('Connect a game controller and press any button on it to play.', { error: true }) : startGame(g.system, g.id, g.title)) }),
          lockButton(g)),
        h('div.btn-row.source-row', { 'data-nav-group': '' }, sourceButton(change)),
        h('p.game-file', `${g.emulator} · ${g.file}`))),
    h('div.game-media-slot')));

  // Screenshots, artwork and trailers from IGDB, once they arrive.
  if (!g.igdbId) return;
  const media = await api.games.media(id).catch(() => null);
  const slot = el.querySelector('.game-media-slot');
  if (!media || !slot || !el.isConnected) return;
  const pics = [...media.screenshots, ...media.artworks];
  rotateBackdrop(el.querySelector('.game-details'), [...media.artworks, ...media.screenshots]);
  const picCard = (p, n) => h('button.card.card-video.card-shot', { 'data-nav': '', type: 'button', 'aria-label': `Picture ${n + 1} of ${pics.length}`, on: { click: () => viewer(pics, n) } },
    h('div.card-art', h('img', { src: p.thumb, alt: '', loading: 'lazy', decoding: 'async' })));
  const videoCard = v => h('button.card.card-video', { 'data-nav': '', type: 'button', 'aria-label': v.name, on: { click: () => openService('youtube', { url: v.url }) } },
    h('div.card-art', h('img', { src: v.thumb, alt: '', loading: 'lazy', decoding: 'async' }), h('span.card-play', icon('play'))),
    h('div.card-meta', h('div.card-title', { title: v.name }, v.name)));
  slot.replaceWith(...[
    mediaRow('Trailers', media.videos, videoCard),
    mediaRow('Screenshots', media.screenshots, (p, n) => picCard(p, n)),
    mediaRow('Artwork', media.artworks, (p, n) => picCard(p, media.screenshots.length + n))
  ].filter(Boolean));
}

// A game's page: its box art, what IGDB knows about it, Play, and Change source
// title (when IGDB matched the file to the wrong game).
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { toast } from '../core/ui.js';
import { openSourceTitle, sourceButton } from '../components/source-title.js';
import * as padmode from '../core/padmode.js';
import * as router from '../core/router.js';

export async function startGame(system, gameId, label) {
  try {
    await api.games.launch(system, gameId);
    toast(`Starting ${label}. Hold View + Menu on the controller to quit.`);
  } catch (e) { toast(e.message || 'The game couldn’t start.', { error: true }); }
}

export async function render(el, { id }) {
  el.append(h('div.loading', h('div.spinner')));
  let g;
  try { g = await api.games.details(id); }
  catch (e) { el.replaceChildren(h('div.empty', icon('gamepad'), h('h3', 'Game not found'), h('p', e.message || ''))); return; }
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
        h('span.hero-kicker', g.systemName),
        h('h1', g.title),
        h('div.meta-line', meta.flatMap((m, i) => i ? [h('span.sep'), h('span', String(m))] : [h('span', String(m))])),
        g.genres.length ? h('div.genre-line', g.genres.join(' · ')) : null,
        g.summary ? h('p.overview', g.summary) : !g.hasKeys ? h('p.overview', 'Add your Twitch keys in Settings → Games for box art and a description.') : null,
        h('div.btn-row', { 'data-nav-group': '' },
          btn('Play', { cls: 'primary lg', icon: icon('play'), attrs: { 'data-nav-autofocus': '' }, onClick: () => (padmode.needsController() ? toast('Connect a game controller and press any button on it to play.', { error: true }) : startGame(g.system, g.id, g.title)) })),
        h('div.btn-row.source-row', { 'data-nav-group': '' }, sourceButton(change)),
        h('p.game-file', `${g.emulator} · ${g.file}`)))));
}

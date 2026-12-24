// The Games tab: a row per system, the system on the left and its games to the
// right, in the order of their names. Choosing a game starts its emulator with
// it, full screen on Belvedere's screen; choosing the system opens the emulator
// on its own. Holding View + Menu on the controller quits the game.
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { toast } from '../core/ui.js';
import * as router from '../core/router.js';

const hue = text => [...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

let playing = null; // { system, title } while an emulator is open
const listeners = new Set();
if (api.games && api.games.onState) api.games.onState(st => { playing = st.running ? st : null; for (const fn of listeners) fn(); });

async function start(system, game, label) {
  try {
    await api.games.launch(system.id, game ? game.id : null);
    toast(`Starting ${label}. Hold View + Menu on the controller to quit.`);
  } catch (e) { toast(e.message || 'The game couldn’t start.', { error: true }); }
}

function gameCard(system, g) {
  const art = h('div.card-art.game-art', { style: { '--sys': system.color } });
  if (g.cover) {
    const img = h('img', { src: g.cover, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(placeholder(system, g)), { once: true });
    art.append(img);
  } else art.append(placeholder(system, g));
  return h('button.card.card-game', { 'data-nav': '', type: 'button', 'aria-label': `${g.title}, ${system.name}`, on: { click: () => start(system, g, g.title) } },
    art, h('div.card-meta', h('div.card-title', { title: g.title }, g.title), h('div.card-sub', h('span.dot', { style: { background: system.color } }), h('span', system.name))));
}
const placeholder = (system, g) => h('div.game-placeholder', { style: { background: `linear-gradient(160deg, hsl(${hue(g.title)} 30% 26%), ${system.color} 140%)` } }, h('span', g.title));

function systemTile(system) {
  const pic = system.icon ? h('img.game-sys-icon', { src: system.icon, alt: '' }) : h('span.game-sys-icon', icon('gamepad'));
  const sub = !system.found ? 'Folder not found' : !system.ready ? `${system.emulator} not found` : `${system.games.length} game${system.games.length === 1 ? '' : 's'} · ${system.emulator}`;
  return h('div.game-sys', { 'data-nav-group': '' },
    h('button.game-sys-tile', {
      'data-nav': '', type: 'button', style: { '--sys': system.color }, 'aria-label': `${system.full}. ${system.canOpenAlone ? `Open ${system.emulator}` : sub}`,
      on: { click: () => system.ready && system.canOpenAlone ? start(system, null, system.emulator) : toast(system.ready ? `${system.emulator} needs a game to start: choose one on the right.` : sub, { error: !system.ready }) }
    }, pic, h('strong', system.name), h('span', sub)));
}

function systemRow(system) {
  const games = system.games.map(g => gameCard(system, g));
  return h('section.row.game-row',
    systemTile(system),
    games.length
      ? h('div.row-track', { 'data-nav-group': '' }, games)
      : h('div.game-empty', system.found ? `No games yet. Put ${system.name} games in ${system.folder}.` : `Make the folder ${system.folder} to add ${system.name} games.`));
}

export async function render(el) {
  const body = h('div');
  const banner = h('div.game-playing', { hidden: true });
  const refresh = btn('Refresh', { cls: 'ghost', icon: icon('refresh'), onClick: () => paint(true) });
  add(el, h('header.page-head', h('h1', 'Games'), h('span.sub', 'Your systems and games'), h('span.spacer'), refresh), banner, body);

  const paintBanner = () => {
    banner.hidden = !playing;
    if (playing) banner.replaceChildren(icon('gamepad'), h('span', `Playing ${playing.title}`), h('span.sub', 'Hold View + Menu on the controller to quit'),
      h('span.spacer'), h('div', { 'data-nav-group': '' }, btn('Quit game', { cls: 'sm', icon: icon('x'), onClick: () => api.games.quit() })));
  };
  listeners.add(paintBanner);
  const st = await api.games.status().catch(() => null);
  if (st && st.running) playing = { running: true, ...st.running };
  paintBanner();

  async function paint(fresh = false) {
    body.replaceChildren(h('div.loading', h('div.spinner')));
    const systems = await api.games.list({ refresh: fresh }).catch(() => []);
    if (!el.isConnected) return;
    if (!systems.some(s => s.found)) {
      body.replaceChildren(h('div.empty', icon('gamepad'), h('h3', 'No systems found'),
        h('p', `Belvedere looks for a folder per system in ${st ? st.root : 'C:\\emulation'} (system_nes, system_n64, system_gba, system_xbox), each with its emulator and games.`),
        h('div.btn-row', btn('Games settings', { cls: 'accent', icon: icon('settings'), onClick: () => router.go('settings', { section: 'games' }) }))));
      return;
    }
    body.replaceChildren(...systems.filter(s => s.found).map(systemRow));
  }
  await paint();
  return () => listeners.delete(paintBanner);
}

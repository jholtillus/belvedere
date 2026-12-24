// The Games tab: a row per system, the system on the left and its games to the
// right, in the order of their names. Choosing a game opens its page (Play,
// Change source title); choosing the system opens the emulator on its own.
// Holding View + Menu on the controller quits the game. Games need a game
// controller: with Belvedere set to the remote, the tab waits for one.
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { toast } from '../core/ui.js';
import * as router from '../core/router.js';
import * as padmode from '../core/padmode.js';
import * as focus from '../core/focus.js';
import { startGame } from './game.js';

const hue = text => [...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

let playing = null; // { system, title } while an emulator is open
const listeners = new Set();
if (api.games && api.games.onState) api.games.onState(st => { playing = st.running ? st : null; for (const fn of listeners) fn(); });

const start = (system, game, label) => startGame(system.id, game ? game.id : null, label);

function gameCard(system, g) {
  const art = h('div.card-art.game-art', { style: { '--sys': system.color } });
  if (g.cover) {
    const img = h('img', { src: g.cover, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(placeholder(system, g)), { once: true });
    art.append(img);
  } else art.append(placeholder(system, g));
  return h('button.card.card-game', { 'data-nav': '', type: 'button', 'aria-label': `${g.title}, ${system.name}`, on: { click: () => router.go('game', { id: g.id }) } },
    art, h('div.card-meta', h('div.card-title', { title: g.title }, g.title), h('div.card-sub', h('span.dot', { style: { background: system.color } }), h('span', [g.year, system.name].filter(Boolean).join(' · ')))));
}
const placeholder = (system, g) => h('div.game-placeholder', { style: { background: `linear-gradient(160deg, hsl(${hue(g.title)} 30% 26%), ${system.color} 140%)` } }, h('span', g.title));

function systemTile(system) {
  const pic = system.icon ? h('img.game-sys-icon', { src: system.icon, alt: '' }) : h('span.game-sys-icon', icon('gamepad'));
  const sub = !system.found ? 'Folder not found' : !system.ready ? `${system.emulator} not found` : `${system.games.length} game${system.games.length === 1 ? '' : 's'} · ${system.emulator}`;
  return h('div.game-sys', { 'data-nav-group': '' },
    h('button.game-sys-tile', {
      'data-nav': '', type: 'button', style: { '--sys': system.color }, 'aria-label': `${system.full}. ${system.canOpenAlone ? `Open ${system.emulator}` : sub}`,
      on: { click: () => padmode.needsController() ? null : system.ready && system.canOpenAlone ? start(system, null, system.emulator) : toast(system.ready ? `${system.emulator} needs a game to start: choose one on the right.` : sub, { error: !system.ready }) }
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
  // A controller is needed: until one is pressed, the games can't be chosen.
  await padmode.load();
  const gate = h('div.game-gate', { hidden: true },
    h('span.game-gate-icon', icon('gamepad')),
    h('div', h('h3', 'Connect a game controller'), h('p', 'Games are chosen and played with a game controller. Connect one and press any button on it. Other pages keep using the remote.')));
  let stopWaiting = null;
  const paintGate = () => {
    const need = padmode.needsController();
    gate.hidden = !need;
    body.inert = need;
    body.classList.toggle('is-locked', need);
    if (need && !stopWaiting) stopWaiting = padmode.waitForController(() => {
      stopWaiting = null; paintGate();
      if (el.isConnected) { toast('Game controller ready.'); setTimeout(() => focus.focus(body.querySelector('.card-game') || body.querySelector('[data-nav]')), 0); } // after the press that woke it has been handled
    });
  };
  const refresh = btn('Refresh', { cls: 'ghost', icon: icon('refresh'), onClick: () => paint(true) });
  add(el, h('header.page-head', h('h1', 'Games'), h('span.sub', 'Your systems and games'), h('span.spacer'), refresh), gate, banner, body);
  paintGate();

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
  // New box art and names from IGDB: repaint, keeping the selection where it was.
  const stopChanged = api.games.onChanged ? api.games.onChanged(async () => {
    if (!el.isConnected || playing) return;
    const was = document.activeElement && document.activeElement.getAttribute('aria-label');
    const systems = await api.games.list().catch(() => null);
    if (!systems || !el.isConnected) return;
    body.replaceChildren(...systems.filter(s => s.found).map(systemRow));
    const again = was && [...body.querySelectorAll('[data-nav]')].find(x => x.getAttribute('aria-label') === was);
    if (again) focus.focus(again, { scroll: false });
  }) : null;
  return () => { listeners.delete(paintBanner); if (stopWaiting) stopWaiting(); if (stopChanged) stopChanged(); };
}

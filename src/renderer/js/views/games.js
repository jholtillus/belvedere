// The Games tab: a row per system, the system on the left and its games to the
// right, in the order of their names. Choosing a game opens its page (Play,
// Change source title); choosing the system opens the emulator on its own.
// Holding View + Menu on the controller opens the game menu (save, load, quit);
// View + Menu + LB + RB quits straight away. Games need a game
// controller: while none is connected the page is covered.
import { h, btn, add } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { toast, confirm } from '../core/ui.js';
import * as router from '../core/router.js';
import * as padmode from '../core/padmode.js';
import * as focus from '../core/focus.js';
import { startGame, unlockGame } from './game.js';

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
  if (g.locked) art.append(h('span.game-lock-badge', { title: 'Locked' }, icon('lock')));
  return h('button.card.card-game', { 'data-nav': '', type: 'button', 'aria-label': `${g.title}, ${system.name}${g.locked ? ', locked' : ''}`, on: { click: async () => { if (g.locked && !(await unlockGame(g.id, g.title))) return; router.go('game', { id: g.id }); } } },
    art, h('div.card-meta', h('div.card-title', { title: g.title }, g.title), h('div.card-sub', h('span.dot', { style: { background: system.color } }), h('span', [g.year, system.name].filter(Boolean).join(' · ')))));
}
const placeholder = (system, g) => h('div.game-placeholder', { style: { background: `linear-gradient(160deg, hsl(${hue(g.title)} 30% 26%), ${system.color} 140%)` } }, h('span', g.title));

function systemTile(system) {
  // The system's own icon.png if there is one, else the emulator's icon.
  const pic = h('img.game-sys-icon', { src: system.icon || `assets/emulators/${system.id}.png`, alt: '' });
  pic.addEventListener('error', () => pic.replaceWith(h('span.game-sys-icon', icon('gamepad'))), { once: true });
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

// Windows reports a controller's battery in four steps, not as a percentage.
const BATTERY_STEPS = { full: 4, medium: 3, low: 2, empty: 1 };
const BATTERY_TEXT = { full: 'battery full', medium: 'battery medium', low: 'battery low', empty: 'battery empty', wired: 'wired' };
function batteryGauge(level) {
  if (level === 'wired') return h('span.pad-battery.is-wired', { title: 'Wired' }, 'Wired');
  const steps = BATTERY_STEPS[level];
  const tone = steps >= 3 ? 'good' : steps === 2 ? 'warn' : 'bad';
  return h('span.pad-battery', { class: `is-${tone}`, title: BATTERY_TEXT[level] },
    h('span.pad-battery-cells', [1, 2, 3, 4].map(i => h('span', { class: i <= steps ? 'on' : '' }))),
    h('span.pad-battery-label', level[0].toUpperCase() + level.slice(1)));
}

// Player 1 to 4: a panel for each controller connected, by its slot (the lit
// quarter of its Xbox button). Outside Windows, the controllers the page sees.
function padBar() {
  const bar = h('div.pad-bar', { 'aria-live': 'polite' });
  let slots = null, battery = [];
  const paint = () => {
    const list = slots || padmode.connectedPads();
    const on = list.map((v, i) => v ? i + 1 : 0).filter(Boolean);
    bar.replaceChildren(...(on.length
      ? on.map(n => { const b = battery[n - 1]; return h('div.pad-slot', { 'aria-label': `Player ${n} connected${b ? `, ${BATTERY_TEXT[b]}` : ''}` }, icon('gamepad'), h('span', `Player ${n}`), b ? batteryGauge(b) : null); })
      : [h('span.pad-none', 'No controllers connected')]));
  };
  const take = st => { if (st && st.slots) { slots = st.slots; battery = st.battery || []; paint(); } };
  const stopPads = api.games.onPads ? api.games.onPads(take) : null;
  if (api.games.pads) api.games.pads(true).then(st => { if (st && st.source === 'xinput') take(st); }).catch(() => {});
  let seen = '';
  const timer = setInterval(() => { if (slots || !bar.isConnected) return; const now = padmode.connectedPads().join(); if (now !== seen) { seen = now; paint(); } }, 700);
  const stopWatch = () => clearInterval(timer);
  paint();
  return { el: bar, stop: () => { if (stopPads) stopPads(); stopWatch(); if (api.games.pads) api.games.pads(false).catch(() => {}); } };
}

export async function render(el) {
  const body = h('div');
  const banner = h('div.game-playing', { hidden: true });
  // No controller connected: the page is covered and can't be used until one is.
  await padmode.load();
  const gate = h('div.game-gate', { hidden: true },
    h('div.game-gate-card',
      h('span.game-gate-icon', icon('gamepad')),
      h('h3', 'Connect a game controller'),
      h('p', 'Games are chosen and played with a game controller. Connect one (if it is already on, press any button on it). Other pages keep working with the remote.')));
  const paintGate = () => {
    const need = padmode.needsController();
    const was = !gate.hidden;
    gate.hidden = !need;
    body.inert = need;
    document.body.classList.toggle('games-gated', need);
    if (need) { const bar = document.querySelector('.topbar'); gate.style.top = `${bar ? bar.getBoundingClientRect().bottom : 0}px`; }
    if (was && !need && el.isConnected) { toast('Game controller connected.'); setTimeout(() => focus.focus(body.querySelector('.card-game') || body.querySelector('[data-nav]')), 0); }
  };
  const stopWatching = padmode.watchController(paintGate);
  const refresh = btn('Refresh', { cls: 'ghost', icon: icon('refresh'), onClick: () => paint(true) });
  // Closes every emulator, in case one is stuck or out of sight.
  const stopAll = btn('Stop emulators', { cls: 'ghost', icon: icon('x'), onClick: async () => {
    try { await api.games.stopAll(); toast('Closing any running emulators…'); } catch (e) { toast(e.message || 'The emulators couldn’t be stopped.', { error: true }); }
  } });
  // Starts Steam, then closes Belvedere.
  const steam = btn('Launch Steam', { cls: 'ghost', icon: icon('steam'), onClick: async () => {
    if (!await confirm({ title: 'Launch Steam?', message: 'Steam opens and Belvedere closes.', okLabel: 'Launch Steam' })) return;
    try { await api.games.launchSteam(); toast('Opening Steam…'); }
    catch (e) { toast(/STEAM_NOT_FOUND/.test(e.message || '') ? 'Steam wasn’t found at C:\\Program Files (x86)\\Steam\\steam.exe.' : 'Steam couldn’t be opened.', { error: true }); }
  } });
  const pads = padBar();
  add(el, h('header.page-head', h('h1', 'Games'), h('span.sub', 'Your systems and games'), h('span.spacer'), h('div.btn-row', { 'data-nav-group': '' }, steam, stopAll, refresh)), pads.el, banner, body, gate);
  paintGate();

  const paintBanner = () => {
    banner.hidden = !playing;
    if (playing) banner.replaceChildren(icon('gamepad'), h('span', `Playing ${playing.title}`), h('span.sub', 'Hold View + Menu for the game menu (save, load, quit)'),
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
        h('p', `Belvedere looks for a folder per system in ${st ? st.root : 'C:\\emulation'} (system_nes, system_snes, system_n64, system_gba, system_xbox), each with its emulator and games.`),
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
  return () => { listeners.delete(paintBanner); stopWatching(); pads.stop(); document.body.classList.remove('games-gated'); if (stopChanged) stopChanged(); };
}

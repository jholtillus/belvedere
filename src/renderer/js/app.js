import { h, btn } from './core/dom.js';
import { openOverlay, confirm, toast } from './core/ui.js';
import { icon, brandMark } from './core/icons.js';
import { api } from './core/bridge.js';
import { state, boot, refreshWatchlist, refreshPhysical } from './core/state.js';
import * as router from './core/router.js';
import * as perf from './core/perf.js';
import * as input from './core/input.js';
import * as focus from './core/focus.js';
import { hideSelected, saveSelected } from './core/titles.js';
import { avatar } from './views/profiles.js';

import * as profiles from './views/profiles.js';
import * as home from './views/home.js';
import * as discover from './views/discover.js';
import * as library from './views/library.js';
import * as physical from './views/physical.js';
import * as services from './views/services.js';
import * as search from './views/search.js';
import * as details from './views/details.js';
import * as player from './views/player.js';
import * as settings from './views/settings.js';
import * as setup from './views/setup.js';
import * as youtube from './views/youtube.js';
import * as games from './views/games.js';
import * as game from './views/game.js';
import { helpButton } from './components/help.js';
import * as padmode from './core/padmode.js';

const NAV = [['home', 'Home', 'home'], ['discover', 'Discover', 'compass'], ['library', 'Media', 'library'], ['physical', 'Discs', 'disc'], ['youtube', 'YouTube', 'play'], ['games', 'Games', 'gamepad'], ['search', 'Search', 'search']];

// Power menu: everything a remote-only user needs to leave the couch-mode app.
async function powerMenu() {
  const info = await api.app.info().catch(() => ({}));
  const item = (label, ic, fn, cls = '') => btn(label, { cls: `power-item ${cls}`, icon: icon(ic), onClick: () => { ov.close(); fn(); } });
  const ov = openOverlay(h('div.modal.power-menu',
    h('h3', 'Power'),
    h('div.power-list', { 'data-nav-group': '' },
      item('Switch profile', 'users', () => router.go('profiles', {}, { root: true })),
      item('Minimize to desktop', 'minimize', () => api.app.minimize()),
      info.platform === 'win32' ? item('Sleep this PC', 'moon', async () => { if (await confirm({ title: 'Put the PC to sleep?', message: 'Wake it with the power button, keyboard or mouse.', okLabel: 'Sleep' })) api.app.sleepPc().catch(() => toast('Sleep is not available on this PC.', { error: true })); }) : null,
      item('Quit Belvedere', 'power', () => api.app.quit(), 'danger'))));
}

function topbar() {
  const clock = h('span.clock');
  const tick = () => { clock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  tick(); setInterval(tick, 15000);
  const profileSlot = h('span');
  const offline = h('span.badge.offline', { hidden: navigator.onLine }, icon('wifiOff'), 'Offline');
  // Quick buttons: confirm mute changes (the black screen speaks for itself).
  let wasMuted = false;
  input.onQuickState(st => { if (st.muted !== wasMuted) { wasMuted = st.muted; toast(st.muted ? 'Sound muted' : 'Sound on'); } });
  window.addEventListener('online', () => { offline.hidden = true; toast('Back online'); });
  window.addEventListener('offline', () => { offline.hidden = false; toast('No internet connection. Your library still plays.', { error: true }); });
  const paintProfile = () => profileSlot.replaceChildren(state.profile
    ? h('button', { 'data-nav': '', type: 'button', 'aria-label': `Profile: ${state.profile.name}. Switch profile`, style: { borderRadius: '50%' }, on: { click: () => router.go('profiles', {}, { root: true }) } }, avatar(state.profile))
    : '');
  document.addEventListener('profile-changed', paintProfile);
  paintProfile();

  const items = NAV.map(([id, label, ic]) => h('button.nav-item', { 'data-nav': '', type: 'button', 'data-route': id, on: { click: () => router.go(id, {}, { root: true }) } }, icon(ic), label));
  router.onChange(route => {
    const top = route.name === 'game' ? 'games' : { details: null, player: null }[route.name] === null ? null : route.name;
    for (const b of items) b.classList.toggle('is-active', b.dataset.route === top);
  });
  return h('header.topbar',
    h('div.brand', brandMark(), 'Belvedere'),
    h('nav.nav', items),
    h('div.topbar-end', offline, clock, helpButton(),
      h('button.btn.icon.ghost', { 'data-nav': '', type: 'button', 'aria-label': 'Settings', 'data-route': 'settings', on: { click: () => router.go('settings', {}, { root: true }) } }, icon('settings')),
      h('button.btn.icon.ghost', { 'data-nav': '', type: 'button', 'aria-label': 'Power', on: { click: powerMenu } }, icon('power')),
      profileSlot));
}

async function start() {
  const settingsData = await api.settings.get();
  input.setKeymap(settingsData.remote.keymap);
  document.documentElement.classList.toggle('reduce-motion', Boolean(settingsData.display.reduceMotion));
  await boot();

  // A new version found by the background check: say so once, and mark Settings.
  let announced = null;
  api.updates.onStatus(st => {
    const v = st.available?.version;
    document.body.classList.toggle('update-ready', st.state === 'available' || st.state === 'ready');
    if (st.state === 'available' && v && v !== announced) { announced = v; toast(`Belvedere ${v} is available. Settings → Updates → Update now.`, { ms: 8000 }); }
  });
  // Disc matching runs in the background; keep shelf labels current everywhere.
  if (api.physical.onChange) api.physical.onChange(() => refreshPhysical());
  const viewEl = h('main.view');
  const app = h('div.app', topbar(), viewEl, helpButton('help-float'));
  document.body.replaceChildren(app);
  perf.start();
  router.init(viewEl);
  for (const [name, view] of Object.entries({ profiles, home, discover, library, physical, youtube, games, game, services, search, details, player, settings, setup })) router.register(name, view);
  padmode.load();
  router.onChange(route => padmode.pageChanged(route.name));
  router.onChange((route, view) => app.classList.toggle('no-chrome', view.chrome === false || (route.name === 'settings' && !state.profile)));

  // Base remote handler: Back walks the stack, Home returns to the home screen,
  // Up from the top of a page lands on the top bar.
  input.pushHandler(action => {
    if (action === 'back') {
      if (router.back()) return true;
      const route = router.currentRoute();
      if (route && route.name !== 'home' && state.profile) { router.go('home', {}, { root: true }); return true; }
      return false;
    }
    if (action === 'home' && state.profile) { router.go('home', {}, { root: true }); return true; }
    if (action === 'up' && !focus.current()) { focus.focusFirst(); return true; }
    if (action === 'hide') { hideSelected(); return true; }
    if (action === 'save') { saveSelected(); return true; }
    return false;
  });

  // Back from a streaming window: if nothing is selected, select something.
  window.addEventListener('focus', () => { if (!focus.current()) requestAnimationFrame(() => { if (!focus.current()) focus.focusFirst(document.querySelector('[data-nav-scope]') ? undefined : document.querySelector('.view')); }); });

  const setupStatus = await api.setup.status().catch(() => ({ complete: true }));
  if (!setupStatus.complete) { router.go('setup', {}, { root: true }); return; }

  state.profile = await api.profiles.active();
  const list = await api.profiles.list();
  if (state.profile && list.length === 1) { await refreshWatchlist(); document.dispatchEvent(new CustomEvent('profile-changed')); router.go('home', {}, { root: true }); }
  else router.go('profiles', {}, { root: true });
}

start();

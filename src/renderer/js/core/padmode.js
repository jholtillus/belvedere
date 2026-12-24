// Games need a game controller. The Games tab is covered (and can't be used)
// while no controller is connected; with one connected it works as usual.
// If Belvedere is set to the remote and a controller was used on the Games
// pages, leaving them asks once whether to go back to the remote; keeping the
// controller switches the setting to it.
import { h, btn } from './dom.js';
import { api } from './bridge.js';
import { openOverlay } from './ui.js';
import * as input from './input.js';

let device = null;   // 'remote' | 'xbox' (the setting)
let used = false;    // a controller was used on the Games pages
let onGames = false;
const GAME_PAGES = new Set(['games', 'game']);

export async function load() {
  try { device = (await api.settings.get()).remote.device || 'remote'; } catch { device = 'remote'; }
  return device;
}

// A controller Windows reports as connected. (Chromium lists a controller once
// any of its buttons has been pressed since Belvedere started.)
export const controllerPresent = () => [...(navigator.getGamepads ? navigator.getGamepads() : [])].some(p => p && p.connected);
export const needsController = () => !controllerPresent();
// Controllers the page sees, by their index (up to four).
export const connectedPads = () => { const l = [...(navigator.getGamepads ? navigator.getGamepads() : [])]; return [0, 1, 2, 3].map(i => Boolean(l[i] && l[i].connected)); };

// fn(present) whenever a controller connects or disconnects; returns a stop function.
export function watchController(fn) {
  let was = controllerPresent();
  const check = () => { const now = controllerPresent(); if (now !== was) { was = now; fn(now); } };
  const timer = setInterval(check, 500);
  window.addEventListener('gamepadconnected', check);
  window.addEventListener('gamepaddisconnected', check);
  return () => { clearInterval(timer); window.removeEventListener('gamepadconnected', check); window.removeEventListener('gamepaddisconnected', check); };
}

input.onRaw(e => { if (e.code === 'gamepad' && onGames) used = true; });

let asking = false;
export function pageChanged(name) {
  onGames = GAME_PAGES.has(name);
  if (onGames || !used || device === 'xbox' || asking) return;
  asking = true;
  let done = false;
  const finish = async keepController => {
    if (done) return; done = true; asking = false; used = false; ov.close();
    if (keepController) { try { await api.settings.setDevice('xbox'); device = 'xbox'; } catch { /* stays as it was */ } }
  };
  const ov = openOverlay(h('div.modal',
    h('h3', 'Go back to the remote?'),
    h('p', 'You used a game controller on the Games tab. Use the remote again, or keep using the controller everywhere (as if it were chosen in Settings → Remote).'),
    h('div.btn-row', { 'data-nav-group': '' },
      btn('Keep the controller', { cls: 'ghost', onClick: () => finish(true) }),
      btn('Use the remote', { cls: 'accent', attrs: { 'data-nav-autofocus': '' }, onClick: () => finish(false) }))
  ), { onClose: () => finish(false) });
}
// The setting changed in Settings → Remote.
export function setDevice(d) { device = d; if (d === 'xbox') used = false; }

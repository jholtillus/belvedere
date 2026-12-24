// Games need a game controller. With Belvedere set to the remote (Settings →
// Remote), the Games tab asks for a controller and waits for a press on one.
// Once a controller has been used there, leaving Games asks once whether to go
// back to the remote; keeping the controller switches the setting to it.
import { h, btn } from './dom.js';
import { api } from './bridge.js';
import { openOverlay } from './ui.js';
import * as input from './input.js';

let device = null;   // 'remote' | 'xbox' (the setting)
let active = false;  // a controller was taken up on the Games tab
const waiting = new Set();

export async function load() {
  try { device = (await api.settings.get()).remote.device || 'remote'; } catch { device = 'remote'; }
  return device;
}
export const needsController = () => device !== 'xbox' && !active;

// fn runs on the first controller press (on the Games tab).
export function waitForController(fn) { waiting.add(fn); return () => waiting.delete(fn); }
input.onRaw(e => {
  if (e.code !== 'gamepad' || !waiting.size) return;
  active = true;
  const fns = [...waiting]; waiting.clear();
  for (const fn of fns) fn();
});

// Called on every page change: leaving Games after taking up the controller.
const GAME_PAGES = new Set(['games', 'game']);
let asking = false;
export function pageChanged(name) {
  if (!active || device === 'xbox' || GAME_PAGES.has(name) || asking) return;
  asking = true;
  const finish = async keepController => {
    if (done) return; done = true; asking = false; ov.close();
    active = false;
    if (keepController) { try { await api.settings.setDevice('xbox'); device = 'xbox'; } catch { /* stays as it was */ } }
  };
  let done = false;
  const ov = openOverlay(h('div.modal',
    h('h3', 'Go back to the remote?'),
    h('p', 'You used a game controller on the Games tab. Use the remote again, or keep using the controller everywhere (as if it were chosen in Settings → Remote).'),
    h('div.btn-row', { 'data-nav-group': '' },
      btn('Keep the controller', { cls: 'ghost', onClick: () => finish(true) }),
      btn('Use the remote', { cls: 'accent', attrs: { 'data-nav-autofocus': '' }, onClick: () => finish(false) }))
  ), { onClose: () => finish(false) });
}
// The setting changed in Settings → Remote.
export function setDevice(d) { device = d; if (d === 'xbox') active = false; }

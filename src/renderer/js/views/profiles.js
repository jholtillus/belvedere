import { h, btn } from '../core/dom.js';
import { icon, ornament } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { pinPrompt, toast } from '../core/ui.js';
import { state, refreshWatchlist } from '../core/state.js';
import * as router from '../core/router.js';

export const chrome = false;

export function avatar(p, cls = '') {
  return h('span.avatar', { class: cls, style: { background: p.color } }, p.name.slice(0, 1).toUpperCase());
}

export async function render(el) {
  el.classList.add('profiles-view');
  const profiles = await api.profiles.list();
  const choose = async p => {
    let pin;
    if (p.hasPin) {
      pin = await pinPrompt({ title: p.name, length: 6, message: 'Enter the PIN for this profile.', verify: async v => { try { await api.profiles.select(p.id, v); return true; } catch { return false; } } });
      if (!pin) return;
    }
    try {
      state.profile = await api.profiles.select(p.id, pin);
      await refreshWatchlist();
      document.dispatchEvent(new CustomEvent('profile-changed'));
      router.go('home', {}, { root: true });
    } catch (e) { toast(e.code === 'BAD_PIN' ? 'Incorrect PIN.' : 'Could not switch profile.', { error: true }); }
  };
  el.append(
    h('h1', 'Who’s watching?'),
    ornament(),
    h('div.profiles-list', { 'data-nav-group': '' }, profiles.map((p, i) =>
      h('button.profile-tile', { 'data-nav': '', type: 'button', 'data-nav-autofocus': i === 0 ? '' : null, on: { click: () => choose(p) } },
        avatar(p),
        h('span.name', p.name, p.hasPin ? icon('lock') : null)))),
    h('div.btn-row.profiles-actions', { 'data-nav-group': '' },
      btn('Manage profiles', { cls: 'ghost', icon: icon('settings'), onClick: () => router.go('settings', { section: 'profiles' }) }),
      // Leave without choosing a profile (no PIN needed).
      btn('Close Belvedere', { cls: 'ghost', icon: icon('power'), onClick: () => api.app.quit() }))
  );
}

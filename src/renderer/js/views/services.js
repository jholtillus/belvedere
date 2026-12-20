import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, refreshServices } from '../core/state.js';
import { toast, confirm } from '../core/ui.js';

const LAUNCH_ERRORS = {
  BLOCKED_BY_PROFILE: 'This service is turned off for your profile.',
  TUNNEL_START_FAILED: 'The region connection did not start, so the service was not opened. Check it in Settings → Streaming.',
  TUNNEL_NOT_CONFIGURED: 'This service is set to use a region connection that is no longer set up. Check Settings → Streaming.',
  TUNNEL_MISSING: 'The region connection component is missing. Reinstall Belvedere.'
};

// Opens a service full screen. A service routed through the region connection never falls back to a direct connection.
export function openService(id, opts) {
  return api.services.launch(id, opts).catch(e => toast(LAUNCH_ERRORS[e.code] || 'Could not open the service.', { error: true }));
}

export async function render(el) {
  await refreshServices();
  const tunnelInfo = await api.tunnel.status().catch(() => null);
  const tunnelName = tunnelInfo && tunnelInfo.configured ? tunnelInfo.name : null;
  const grid = h('div.services-grid');
  const paint = () => {
    const blocked = state.profile?.blockedServices || [];
    grid.replaceChildren(...state.services.map(s => {
      const isBlocked = blocked.includes(s.id);
      const statusEl = isBlocked ? h('span.status.warn', 'Turned off for this profile')
        : s.free ? h('span.status.ok', 'Free · no account needed')
        : s.signedIn ? h('span.status.ok', 'Signed in')
        : h('span.status', 'Not signed in');
      let actions;
      if (isBlocked) actions = [btn('Open', { cls: 'accent', icon: icon('play'), attrs: { disabled: true } })];
      else if (s.free) actions = [
        btn('Open', { cls: 'accent', icon: icon('play'), onClick: () => openService(s.id) }),
        btn('Sign in', { cls: 'ghost', icon: icon('users'), onClick: async () => {
          toast(`Signing in to ${s.name} is optional. Close the window to return.`);
          state.services = await api.services.signIn(s.id); paint();
        } })];
      else if (s.signedIn) actions = [
        btn('Open', { cls: 'accent', icon: icon('play'), onClick: () => openService(s.id) }),
        btn('Sign out', { cls: 'ghost', icon: icon('logout'), onClick: async () => {
          if (await confirm({ title: `Sign out of ${s.name}?`, message: 'Belvedere will clear the saved login for this service.', okLabel: 'Sign out', danger: true })) { state.services = await api.services.signOut(s.id); paint(); }
        } })];
      else actions = [
        btn('Sign in', { cls: 'accent', icon: icon('users'), onClick: async () => {
          toast(`Sign in to ${s.name}, then close the window to return.`);
          state.services = await api.services.signIn(s.id); paint();
        } }),
        s.detection === 'manual' ? btn('Already signed in', { cls: 'ghost', onClick: async () => { state.services = await api.services.configure(s.id, { signedInOverride: true, enabled: true }).catch(() => state.services); paint(); } }) : null];
      const via = s.routed && tunnelName ? h('span.service-route', icon('globe'), `Opens via ${tunnelName}`) : null;
      return h('article.service-tile', { 'data-nav-group': '' },
        h('header',
          h('span.service-mark', { style: { background: s.color } }, s.name.slice(0, 1)),
          h('div', { style: { minWidth: 0 } }, h('h3', s.name), statusEl, via)),
        h('div.btn-row', actions));
    }));
  };
  el.append(
    h('header.page-head', h('h1', 'Services'), h('span.sub', 'Signed-in services feed your Home and Discover screens.')),
    grid);
  paint();
}

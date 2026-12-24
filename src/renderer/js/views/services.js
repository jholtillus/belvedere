import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, refreshServices } from '../core/state.js';
import { toast, confirm, choose } from '../core/ui.js';

const LAUNCH_ERRORS = {
  BLOCKED_BY_PROFILE: 'This service is turned off for your profile.',
  TUNNEL_START_FAILED: 'The region connection did not start, so the service was not opened. Check it in Settings → Streaming.',
  TUNNEL_NOT_CONFIGURED: 'This service is set to use a region connection that is no longer set up. Check Settings → Streaming.',
  TUNNEL_MISSING: 'The region connection component is missing. Reinstall Belvedere.'
};

export const countryName = code => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return code; } };

// Opens a service full screen. A service marked for a region is checked first:
// if the connection is elsewhere (Surfshark off, or on another server), ask.
// A service routed through the built-in connection never falls back to a direct one.
export async function openService(id, opts = {}) {
  if (opts.item && !opts.skipRegionCheck) toast(`Opening ${opts.item.title}…`);
  try { return await api.services.launch(id, opts); }
  catch (e) {
    const code = String(e.code || '');
    if (code.startsWith('REGION_')) {
      const answer = await regionPrompt(id, code);
      if (answer === 'retry') return openService(id, opts);
      if (answer === 'anyway') return openService(id, { ...opts, skipRegionCheck: true });
      return false;
    }
    toast(LAUNCH_ERRORS[code] || 'Could not open the service.', { error: true });
    return false;
  }
}

// Asks what to do when the connection is in the wrong country: for a service
// marked for a region (Surfshark not there), or for one meant to open at home
// while Surfshark is routing Belvedere abroad.
async function regionPrompt(id, code) {
  const svc = state.services.find(s => s.id === id);
  const name = svc?.name || 'This service';
  const at = code.split(':')[1];
  const options = [{ label: 'Cancel', value: null }, { label: 'Open anyway', value: 'anyway' }, { label: 'Try again', value: 'retry', cls: 'accent' }];
  if (code.startsWith('REGION_AWAY')) {
    return choose({
      title: `${name} would open from ${countryName(at)}`,
      message: `Surfshark is routing all of Belvedere through ${countryName(at)}. ${name} blocks VPN connections or treats them as a new device and asks you to verify your sign-in. Disconnect Surfshark, or set it up for marked services only (Settings → Streaming), then choose Try again.`,
      options
    });
  }
  const want = countryName(svc?.region || 'IT');
  return choose({
    title: `${name} is set to open in ${want}`,
    message: code === 'REGION_CHECK_FAILED'
      ? 'Belvedere couldn’t confirm where the connection is. Check that Surfshark is connected, then try again.'
      : `The connection is currently in ${countryName(at)}. Connect Surfshark to a server in ${want}, then choose Try again.`,
    options
  });
}

// Opens the service's sign-in window and waits for it to close. Disney+, HBO Max,
// Peacock and Paramount+ keep their login where Belvedere cannot read it, so
// Belvedere checks whether their home page opens signed in, and asks only if
// that check is inconclusive.
// Confirming a sign-in needs no settings PIN, just as signing in doesn't.
const configureSignedIn = id => api.services.markSignedIn(id).catch(() => { toast('Could not save the sign-in.', { error: true }); return state.services; });

export async function signInFlow(s, { optional = false } = {}) {
  toast(optional ? `Signing in to ${s.name} is optional. Close the window to return.` : `Sign in to ${s.name}, then close the window to return.`);
  let opts = {};
  for (;;) {
    try { state.services = await api.services.signIn(s.id, opts); break; }
    catch (e) {
      const code = String(e.code || '');
      if (!code.startsWith('REGION_')) { toast('Could not open the sign-in window.', { error: true }); return state.services; }
      const answer = await regionPrompt(s.id, code);
      if (answer === 'anyway') opts = { skipRegionCheck: true };
      else if (answer !== 'retry') return state.services;
    }
  }
  const now = state.services.find(x => x.id === s.id);
  if (now && now.signedIn && !s.free) toast(`Signed in to ${s.name}.`);
  else if (now && !now.signedIn && now.detection === 'manual') {
    const yes = await confirm({
      title: `Did you finish signing in to ${s.name}?`,
      message: `${s.name} doesn’t tell Belvedere when you’re signed in. Choose Yes if you reached your profiles or home screen.`,
      okLabel: 'Yes, I’m signed in', cancelLabel: 'Not yet'
    });
    if (yes) state.services = await configureSignedIn(s.id);
  }
  return state.services;
}

// Shown in Settings → Services (embedded: without its own page heading).
export async function render(el, { embedded = false } = {}) {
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
        btn('Sign in', { cls: 'ghost', icon: icon('users'), onClick: async () => { await signInFlow(s, { optional: true }); paint(); } })];
      else if (s.signedIn) actions = [
        btn('Open', { cls: 'accent', icon: icon('play'), onClick: () => openService(s.id) }),
        btn('Sign out', { cls: 'ghost', icon: icon('logout'), onClick: async () => {
          if (await confirm({ title: `Sign out of ${s.name}?`, message: 'Belvedere will clear the saved login for this service.', okLabel: 'Sign out', danger: true })) { state.services = await api.services.signOut(s.id); paint(); }
        } })];
      else actions = [
        btn('Sign in', { cls: 'accent', icon: icon('users'), onClick: async () => { await signInFlow(s); paint(); } }),
        s.detection === 'manual' ? btn('Already signed in', { cls: 'ghost', onClick: async () => { state.services = await configureSignedIn(s.id); paint(); } }) : null];
      const unsigned = s.unsignedPlayer && !isBlocked
        ? h('span.service-route.warn', icon('info'), s.packaged ? 'Lower picture quality: this copy isn’t DRM-signed (see the README)' : 'Lower picture quality until you run npm run sign:dev')
        : null;
      const via = s.routed && tunnelName ? h('span.service-route', icon('globe'), `Opens via ${tunnelName}`)
        : s.region ? h('span.service-route', icon('globe'), `Opens in ${countryName(s.region)}`) : null;
      return h('article.service-tile', { 'data-nav-group': '' },
        h('header',
          h('span.service-mark', { style: { background: s.color } }, s.name.slice(0, 1)),
          h('div', { style: { minWidth: 0 } }, h('h3', s.name), statusEl, via, unsigned)),
        h('div.btn-row', actions));
    }));
  };
  el.append(
    embedded ? h('p.services-note', 'Signed-in services feed your Home and Discover screens.') : h('header.page-head', h('h1', 'Services'), h('span.sub', 'Signed-in services feed your Home and Discover screens.')),
    grid);
  paint();
}

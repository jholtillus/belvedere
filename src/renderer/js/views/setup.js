// First-run setup guide. Every step can be skipped and revisited from Settings → About.
import { h, btn } from '../core/dom.js';
import { icon, ornament } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { state, refreshServices, refreshLibrary } from '../core/state.js';
import { toast } from '../core/ui.js';
import * as input from '../core/input.js';
import * as focus from '../core/focus.js';
import * as router from '../core/router.js';
import { editProfile, askNewPin, displaySection, gamesSection, youtubeSection } from './settings.js';
import { chip } from '../components/controls.js';
import { deviceChoice, PAIR_REMOTE, PAIR_XBOX } from '../components/controller.js';
import { avatar } from './profiles.js';
import * as padmode from '../core/padmode.js';
import { signInFlow } from './services.js';

export const chrome = false;

const row = (label, sub, ...controls) => h('div.list-row', { 'data-nav-group': '' }, h('div.label', h('strong', label), sub ? h('span', sub) : null), ...controls);

const STEPS = [
  {
    id: 'welcome', title: 'Welcome to Belvedere',
    lede: 'Your streaming services, YouTube channels, videos, discs and games in one place, built for the TV and a remote. This takes about ten minutes; every step can be skipped and changed later in Settings.',
    body: () => h('div.setup-points',
      point('users', 'Profiles and parental controls', 'Rating limits and PINs for each person.'),
      point('compass', 'Catalog', 'Titles, artwork and where to watch them.'),
      point('tv', 'Streaming services', 'Sign in once; ads are covered in black while they play.'),
      point('play', 'YouTube', 'The latest videos from channels you follow.'),
      point('folder', 'Your videos and discs', 'Movies and shows from your drives, and a shelf for your DVDs and Blu-rays.'),
      point('gamepad', 'Games', 'Your game systems and games, played with their emulators.'),
      point('monitor', 'Screens', 'Which screen Belvedere uses, and blacking out the others.'),
      point('remote', 'Remote or controller', 'Check every button works.'),
      point('help', 'Help on every page', 'The ? button at the top explains the page you’re on.'))
  },
  {
    id: 'profiles', title: 'Who watches here?',
    lede: 'Each profile has its own movie and TV rating limits, services and optional PIN. A Kids profile is included; edit it or add more.',
    body: async ctx => {
      const list = h('div.list');
      const paint = async () => {
        const profiles = await api.profiles.list();
        list.replaceChildren(...profiles.map(p => row(p.name, `${p.kind === 'kids' ? 'Kids' : 'Adult'} · movies up to ${p.maxMovieRating} · TV up to ${p.maxTvRating}${p.hasPin ? ' · PIN' : ''}`,
          btn('Edit', { cls: 'sm', icon: icon('edit'), onClick: () => editProfile(p, paint) }))));
        list.querySelectorAll('.list-row').forEach((r, i) => r.prepend(avatar(profiles[i])));
      };
      await paint();
      return h('div', list, h('div.btn-row', { style: { marginTop: 'var(--s-5)' } }, btn('Add profile', { icon: icon('plus'), onClick: () => editProfile(null, paint) })));
    }
  },
  {
    id: 'pin', title: 'Protect the settings',
    lede: 'A settings PIN stops anyone else from changing profiles, limits, services or folders. It also unlocks a single title for a child, and locks games you choose (a locked game’s page opens only with it). Recommended when kids use this TV.',
    body: async () => {
      const p = await api.parental.get();
      const status = h('span', p.hasAdminPin ? 'Settings PIN is set.' : 'No settings PIN yet.');
      return h('div.list', row('Settings PIN', null, status, btn(p.hasAdminPin ? 'Change PIN' : 'Set PIN', { cls: 'accent', icon: icon('lock'), onClick: async () => {
        const pin = await askNewPin('Settings PIN'); if (!pin) return;
        try { await api.parental.save({ adminPin: pin }); await api.parental.unlock(pin); status.textContent = 'Settings PIN is set.'; toast('Settings PIN saved'); }
        catch { toast('Could not save the PIN.', { error: true }); }
      } })), h('p', { style: { marginTop: 'var(--s-4)', fontSize: 'var(--fs-sm)' } }, 'Tip: give adult profiles their own PIN too, so a child can’t simply pick an adult profile.'));
    }
  },
  {
    id: 'catalog', title: 'Connect the catalog',
    lede: 'Belvedere gets titles, artwork and “where to watch” from TMDB, with availability supplied by JustWatch. The key is free: sign up at themoviedb.org, open Settings → API, request a key, then type it here.',
    body: async () => {
      const cfg = await api.catalog.config();
      const key = h('input.input', { placeholder: cfg.hasKey ? `Saved key ${cfg.tmdbApiKey}` : 'API key or read access token', 'data-nav': '', spellcheck: false, style: { flex: 1 } });
      const region = h('input.input', { value: cfg.region, 'data-nav': '', maxlength: 2, style: { width: '6rem', textTransform: 'uppercase' } });
      const result = h('span.setup-result', cfg.hasKey ? 'A key is already saved.' : '');
      const save = async () => {
        try {
          const patch = { region: region.value.trim().toUpperCase() || 'US' };
          if (key.value.trim()) patch.tmdbApiKey = key.value.trim();
          await api.catalog.setConfig(patch);
          state.catalog = await api.catalog.config();
          await api.catalog.test();
          result.textContent = 'Connected. Titles will load on Home and Discover.';
          result.className = 'setup-result ok';
        } catch { result.textContent = 'TMDB rejected the key or could not be reached. Check it and your internet connection.'; result.className = 'setup-result error'; }
      };
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' } },
        h('div', { style: { display: 'flex', gap: 'var(--s-3)' }, 'data-nav-group': '' }, key, region, btn('Save and test', { cls: 'accent', onClick: save })),
        result);
    }
  },
  {
    id: 'services', title: 'Sign in to your services',
    lede: 'Choose Sign in, log in with your usual account in the window that opens, then close that window. Logins are stored only on this PC. For services that don’t report sign-in, Belvedere will ask you to confirm.',
    body: async () => {
      const list = h('div.setup-services', { 'data-nav-group': '' });
      const paint = async () => {
        await refreshServices();
        list.replaceChildren(...state.services.map(s => h('div.setup-service',
          h('span.service-mark', { style: { background: s.color } }, s.name.slice(0, 1)),
          h('div.label', h('strong', s.name), h('span', { class: s.signedIn ? 'status ok' : 'status' }, s.free ? 'Free · no account needed' : s.signedIn ? 'Signed in' : 'Not signed in')),
          s.signedIn ? null : btn('Sign in', { cls: 'sm', onClick: async () => { await signInFlow(s); paint(); } }))));
      };
      await paint();
      return list;
    }
  },
  {
    id: 'ads', title: 'Ads and playback',
    lede: 'While an ad plays on a streaming service, Belvedere mutes it and covers the screen in black with the time left, then brings the picture back. YouTube skips ads when it can. Change these later in Settings → Streaming.',
    body: async () => {
      const cover = await api.services.adCover().catch(() => ({ enabled: true, ytQuality: 'auto' }));
      const qualities = [['auto', 'Automatic (up to 4K)'], ['hd1440', '1440p'], ['hd1080', '1080p']];
      let quality = cover.ytQuality || 'auto';
      const qChips = h('div.chip-set', { 'data-nav-group': '' });
      const paintQ = () => qChips.replaceChildren(...qualities.map(([v, name]) => chip(name, quality === v, async () => {
        try { await api.services.setYtQuality(v); quality = v; paintQ(); } catch { toast('Could not save that.', { error: true }); }
      })));
      paintQ();
      return h('div.list',
        row('Cover ads', 'Black screen and muted sound while an ad plays. Press any button to see the ad.', h('div.chip-set', { 'data-nav-group': '' },
          chip('Cover ads automatically', cover.enabled !== false, async on => { try { await api.services.setAdCover(on); } catch { toast('Could not save that.', { error: true }); } }))),
        row('YouTube quality', 'The highest quality YouTube plays at. If 4K videos turn black or stop, choose 1440p or 1080p.', qChips));
    }
  },
  {
    id: 'youtube', title: 'Follow YouTube channels',
    lede: 'The YouTube tab shows the latest videos from the channels you add here, newest first. Paste a channel’s link; choose which channels kids profiles may see.',
    body: embed(youtubeSection)
  },
  {
    id: 'library', title: 'Add your video folders',
    lede: 'Point Belvedere at the folders that hold your movies and shows, on this PC, an external drive or a network share. Name files like “Arrival (2016).mp4” or “Show Name S01E02.mkv”.',
    body: async () => {
      const list = h('div.list');
      const paint = async () => {
        await refreshLibrary();
        const lib = state.library;
        list.replaceChildren(...(lib.folders.length ? lib.folders.map(f => row(f.split(/[\\/]/).pop() || f, f)) : [h('p', 'No folders yet.')]));
        if (lib.folders.length) list.append(row(`${lib.items.length} videos found`, state.catalog.hasKey ? 'Posters and age ratings are fetched from TMDB.' : null));
      };
      await paint();
      return h('div', list, h('div.btn-row', { style: { marginTop: 'var(--s-5)' } },
        btn('Add folder', { cls: 'accent', icon: icon('plus'), onClick: async () => { try { await api.library.addFolder(); toast('Scanning…'); await paint(); } catch { toast('Unlock settings to add folders.', { error: true }); } } })));
    }
  },
  {
    id: 'shelf', title: 'Your disc shelf',
    lede: 'Physical media keeps a list of the DVDs, Blu-rays and 4K discs you own, with artwork and where each is kept. A title you own on disc shows “On your shelf” on its page.',
    body: () => h('div.setup-points',
      point('disc', 'Add disc', 'On the Physical media tab, or Add to shelf on any title’s page.'),
      point('search', 'Matched for you', 'Belvedere finds the title’s artwork and details.'))
  },
  {
    id: 'games', title: 'Set up games',
    lede: 'Each game system has a folder holding its emulator and its games. Belvedere starts the emulator full screen, and View + Menu on the controller opens the game menu to save, load or quit. Skip this step if you don’t play games here.',
    body: embed(gamesSection)
  },
  {
    id: 'display', title: 'Screens',
    lede: 'Choose the screen Belvedere opens on and how large it looks. With more than one monitor, the others can go black while Belvedere is up.',
    body: embed(displaySection)
  },
  {
    id: 'remote', title: 'Choose your controller',
    lede: 'How will you control Belvedere from the sofa? You can switch at any time in Settings → Remote. A keyboard and mouse always work too.',
    body: async ctx => {
      const settings = await api.settings.get();
      let device = settings.remote.device;
      const guide = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-4)' } });
      const seen = new Set();
      const keys = ['up', 'down', 'left', 'right', 'select', 'back'];
      let chips = [];
      const last = h('span', 'Waiting for a button…');
      ctx.cleanup = input.onRaw(e => {
        const label = e.code === 'gamepad' ? e.key.replace(/^Gamepad /, '') : (e.key === ' ' ? 'Space' : e.key);
        last.textContent = `Last button: ${label}${e.action ? '' : ' (not mapped; add it in Settings → Remote)'}`;
        if (e.action) { seen.add(e.action); chips.forEach(c => c.classList.toggle('is-on', seen.has(c.dataset.key))); }
      });
      const paint = () => {
        if (!device) { guide.replaceChildren(); return; }
        const xbox = device === 'xbox';
        const names = xbox ? { up: 'Up', down: 'Down', left: 'Left', right: 'Right', select: 'A', back: 'B' } : { up: 'Up', down: 'Down', left: 'Left', right: 'Right', select: 'OK', back: 'Back' };
        chips = keys.map(k => h('span.chip', { 'data-key': k, class: seen.has(k) ? 'is-on' : '' }, names[k]));
        guide.replaceChildren(
          h('p.setup-note', xbox ? PAIR_XBOX : PAIR_REMOTE),
          h('div.chip-set', chips),
          h('div.input-test', icon(xbox ? 'gamepad' : 'remote'), last));
      };
      paint();
      // While testing, Back and arrows only light up their chip; Next/Back buttons still work by mouse or OK.
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-5)' } },
        deviceChoice(device, async id => { device = id; await api.settings.setDevice(id).catch(() => {}); padmode.setDevice(id); paint(); }),
        guide);
    }
  },
  {
    id: 'done', title: 'You’re all set',
    lede: 'Pick a profile to start. Everything here lives in Settings, and updates install only when you choose: Settings → Updates.',
    body: () => h('div.setup-points',
      point('help', 'Help', 'The ? button on any page explains it.'),
      point('download', 'Updates', 'Check from Settings → Updates whenever you like.'),
      point('archive', 'Backup', 'Save your setup to a file from Settings → Backup.'),
      point('power', 'Power menu', 'The power icon at the top right minimizes, sleeps the PC or quits.'))
  }
];

// A Settings section shown inside a step (it repaints in place).
function embed(section) {
  return async ctx => {
    const box = h('div.setup-embed');
    const paint = async () => {
      if (ctx.sectionCleanup) { ctx.sectionCleanup(); ctx.sectionCleanup = null; }
      box.replaceChildren();
      try { ctx.sectionCleanup = (await section(box, paint)) || null; }
      catch { box.replaceChildren(h('p', 'This needs the settings PIN; set it up later in Settings.')); }
    };
    await paint();
    const prev = ctx.cleanup;
    ctx.cleanup = () => { if (prev) prev(); if (ctx.sectionCleanup) { ctx.sectionCleanup(); ctx.sectionCleanup = null; } };
    return box;
  };
}

function point(ic, title, text) {
  return h('div.setup-point', icon(ic), h('div', h('strong', title), h('span', text)));
}

export async function render(el, params) {
  el.classList.add('setup-view');
  let index = Math.max(0, STEPS.findIndex(s => s.id === params.step));
  const ctx = { cleanup: null };
  const card = h('section.setup-card');
  el.append(card);

  const finish = async () => {
    await api.setup.complete().catch(() => {});
    router.go('profiles', {}, { root: true });
  };

  const show = async () => {
    if (ctx.cleanup) { ctx.cleanup(); ctx.cleanup = null; }
    const step = STEPS[index];
    params.step = step.id;
    const last = index === STEPS.length - 1;
    const body = await step.body(ctx);
    card.replaceChildren(
      h('header.setup-head',
        h('div.setup-progress', STEPS.map((s, i) => h('span', { class: i < index ? 'done' : i === index ? 'current' : '' }))),
        h('span.setup-count', `Step ${index + 1} of ${STEPS.length}`)),
      h('h1', step.title),
      ornament(),
      h('p.setup-lede', step.lede),
      h('div.setup-body', body),
      h('footer.setup-foot', { 'data-nav-group': '' },
        index > 0 ? btn('Back', { cls: 'ghost', icon: icon('back'), onClick: () => { index--; show(); } }) : btn('Skip setup', { cls: 'ghost', onClick: finish }),
        h('span', { style: { flex: 1 } }),
        !last && index > 0 ? btn('Skip this step', { cls: 'ghost', onClick: () => { index++; show(); } }) : null,
        btn(last ? 'Choose a profile' : index === 0 ? 'Get started' : 'Next', { cls: 'accent', attrs: { 'data-nav-autofocus': '' }, onClick: () => { if (last) finish(); else { index++; show(); } } })));
    requestAnimationFrame(() => focus.focusFirst(card));
  };
  await show();
  return () => ctx.cleanup && ctx.cleanup();
}

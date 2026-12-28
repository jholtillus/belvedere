import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { state, refreshLibrary, refreshServices, serviceById, MOVIE_RATINGS, TV_RATINGS, unhide } from '../core/state.js';
import { toggle, choice, chip, segmented } from '../components/controls.js';
import { toast, confirm, pinPrompt, openOverlay } from '../core/ui.js';
import { avatar } from './profiles.js';
import * as input from '../core/input.js';
import * as router from '../core/router.js';
import { deviceChoice, xboxLayout, PAIR_REMOTE, PAIR_XBOX } from '../components/controller.js';
import { clearGrants, isMature } from '../core/gate.js';
import { setRating } from '../components/rating.js';
import { libraryEntries } from './library.js';
import * as padmode from '../core/padmode.js';
import { render as renderServices } from './services.js';

const SECTIONS = [
  ['profiles', 'Profiles', 'users'], ['parental', 'Parental controls', 'shield'], ['library', 'Media', 'folder'],
  ['services', 'Services', 'tv'], ['catalog', 'Catalog', 'compass'], ['streaming', 'Streaming', 'play'], ['youtube', 'YouTube channels', 'play'], ['games', 'Games', 'gamepad'], ['remote', 'Remote', 'remote'], ['display', 'Display', 'monitor'],
  ['history', 'Watch history', 'eye'], ['hidden', 'Hidden titles', 'eyeOff'], ['updates', 'Updates', 'download'], ['backup', 'Backup', 'archive'], ['about', 'About', 'info']
];
// Sections only the Main profile sees.
const MAIN_ONLY = new Set(['history']);
const OPEN_SECTIONS = new Set(['remote', 'updates', 'about']);
const COLORS = ['#D4B07A', '#D98E6E', '#A9C79E', '#9FB6C9', '#D7A3A8', '#E2BA62'];

const panel = (title, desc, ...body) => h('section.panel', h('div.panel-head', h('div', h('h3', title), desc ? h('p', desc) : null)), ...body);
const listRow = (label, sub, ...controls) => h('div.list-row', { 'data-nav-group': '' }, h('div.label', h('strong', label), sub ? h('span', sub) : null), ...controls);
const errMsg = e => e.code === 'ADMIN_LOCKED' ? 'Parental controls are locked. Unlock to make changes.' : (e.message || 'Something went wrong.');

export const PROFILE_PIN_LENGTH = 6;
export const ADMIN_PIN_LENGTH = 4;

export async function askNewPin(title, length = ADMIN_PIN_LENGTH) {
  const first = await pinPrompt({ title, length, message: `Choose a ${length}-digit PIN.` });
  if (!first) return null;
  const second = await pinPrompt({ title, length, message: 'Enter the same PIN again.', verify: async p => p === first });
  return second;
}

// ---------- Profiles ----------
export function editProfile(profile, onSaved) {
  const p = structuredClone(profile || { name: '', color: COLORS[0], kind: 'adult', maxMovieRating: 'NC-17', maxTvRating: 'TV-MA', blockedServices: [], allowLocalUnrated: true });
  const name = h('input.input', { value: p.name, placeholder: 'Profile name', 'data-nav': '', 'data-nav-autofocus': '', maxlength: 20 });
  const swatches = h('div.chip-set', { 'data-nav-group': '' }, COLORS.map(c => {
    const b = h('button.chip', { 'data-nav': '', type: 'button', class: c === p.color ? 'is-on' : '', 'aria-label': 'Color' }, h('span.dot', { style: { background: c, width: '1rem', height: '1rem' } }));
    b.addEventListener('click', () => { p.color = c; for (const x of swatches.children) x.classList.toggle('is-on', x === b); });
    return b;
  }));
  let pinChange; // undefined = unchanged, '' = remove, '1234' = set
  const pinLabel = h('span', p.hasPin ? 'PIN is set' : 'No PIN');
  const field = (label, control) => h('div.field', h('label', label), control);
  const limits = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-5)' } });
  const paintLimits = () => limits.replaceChildren(
    field('Highest movie rating', choice(MOVIE_RATINGS.map(r => [r, r]), p.maxMovieRating, v => { p.maxMovieRating = v; })),
    field('Highest TV rating', choice(TV_RATINGS.map(r => [r, r]), p.maxTvRating, v => { p.maxTvRating = v; })),
    p.kind === 'kids' ? listRow('Family and children’s titles only', 'Streaming lists show family, kids’ and animated titles only, within the rating limits. Unrated titles are never shown to a kids profile.',
      toggle(p.familyOnly !== false, v => { p.familyOnly = v; }, 'Family titles only')) : null,
    listRow('Allow unrated local files', 'Home videos and files without a rating.', toggle(p.allowLocalUnrated, v => { p.allowLocalUnrated = v; }, 'Allow unrated')));
  paintLimits();
  const ov = openOverlay(h('div.modal.wide',
    h('h3', profile ? 'Edit profile' : 'New profile'), h('p', 'Ratings above the limits are hidden or locked for this profile.'),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--s-5)' } },
      h('div.form-grid', field('Name', name), field('Type', choice([['adult', 'Adult'], ['kids', 'Kids']], p.kind, v => {
        // Kids: children's limits and family titles only, as a starting point that can be changed below.
        p.kind = v;
        if (v === 'kids') { p.maxMovieRating = 'PG'; p.maxTvRating = 'TV-Y7'; p.familyOnly = true; p.allowLocalUnrated = false; }
        else { p.maxMovieRating = 'NC-17'; p.maxTvRating = 'TV-MA'; }
        paintLimits();
      })) ),
      field('Color', swatches),
      limits,
      field('Services available to this profile', h('div.chip-set', { 'data-nav-group': '' }, state.services.map(s => chip(s.name, !p.blockedServices.includes(s.id), on => {
        p.blockedServices = on ? p.blockedServices.filter(x => x !== s.id) : [...p.blockedServices, s.id];
      }, { color: s.color })))),
      listRow('Profile PIN', null, pinLabel,
        btn(p.hasPin ? 'Change' : 'Set PIN', { cls: 'sm', onClick: async () => { const pin = await askNewPin('Profile PIN', PROFILE_PIN_LENGTH); if (pin) { pinChange = pin; pinLabel.textContent = 'New PIN ready'; } } }),
        p.hasPin ? btn('Remove', { cls: 'sm ghost danger', onClick: () => { pinChange = ''; pinLabel.textContent = 'PIN will be removed'; } }) : null)),
    h('div.btn-row',
      btn('Cancel', { cls: 'ghost', onClick: () => ov.close() }),
      btn('Save profile', { cls: 'accent', onClick: async () => {
        if (!name.value.trim()) { name.focus(); toast('Give the profile a name.', { error: true }); return; }
        try { await api.profiles.save({ ...p, name: name.value.trim(), pin: pinChange }); ov.close(); onSaved(); }
        catch (e) { toast(errMsg(e), { error: true }); }
      } }))));
}

async function profilesSection(body, repaint) {
  const profiles = await api.profiles.list();
  body.append(panel('Profiles', 'Each profile has its own rating limits, services and optional PIN.',
    h('div.list', profiles.map(p => h('div.list-row', { 'data-nav-group': '' },
      avatar(p),
      h('div.label', h('strong', p.name), h('span', `${p.kind === 'kids' ? (p.familyOnly !== false ? 'Kids · family titles only' : 'Kids') : 'Adult'} · Movies up to ${p.maxMovieRating} · TV up to ${p.maxTvRating}${p.hasPin ? ' · PIN' : ''}`)),
      btn('Edit', { cls: 'sm', icon: icon('edit'), onClick: () => editProfile(p, repaint) }),
      profiles.length > 1 ? btn('', { cls: 'icon sm ghost', icon: icon('trash'), attrs: { 'aria-label': `Delete ${p.name}` }, onClick: async () => {
        if (await confirm({ title: `Delete ${p.name}?`, message: 'Watch progress stays, but this profile and its limits are removed.', okLabel: 'Delete', danger: true })) {
          try { await api.profiles.remove(p.id); repaint(); } catch (e) { toast(errMsg(e), { error: true }); }
        }
      } }) : null))),
    h('div.btn-row', { style: { marginTop: 'var(--s-5)' } }, btn('Add profile', { icon: icon('plus'), onClick: () => editProfile(null, repaint) }),
      btn('Switch profile', { cls: 'ghost', icon: icon('users'), onClick: () => router.go('profiles', {}, { root: true }) }))));
}

// ---------- Parental ----------
async function parentalSection(body, repaint) {
  const p = await api.parental.get();
  body.append(
    panel('Settings PIN', 'When set, changing profiles, services, folders and settings requires this PIN. It also unlocks individual titles above a profile’s limit.',
      h('div.list',
        listRow('Settings PIN', p.hasAdminPin ? 'Set' : 'Not set',
          btn(p.hasAdminPin ? 'Change PIN' : 'Set PIN', { cls: 'sm', onClick: async () => {
            const pin = await askNewPin('Settings PIN'); if (!pin) return;
            try { await api.parental.save({ adminPin: pin }); toast('Settings PIN saved'); repaint(); } catch (e) { toast(errMsg(e), { error: true }); }
          } }),
          p.hasAdminPin ? btn('Remove', { cls: 'sm ghost danger', onClick: async () => {
            try { await api.parental.save({ adminPin: '' }); toast('Settings PIN removed'); repaint(); } catch (e) { toast(errMsg(e), { error: true }); }
          } }) : null),
        p.hasAdminPin ? listRow('Lock settings now', 'Settings unlock for 10 minutes after the PIN is entered.', btn('Lock', { cls: 'sm', icon: icon('lock'), onClick: async () => { await api.parental.lock(); clearGrants(); repaint(); } })) : null)),
    panel('Mature titles', 'Applies on every profile, including adult ones. One PIN entry covers that title or show for 4 hours; switching profile or locking settings asks again.',
      h('div.list',
        listRow('Ask for the settings PIN', p.hasAdminPin ? 'Before playing anything rated R, NC-17 or TV-MA, or unrated.' : 'Set a settings PIN above to use this.',
          toggle(p.matureGate !== false && p.hasAdminPin, async v => { try { await api.parental.save({ matureGate: v }); } catch (e) { toast(errMsg(e), { error: true }); } repaint(); }, 'Ask for the settings PIN for mature titles')))),
    panel('How limits apply', null,
      h('p', 'Local files use the rating you assign in each title’s details. Catalog results are filtered by US certification for movies; TV is limited to family and kids genres when a profile’s TV limit is below TV-MA. Inside a streaming service, that service’s own profile and parental settings still apply, so set a matching kids profile there too.')));
}

// ---------- Library ----------
async function librarySection(body, repaint) {
  await refreshLibrary();
  const lib = state.library;
  const scanNow = async () => {
    toast('Scanning…');
    const stop = api.library.onProgress ? api.library.onProgress(p => { status.textContent = `Matching titles with TMDB · ${p.done} of ${p.total}`; }) : null;
    try { await api.library.scan(); } finally { stop && stop(); }
    repaint();
  };
  const status = h('span');
  const missing = lib.missingFolders || [];
  body.append(panel('Video folders', `${lib.items.length} files${lib.lastScan ? ` · scanned ${new Date(lib.lastScan).toLocaleString()}` : ''}`,
    missing.length ? h('div.lock-note', { style: { marginBottom: 'var(--s-5)' } }, icon('info'), `Not connected: ${missing.join(', ')}. Titles from it are kept and return when the drive is back.`) : null,
    h('div.list', lib.folders.length ? lib.folders.map(f => listRow(f.split(/[\\/]/).pop() || f, f,
      btn('', { cls: 'icon sm ghost', icon: icon('trash'), attrs: { 'aria-label': 'Remove folder' }, onClick: async () => { try { await api.library.removeFolder(f); repaint(); } catch (e) { toast(errMsg(e), { error: true }); } } })))
      : [h('p', 'No folders yet.')]),
    h('div.btn-row', { style: { marginTop: 'var(--s-5)' } },
      btn('Add folder', { icon: icon('plus'), onClick: async () => { try { await api.library.addFolder(); repaint(); } catch (e) { toast(errMsg(e), { error: true }); } } }),
      btn('Rescan', { cls: 'ghost', icon: icon('refresh'), onClick: scanNow }), status)),
    panel('Artwork and ratings', state.catalog.hasKey ? 'Looks up each title on TMDB once: poster, backdrop, synopsis and the official age rating used by parental controls. Ratings you set yourself are never replaced.' : 'Add a TMDB key under Catalog to fetch posters, synopses and official age ratings for your files.',
      h('div.list',
        listRow('Match files with TMDB', 'Runs after each scan.', toggle(lib.matchMetadata !== false, async v => { try { await api.library.setMatching(v); } catch (e) { toast(errMsg(e), { error: true }); } }, 'Match files')),
        listRow('Match again', 'Clears earlier matches and looks every title up again.', btn('Rematch', { cls: 'sm', onClick: async () => { try { toast('Matching…'); await api.library.rematch(); repaint(); } catch (e) { toast(errMsg(e), { error: true }); } } })))),
    ratingsPanel(repaint),
    panel('Naming', 'Recognised automatically:', h('div.key-list', h('kbd', 'Title (2016).mp4'), h('kbd', 'Show S01E02.mkv'), h('kbd', 'Title.vtt / .srt subtitles'), h('kbd', 'Title.jpg poster'))));
}

// Every local title with its age rating, so any file can be rated in one place.
let ratingFilter = 'all';
function ratingsPanel(repaint) {
  const entries = libraryEntries();
  const ratingOf = e => {
    if (!e.episodes) return e.rating || null;
    const set = new Set(e.episodes.map(x => x.rating || null));
    return set.size === 1 ? [...set][0] : 'mixed';
  };
  const shown = entries.filter(e => ratingFilter === 'all' || (ratingFilter === 'unrated' ? (e.episodes ? e.episodes.some(x => !x.rating) : !e.rating) : isMature({ rating: ratingOf(e) === 'mixed' ? null : ratingOf(e) })));
  const rows = shown.map(e => {
    const r = ratingOf(e);
    const kind = e.episodes ? `Show · ${e.sub}` : `Movie${e.year ? ` · ${e.year}` : ''}`;
    return listRow(e.title, kind,
      h('span.badge', { class: r && r !== 'mixed' ? '' : 'muted' }, r === 'mixed' ? 'Mixed' : r || 'Unrated'),
      btn('Set rating', { cls: 'sm', icon: icon('shield'), onClick: () => setRating(e, () => repaint()) }));
  });
  return panel('Age ratings', `${entries.length} title${entries.length === 1 ? '' : 's'} in Media. Ratings you set here are kept when files are matched again.`,
    h('div', { style: { marginBottom: 'var(--s-4)' } }, segmented([['all', 'All'], ['unrated', 'Unrated'], ['pin', 'Needs settings PIN']], ratingFilter, v => { ratingFilter = v; repaint(); })),
    h('div.list', rows.length ? rows : [h('p', ratingFilter === 'all' ? 'No files yet. Add a folder above.' : 'Nothing in this list.')]));
}

// ---------- Catalog ----------
async function catalogSection(body) {
  const cfg = await api.catalog.config();
  const key = h('input.input', { placeholder: cfg.hasKey ? `Saved key ${cfg.tmdbApiKey}` : 'TMDB API key or read access token', 'data-nav': '', spellcheck: false, style: { flex: 1 } });
  const region = h('input.input', { value: cfg.region, 'data-nav': '', maxlength: 2, style: { width: '6rem', textTransform: 'uppercase' } });
  body.append(
    panel('TMDB connection', 'Titles, artwork and “where to watch” data. Availability is provided by JustWatch through TMDB. A free key is available from themoviedb.org under Settings → API.',
      h('div', { style: { display: 'flex', gap: 'var(--s-3)' }, 'data-nav-group': '' }, key,
        btn('Save key', { cls: 'accent', onClick: async () => {
          if (!key.value.trim()) return;
          try {
            await api.catalog.setConfig({ tmdbApiKey: key.value.trim() });
            state.catalog = await api.catalog.config(); key.value = ''; key.placeholder = `Saved key ${state.catalog.tmdbApiKey}`;
            await api.catalog.test().then(() => toast('Key saved and working')).catch(() => toast('Key saved, but TMDB rejected it. Check the key and your connection.', { error: true }));
          }
          catch (e) { toast(errMsg(e), { error: true }); }
        } }))),
    panel('Region', 'Availability differs by country. Use a two-letter code such as US, CA or GB.',
      h('div', { style: { display: 'flex', gap: 'var(--s-3)' }, 'data-nav-group': '' }, region,
        cfg.hasKey ? btn('Test connection', { cls: 'ghost', onClick: () => api.catalog.test().then(() => toast('TMDB connection works')).catch(() => toast('TMDB did not respond. Check the key and your internet connection.', { error: true })) }) : null,
        btn('Save region', { onClick: async () => { try { await api.catalog.setConfig({ region: region.value.trim().toUpperCase() }); toast('Region saved'); } catch (e) { toast(errMsg(e), { error: true }); } } }))));
}

// ---------- Streaming ----------
const TUNNEL_ERRORS = {
  NOT_WIREGUARD: 'That file is not a WireGuard configuration. Download a WireGuard .conf file from your VPN’s manual setup page.',
  TUNNEL_MISSING: 'The tunnel component is missing from this installation. Reinstall Belvedere.',
  TUNNEL_NOT_CONFIGURED: 'Import a WireGuard file first.',
  TUNNEL_START_FAILED: 'The connection did not start. Check the WireGuard file, or download a new one.'
};
export const tunnelError = e => TUNNEL_ERRORS[e.code] || (e.code === 'ADMIN_LOCKED' ? errMsg(e) : 'The connection could not be reached. Try another server file, or check the internet connection.');

const REGION_COUNTRIES = ['IT', 'GB', 'US', 'FR', 'ES', 'DE', 'JP'];

async function streamingSection(body, repaint) {
  await refreshServices();
  const t = await api.tunnel.status();
  const countryName = code => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch { return code; } };

  // Not YouTube: it stalls playback when it detects ad blocking (its ads are covered and skipped instead).
  const adChips = h('div.chip-set', { 'data-nav-group': '' }, state.services.filter(s => s.id !== 'youtube').map(s => chip(s.name, s.adReduction, async on => {
    try { state.services = await api.services.setAdReduction(s.id, on); } catch (e) { toast(errMsg(e), { error: true }); repaint(); }
  }, { color: s.color })));

  // Ad cover: mute and black out ads with a countdown, back to normal when they end.
  const cover = await api.services.adCover().catch(() => ({ enabled: true, notes: false }));
  const coverPanel = panel('Ad cover', 'While an ad plays, Belvedere mutes it and covers the screen in black with the time left, then brings picture and sound back when the ad ends. It reads the ad label most services show on the player. Press any button to see the ad.',
    h('div.chip-set', { 'data-nav-group': '' }, chip('Cover ads automatically', cover.enabled, async on => {
      try { await api.services.setAdCover(on); } catch (e) { toast(errMsg(e), { error: true }); repaint(); }
    })),
    h('p', { style: { color: 'var(--text-3)', marginTop: 'var(--s-4)' } }, 'If an ad is missed, or something is covered that isn’t an ad, press Black screen during it. Belvedere saves a note of what the player showed (the on-screen labels only) to ad notes, which can be used to fit the detection to that service.'),
    h('div.btn-row', btn('Show ad notes', { cls: 'ghost', icon: icon('folder'), onClick: async () => {
      const ok = await api.services.openAdNotes().catch(() => false);
      if (!ok) toast('No ad notes yet. Press Black screen during an ad to make one.');
    } })),
    h('div.section-label', { style: { marginTop: 'var(--s-6)', marginBottom: 'var(--s-3)' } }, 'Music during ad breaks'),
    h('p', { style: { color: 'var(--text-3)', marginBottom: 'var(--s-3)' } }, 'A piece from the music folder plays at random while an ad is covered, fading in and out, with its name scrolling in the corner. Add mp3, m4a, ogg, flac or wav files to the folder for more.'),
    h('div.chip-set', { 'data-nav-group': '' },
      chip('Play music', cover.music !== false, async on => {
        try { await api.services.setAdMusic({ music: on }); } catch (e) { toast(errMsg(e), { error: true }); repaint(); }
      }),
      ...[['Quiet', 0.5], ['Medium', 0.75], ['Full', 1]].map(([name, v]) => chip(name, Math.abs((cover.volume ?? 1) - v) < 0.01, async () => {
        try { await api.services.setAdMusic({ volume: v }); } catch (e) { toast(errMsg(e), { error: true }); }
        repaint();
      }))),
    h('div.btn-row', btn('Open music folder', { cls: 'ghost', icon: icon('folder'), onClick: () => api.services.openMusicFolder().catch(() => false) })));

  const playPanel = panel('Opening titles', 'A movie starts playing as soon as its page opens on the service, behind the loading screen. A show opens on its page, to choose an episode. If the movie is only to rent or buy, or doesn’t start, the loading screen fades onto its page instead.',
    h('div.chip-set', { 'data-nav-group': '' }, chip('Start movies automatically', cover.autoPlay !== false, async on => {
      try { await api.services.setAutoPlay(on); } catch (e) { toast(errMsg(e), { error: true }); repaint(); }
    })));

  // YouTube's highest quality: 4K is the heaviest to decode.
  const ytPanel = panel('YouTube quality', 'The highest quality YouTube plays at. If 4K videos turn black or stop, hold them at 1440p or 1080p.',
    h('div.chip-set', { 'data-nav-group': '' }, ...[['auto', 'Automatic (up to 4K)'], ['hd1440', '1440p'], ['hd1080', '1080p']].map(([v, name]) =>
      chip(name, (cover.ytQuality || 'auto') === v, async () => { try { await api.services.setYtQuality(v); } catch (e) { toast(errMsg(e), { error: true }); } repaint(); }))));

  const regionName = countryName(t.country);
  const serviceChips = h('div.chip-set', { 'data-nav-group': '' }, state.services.map(s => chip(s.name, t.services.includes(s.id), async on => {
    const ids = on ? [...t.services, s.id] : t.services.filter(x => x !== s.id);
    try { Object.assign(t, await api.tunnel.setServices(ids)); } catch (e) { toast(errMsg(e), { error: true }); repaint(); }
  }, { color: s.color })));
  const countryChips = h('div.chip-set', { 'data-nav-group': '' }, REGION_COUNTRIES.map(code => chip(countryName(code), code === t.country, async () => {
    try { await api.tunnel.setCountry(code); } catch (e) { toast(errMsg(e), { error: true }); }
    repaint();
  })));

  const here = h('span', 'Checking…');
  const checkHere = async () => {
    here.textContent = 'Checking…';
    try {
      const r = await api.tunnel.where();
      here.textContent = r.country ? `${countryName(r.country)}${r.country === t.country ? ' ✓' : ''}` : 'Unknown';
    } catch { here.textContent = 'Could not check (offline?)'; }
  };
  checkHere();

  const wg = t.mode === 'wireguard';
  const regionPanel = panel('Region', `Some audio tracks and titles only appear when a service is opened from another country. Mark only those services; every other service connects directly, as it would without a VPN.`,
    h('div.list',
      listRow('Country', null, countryChips),
      listRow('Current connection', 'Belvedere’s connection right now, for services that aren’t marked.', h('span.region-here', here), btn('Check', { cls: 'sm', icon: icon('refresh'), onClick: checkHere }))),
    h('div.section-label', { style: { marginTop: 'var(--s-6)', marginBottom: 'var(--s-3)' } }, `Services that open in ${regionName}`),
    serviceChips);

  // Recommended: Belvedere routes the marked services itself through a WireGuard
  // file from the VPN account; the Surfshark app isn't needed for Belvedere.
  const result = h('p.setup-result', { style: { marginTop: 'var(--s-4)' } }, t.running ? 'Connected.' : '');
  const test = async () => {
    result.className = 'setup-result'; result.textContent = 'Connecting…';
    try {
      const r = await api.tunnel.test();
      result.textContent = r.country ? `Connected. Marked services open in ${countryName(r.country)}.` : 'Connected.';
      result.className = 'setup-result ok';
    } catch (e) { result.textContent = tunnelError(e); result.className = 'setup-result error'; }
  };
  const importFile = async () => {
    try { const next = await api.tunnel.import(t.name); if (next) { toast('Connection saved'); repaint(); } }
    catch (e) { toast(tunnelError(e), { error: true }); }
  };
  const setMode = async on => { try { await api.tunnel.setMode(on ? 'wireguard' : 'app'); } catch (e) { toast(errMsg(e), { error: true }); } repaint(); };
  const routedPanel = panel('VPN for marked services only', `Recommended. Belvedere sends only the marked services through Surfshark, and every other service (Netflix included) uses your normal connection. Set this up once:`,
    h('ol.steps',
      h('li', 'In a web browser (not the Surfshark app), sign in at surfshark.com and open VPN → Manual setup → Desktop or mobile → WireGuard.'),
      h('li', `Choose “I don’t have a key pair”, name it and choose Generate a new key pair. Then choose a location in ${regionName} and download its file.`),
      h('li', 'Import the file below, turn this on and choose Test.'),
      h('li', 'While you use Belvedere, keep the Surfshark app disconnected, or in the app open Settings → VPN settings → Bypasser, turn on Bypass VPN and add Belvedere under Select apps.')),
    h('div.list', { style: { marginTop: 'var(--s-5)' } },
      listRow('Send only marked services through the VPN', wg ? `On: marked services use the WireGuard file; the rest connect directly.` : 'Off: Belvedere uses whatever connection the PC gives it.', toggle(wg, setMode, 'Send only marked services through the VPN')),
      t.configured ? listRow('WireGuard file', t.endpoint, wg ? btn('Test', { cls: 'sm', icon: icon('globe'), onClick: test }) : null, btn('Replace…', { cls: 'sm ghost', onClick: importFile }),
        btn('Remove', { cls: 'sm ghost', icon: icon('trash'), onClick: async () => {
          if (await confirm({ title: 'Remove the WireGuard file?', message: 'Belvedere goes back to using the PC’s own connection.', okLabel: 'Remove', danger: true })) { await api.tunnel.remove().catch(e => toast(errMsg(e), { error: true })); repaint(); }
        } })) : listRow('WireGuard file', 'The .conf file from step 2. Keep it private: it works like a password for your VPN account.',
        btn('Import…', { cls: 'sm accent', icon: icon('folder'), onClick: importFile }))),
    wg ? result : null,
    !t.available ? h('p.setup-result.error', { style: { marginTop: 'var(--s-4)' } }, TUNNEL_ERRORS.TUNNEL_MISSING) : null);

  const surfsharkPanel = panel('Alternative: the Surfshark app for all of Belvedere', 'Simpler, but while Surfshark is connected every service in Belvedere opens from that country, and Netflix in particular blocks VPN connections or asks you to verify your sign-in.',
    h('ol.steps',
      h('li', 'In Surfshark, open Settings → VPN settings → Bypasser. Turn on Route via VPN, choose Select apps, and add Belvedere.'),
      h('li', `Connect to a server in ${regionName} when you want the marked services, and disconnect before opening the others.`)));

  body.append(...[
    playPanel,
    ytPanel,
    coverPanel,
    panel('Ad reduction', 'Blocks most ad and tracking requests inside the chosen services, using the filter lists popular ad blockers use. Ads built into the video stream itself, common on Tubi, Pluto TV and ad-supported plans, cannot be removed this way. If a service stops working, switch it off here.', adChips),
    regionPanel, routedPanel, wg ? null : surfsharkPanel].filter(Boolean));
}

// ---------- Remote ----------
const ACTIONS = [['up', 'Up'], ['down', 'Down'], ['left', 'Left'], ['right', 'Right'], ['select', 'Select / OK'], ['back', 'Back'], ['home', 'Home'], ['playPause', 'Play / Pause'], ['menu', 'Menu / Filters']];
// Quick buttons for ads that get through; they work over streaming services too.
const QUICK_ACTIONS = [
  ['blackout', 'Black screen', 'Press again, or any other button, to bring the picture back.'],
  ['mute', 'Mute', 'Silences every service at once. Press again for sound.'],
  ['save', 'Save to My List', 'Adds the selected title to My List. Press again to take it off.'],
  ['hide', 'Hide title', 'Takes the selected title off Home, Discover and Search at once. Restore it under Hidden titles.']
];
const actionLabel = id => (ACTIONS.find(a => a[0] === id) || QUICK_ACTIONS.find(a => a[0] === id) || [id, id])[1];

// Black screen and mute: assign any remote button, keyboard key or controller
// button (other than the ones used for moving around).
function quickPanel(map, saveMap, device) {
  const assign = async (action, label) => {
    toast(device === 'xbox' ? `Press the controller button or key for “${label}”` : `Press the remote button or key for “${label}”`);
    const key = await input.learnNext();
    const pad = /^Pad(\d+)$/.exec(key);
    if (pad && input.PAD_RESERVED.has(Number(pad[1]))) { toast(`${input.keyLabel(key)} is used for moving around Belvedere. Choose another button.`, { error: true }); return; }
    const taken = Object.entries(map).find(([a, keys]) => a !== action && keys.includes(key));
    if (taken && QUICK_ACTIONS.some(q => q[0] === taken[0])) { toast(`${input.keyLabel(key)} is already set to ${actionLabel(taken[0])}.`, { error: true }); return; }
    // A button can do one thing: take it from any other action it was set to.
    const next = Object.fromEntries(Object.entries(map).map(([a, keys]) => [a, a === action ? [...new Set([...keys, key])] : keys.filter(k => k !== key)]));
    await saveMap(next);
    toast(`${input.keyLabel(key)} now does ${label}.`);
  };
  return panel('Quick buttons', 'Black screen and mute are for ads that get through, and work everywhere, streaming services included. Save to My List and Hide title work on Belvedere’s own screens.',
    h('div.list', QUICK_ACTIONS.map(([action, label, hint]) => listRow(label, hint,
      h('div.key-list', (map[action] || []).length ? map[action].map(k => h('kbd', input.keyLabel(k))) : h('span.muted', 'Not set')),
      btn('Assign button', { cls: 'sm', onClick: () => assign(action, label) }),
      (map[action] || []).length ? btn('Clear', { cls: 'sm ghost', onClick: () => saveMap({ ...map, [action]: [] }) }) : null))));
}

async function remoteSection(body, repaint) {
  const settings = await api.settings.get();
  const device = settings.remote.device || 'remote';
  const map = structuredClone(input.getKeymap());
  const last = h('span', device === 'xbox' ? 'Press any button on the controller.' : 'Press any button on your remote.');
  const stopRaw = input.onRaw(e => {
    const label = e.code === 'gamepad' ? e.key.replace(/^Gamepad /, '') : (e.key === ' ' ? 'Space' : e.key);
    last.replaceChildren(h('kbd', label), h('span', e.action ? `→ ${actionLabel(e.action)}` : '→ not mapped'));
  });
  const saveMap = async next => {
    try { await api.settings.set('remote', { ...settings.remote, keymap: next }); input.setKeymap(next); repaint(); }
    catch (e) { toast(errMsg(e), { error: true }); }
  };
  const pick = async id => { if (id === device) return; await api.settings.setDevice(id).catch(() => {}); padmode.setDevice(id); repaint(); };
  body.append(panel('Controller', 'Choose what you use to control Belvedere. A keyboard and mouse always work too.', deviceChoice(device, pick)));
  body.append(quickPanel(map, saveMap, device));
  if (device === 'xbox') {
    body.append(
      panel('Connect your controller', PAIR_XBOX, h('div.input-test', icon('gamepad'), last)),
      panel('Buttons', 'Streaming services are websites, so the controller drives a pointer there as well as the arrow keys.', xboxLayout()));
  } else {
    body.append(
      panel('Test your remote', PAIR_REMOTE, h('div.input-test', icon('remote'), last)),
      panel('Button mapping', 'Add a button when your remote sends a key Belvedere doesn’t recognise.',
        h('div.list', ACTIONS.map(([action, label]) => listRow(label, null,
          h('div.key-list', map[action].map(k => h('kbd', k === ' ' ? 'Space' : k))),
          btn('Add button', { cls: 'sm', onClick: async () => {
            toast(`Press the button for “${label}”`);
            const key = await input.learnNext();
            if (!map[action].includes(key)) await saveMap({ ...map, [action]: [...map[action], key] });
          } })))),
        h('div.btn-row', { style: { marginTop: 'var(--s-5)' } }, btn('Reset to defaults', { cls: 'ghost', icon: icon('refresh'), onClick: () => saveMap(null) }))));
  }
  return stopRaw;
}

// ---------- Display ----------
export async function displaySection(body, repaint) {
  const s = await api.settings.get();
  const set = async patch => { try { s.display = await api.settings.set('display', { ...s.display, ...patch }); document.documentElement.classList.toggle('reduce-motion', Boolean(s.display.reduceMotion)); } catch (e) { toast(errMsg(e), { error: true }); } };
  const startup = await api.app.getStartup().catch(() => false);
  // Which screen Belvedere opens on.
  const screens = await api.display.list().catch(() => []);
  const screenName = d => `Screen ${d.number} · ${d.width}×${d.height}${d.width >= 3800 ? ' (4K)' : ''}${d.primary ? ' · main' : ''}`;
  const screenChips = h('div.chip-set', { 'data-nav-group': '' }, screens.map(d => chip(screenName(d), d.chosen, async () => {
    try { await api.display.choose(d.id); toast(`Belvedere now opens on screen ${d.number}.`); }
    catch (e) { toast(errMsg(e), { error: true }); }
    repaint();
  })));
  // Interface size: larger on a 4K screen by default.
  const size = await api.display.size().catch(() => ({ value: 'auto', sizes: [1, 1.25, 1.5, 1.75, 2], auto: 1 }));
  const sizeChips = h('div.chip-set', { 'data-nav-group': '' },
    chip(`Automatic (${Math.round(size.auto * 100)}%)`, size.value === 'auto', async () => { try { await api.display.setSize('auto'); } catch (e) { toast(errMsg(e), { error: true }); } repaint(); }),
    ...size.sizes.map(v => chip(`${Math.round(v * 100)}%`, size.value === v, async () => { try { await api.display.setSize(v); } catch (e) { toast(errMsg(e), { error: true }); } repaint(); })));
  body.append(panel('Display', null, h('div.list',
    listRow('Interface size', 'How large menus, titles and text appear. Automatic makes everything 50% larger on a 4K screen, for the sofa. Streaming services keep their own size.', sizeChips),
    screens.length > 1 ? listRow('Open on', 'The screen Belvedere opens on. It moves there now, and opens there from now on (or on the main screen while that one isn’t connected).', screenChips) : null,
    listRow('Start with Windows', 'Opens Belvedere when you sign in to the PC, for a console-like setup.', toggle(startup, async v => { try { await api.app.setStartup(v); } catch (e) { toast(errMsg(e), { error: true }); } }, 'Start with Windows')),
    listRow('Start in full screen', 'Recommended for TVs.', toggle(s.display.startFullscreen, v => set({ startFullscreen: v }), 'Start full screen')),
    listRow('Reduce motion', 'Turns off focus and page animations.', toggle(s.display.reduceMotion, v => set({ reduceMotion: v }), 'Reduce motion')),
    listRow('Black out the other screens', 'While Belvedere is up, other monitors go black. Moving the mouse brings them back.', toggle(s.display.coverOthers !== false, async v => { await set({ coverOthers: v }); repaint(); }, 'Black out the other screens')),
    ...(s.display.coverOthers !== false ? [
      listRow('Black again after', 'Once the mouse has been still this long.', h('div.chip-set', { 'data-nav-group': '' },
        ...[[30, '30 sec'], [60, '1 min'], [120, '2 min'], [300, '5 min']].map(([v, label]) => chip(label, (s.display.coverAfter || 60) === v, async () => { await set({ coverAfter: v }); repaint(); })))),
      listRow('Also turn down the monitor', 'Sets its brightness to 0 while black, and back after (if the monitor allows it: DDC/CI on in its menu).', toggle(Boolean(s.display.coverDim), v => set({ coverDim: v }), 'Also turn down the monitor'))
    ] : []),
    listRow('Full screen', 'Toggle now.', btn('Toggle', { cls: 'sm', icon: icon('maximize'), onClick: () => api.app.toggleFullscreen() })))));
}

// ---------- Updates ----------
async function updatesSection(body) {
  const box = h('div');
  const paint = st => {
    const label = { idle: 'Not checked yet', checking: 'Checking…', current: 'You’re up to date', available: `Version ${st.available?.version} is available`, downloading: `Downloading… ${st.progress || 0}%`, ready: 'Ready to install', error: st.error, unavailable: st.error }[st.state] || st.state;
    box.replaceChildren(
      panel('Software update', `Installed version ${st.version}${st.lastChecked ? ` · last checked ${new Date(st.lastChecked).toLocaleString()}` : ''}`,
        h('div.list',
          listRow(label, st.state === 'available' ? 'Downloads the update, then restarts Belvedere into it.' : st.state === 'downloading' ? 'Belvedere restarts by itself when the download finishes.' : null,
            st.state === 'available' ? btn('Update now', { cls: 'accent', icon: icon('download'), attrs: { 'data-nav-autofocus': '' }, onClick: async () => { paint({ ...st, state: 'downloading', progress: 0 }); paint(await api.updates.updateNow()); } }) : null,
            st.state === 'ready' ? btn('Restart and install', { cls: 'accent', icon: icon('power'), onClick: () => api.updates.install() }) : null,
            !['available', 'ready', 'downloading', 'checking'].includes(st.state) ? btn('Check for updates', { icon: icon('refresh'), onClick: async () => { paint({ ...st, state: 'checking' }); paint(await api.updates.check()); } }) : null)),
        st.state === 'downloading' ? h('div.progress-bar', { style: { marginTop: 'var(--s-4)' } }, h('span', { style: { width: `${st.progress || 0}%` } })) : null,
        st.available?.notes ? h('div', { style: { marginTop: 'var(--s-5)' } }, h('div.section-label', { style: { marginTop: 0, marginBottom: 'var(--s-3)' } }, 'What’s new'), h('p', { style: { whiteSpace: 'pre-line' } }, st.available.notes)) : null),
      panel('Install from a file', 'For offline machines: choose a Belvedere installer you downloaded yourself.',
        h('div.btn-row', btn('Choose installer…', { icon: icon('folder'), onClick: () => api.updates.installFromFile() }))));
  };
  paint(await api.updates.status());
  body.append(box);
  return api.updates.onStatus(paint);
}

// ---------- Reports: bugs, features, polish (kept in reports.log beside the log) ----------
function reportPanel() {
  let kind = 'bug';
  const kinds = choice([['bug', 'Bug'], ['feature', 'Feature request'], ['polish', 'Polish']], kind, v => { kind = v; text.placeholder = HINT[v]; });
  const HINT = { bug: 'What happened, where, and what you expected instead…', feature: 'What you would like Belvedere to do…', polish: 'What could look or feel better…' };
  const text = h('textarea.input.report-text', { 'data-nav': '', rows: 5, maxlength: 4000, placeholder: HINT.bug, 'aria-label': 'Report' });
  const recent = h('div.report-list');
  const paintRecent = async () => {
    const list = await api.app.reports().catch(() => []);
    recent.replaceChildren(...(list.length ? [h('h4', 'Recent reports')] : []), ...list.map(r => h('div.report-item',
      h('div.report-meta', h('span.report-kind', r.kind), h('span', new Date(r.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))),
      h('p', r.text))));
  };
  const save = async () => {
    if (!text.value.trim()) { toast('Write the report first.', { error: true }); return; }
    try { await api.app.report(kind, text.value); text.value = ''; toast('Report saved to reports.log'); paintRecent(); }
    catch { toast('The report couldn’t be saved.', { error: true }); }
  };
  paintRecent();
  return panel('Bug report or feature request', 'Saved to reports.log in the logs folder (Open logs), apart from the technical log. Upload both when asking for changes.',
    h('div.report-box', kinds, text,
      h('div.btn-row', { 'data-nav-group': '' }, btn('Save report', { cls: 'primary', icon: icon('check'), onClick: save }), btn('Open logs', { cls: 'ghost', icon: icon('folder'), onClick: () => api.app.openLogs() }))),
    recent);
}

// ---------- About ----------
async function aboutSection(body) {
  const info = await api.app.info();
  const tmdb = state.catalog.hasKey ? await api.catalog.test().then(() => 'Connected').catch(() => 'Key saved, not responding') : 'No key';
  const drm = { ready: 'Ready', unavailable: 'Not installed yet (needs internet on first start)', missing: 'Not supported by this build', unknown: 'Checking' }[info.widevine] || info.widevine;
  const signedIn = state.services.filter(s => s.signedIn).map(s => s.name);
  body.append(
    panel('Status', 'Share this when asking for help.', h('div.list',
      listRow('Version', `${info.version} · Electron ${info.electron}${info.packaged ? '' : ' · development'}`),
      listRow('Streaming copy protection (Widevine)', drm),
      listRow('Catalog (TMDB)', tmdb),
      listRow('Signed-in services', signedIn.length ? signedIn.join(', ') : 'None'),
      listRow('Media', `${state.library.items.length} files in ${state.library.folders.length} folders`),
      listRow('Data folder', info.dataDir || '', btn('Open logs', { cls: 'sm', icon: icon('folder'), onClick: () => api.app.openLogs() })))),
    reportPanel(),
    panel('Setup', null, h('div.list', listRow('Run the setup guide again', 'Walks through profiles, PIN, catalog, services, ads, YouTube, folders, games, screens and the remote.', btn('Start', { cls: 'sm', onClick: () => router.go('setup', {}, { root: true }) })))),
    panel('Credits', null, h('p', 'This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability data is provided by JustWatch.')));
}

// ---------- Backup ----------
async function backupSection(body) {
  body.append(
    panel('Back up settings', 'Saves profiles, PINs, services, folders, ratings, watch progress, My List and remote buttons to one file. Streaming logins are not included; sign in again after a restore.',
      h('div.btn-row', btn('Save backup…', { icon: icon('download'), onClick: async () => { const f = await api.backup.export().catch(() => null); if (f) toast('Backup saved'); } }))),
    panel('Restore', 'Replaces everything on this PC with the backup. Belvedere reloads afterwards.',
      h('div.btn-row', btn('Restore from file…', { icon: icon('folder'), onClick: async () => {
        if (!(await confirm({ title: 'Restore a backup?', message: 'Current profiles and settings on this PC will be replaced.', okLabel: 'Restore', danger: true }))) return;
        try { await api.backup.import(); } catch (e) { toast(e.code === 'NOT_A_BACKUP' ? 'That file is not a Belvedere backup.' : errMsg(e), { error: true }); }
      } }))));
}

// ---------- Watch history (Main profile only) ----------
let historyFilter = 'all';
let historyShown = 50;
async function historySection(body, repaint) {
  let list;
  try { list = await api.history.list(); }
  catch { body.append(panel('Watch history', 'Only the Main profile can see the watch history.')); return; }
  const profiles = [...new Map(list.map(e => [e.profileId, e.profileName])).entries()];
  if (historyFilter !== 'all' && !profiles.some(([id]) => id === historyFilter)) historyFilter = 'all';
  const shown = list.filter(e => historyFilter === 'all' || e.profileId === historyFilter);
  const whereOf = e => e.source === 'local' ? 'Media' : (serviceById(e.service)?.name || e.service || 'Streaming');
  const dayOf = t => {
    const d = new Date(t), today = new Date();
    const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 86400e3);
    return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  };
  const timeOf = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const remove = async e => {
    try { await api.history.remove([e.id]); toast(`Removed ${e.title} from the history`); repaint(); }
    catch (err) { toast(errMsg(err), { error: true }); }
  };
  const clearShown = async () => {
    const who = historyFilter === 'all' ? 'every profile' : profiles.find(([id]) => id === historyFilter)?.[1];
    if (!await confirm({ title: 'Clear the watch history?', message: `Removes ${shown.length} entr${shown.length === 1 ? 'y' : 'ies'} for ${who}. This can’t be undone.`, okLabel: 'Clear', danger: true })) return;
    try { await api.history.clear(historyFilter === 'all' ? null : historyFilter); toast('Watch history cleared'); repaint(); }
    catch (err) { toast(errMsg(err), { error: true }); }
  };

  const rows = [];
  let lastDay = null;
  for (const e of shown.slice(0, historyShown)) {
    const day = dayOf(e.at);
    if (day !== lastDay) { rows.push(h('div.section-label.history-day', day)); lastDay = day; }
    rows.push(listRow([e.title, e.episode].filter(Boolean).join(' · '), [whereOf(e), e.profileName, timeOf(e.at)].join(' · '),
      btn('Remove', { cls: 'sm ghost', icon: icon('trash'), onClick: () => remove(e) })));
  }
  body.append(panel('Watch history', 'Every title started in Belvedere, on every profile, from the services and Media. Only the Main profile sees this page.',
    profiles.length > 1 ? h('div', { style: { marginBottom: 'var(--s-5)' } }, segmented([['all', 'All profiles'], ...profiles.map(([id, name]) => [id, name])], historyFilter, v => { historyFilter = v; historyShown = 50; repaint(); })) : null,
    shown.length ? h('div.list', rows) : h('p', { style: { color: 'var(--text-3)' } }, 'Nothing watched yet.'),
    h('div.btn-row', { style: { marginTop: 'var(--s-5)' } },
      shown.length > historyShown ? btn(`Show more (${shown.length - historyShown})`, { onClick: () => { historyShown += 100; repaint(); } }) : null,
      shown.length ? btn(historyFilter === 'all' ? 'Clear all' : 'Clear this profile’s history', { cls: 'ghost', icon: icon('trash'), onClick: clearShown }) : null)));
}

// ---------- Titles hidden from the home page (this profile) ----------
async function hiddenSection(body, repaint) {
  const list = await api.feed.hidden().catch(() => []);
  const restore = async (ids, msg) => {
    try { await unhide(ids); toast(msg); repaint(); }
    catch (err) { toast(errMsg(err), { error: true }); }
  };
  const kind = i => i.source === 'local' ? 'Media' : (serviceById(i.service)?.name || (i.type === 'tv' ? 'Series' : 'Movie'));
  body.append(panel('Hidden titles', `Titles ${state.profile ? `${state.profile.name} has` : 'this profile has'} hidden with “Hide from feed” or the Hide title button. They don’t appear on Home, in Discover or in Search. Restore one to show it again.`,
    list.length
      ? h('div.list', list.map(i => listRow(i.title, [kind(i), i.year].filter(Boolean).join(' · '),
          btn('Restore', { cls: 'sm ghost', icon: icon('refresh'), onClick: () => restore([i.id], `${i.title} is back on Home`) }))))
      : h('p', { style: { color: 'var(--text-3)' } }, 'Nothing hidden.'),
    list.length > 1 ? h('div.btn-row', { style: { marginTop: 'var(--s-5)' } },
      btn('Restore all', { cls: 'ghost', icon: icon('refresh'), onClick: () => restore(list.map(i => i.id), 'All hidden titles are back on Home') })) : null));
}

// Trusted YouTube channels for the YouTube tab: added by a link, shared by every
// profile (kids profiles see only the channels marked for them).
const YT_ERRORS = {
  YT_LINK_EMPTY: 'Paste a link to a YouTube channel first.',
  YT_LINK_BAD: 'That isn’t a YouTube link. Use the channel’s address, such as youtube.com/@name.',
  YT_NOT_FOUND: 'No channel was found at that link.',
  YT_ALREADY: 'That channel is already on the list.',
  YT_OFFLINE: 'YouTube couldn’t be reached. Check the connection and try again.'
};
const MODE_LABEL = { fill: 'Fill the screen (window, frame outside the screen)', borderless: 'Fill the screen (frameless window)', native: 'Emulator’s own full screen', flag: 'Emulator’s own full screen, from the start' };
export async function gamesSection(body, repaint) {
  const [st, systems] = await Promise.all([api.games.status().catch(() => ({ root: 'C:\\emulation' })), api.games.list({ refresh: true }).catch(() => [])]);
  const act = fn => async () => { try { await fn(); repaint(); } catch (e) { toast(errMsg(e), { error: true }); } };
  const keys = await api.games.igdb().catch(() => ({ clientId: '', hasSecret: false }));
  const idField = h('input.input', { 'data-nav': '', value: keys.clientId, spellcheck: false, placeholder: 'Client ID', style: { flex: 1 } });
  const secretField = h('input.input', { 'data-nav': '', type: 'password', spellcheck: false, placeholder: keys.hasSecret ? 'Saved (type to replace)' : 'Client Secret', style: { flex: 1 } });
  const keyResult = h('p.setup-result', keys.clientId && keys.hasSecret ? 'Keys saved. Box art and game details come from IGDB.' : '');
  const saveKeys = async () => {
    keyResult.className = 'setup-result'; keyResult.textContent = 'Checking the keys with Twitch…';
    try { await api.games.setIgdb(idField.value, secretField.value); keyResult.className = 'setup-result ok'; keyResult.textContent = 'Keys work. Games are being looked up on IGDB; box art appears on the Games tab as they are found.'; secretField.value = ''; }
    catch (e) { keyResult.className = 'setup-result error'; keyResult.textContent = errMsg(e); }
  };
  body.append(
    panel('Game information (IGDB)', 'Box art, descriptions, release years and genres come from IGDB, using a Twitch application’s Client ID and Client Secret (dev.twitch.tv → Your Console → Applications). They stay on this PC.',
      h('div.btn-row', { 'data-nav-group': '' }, idField, secretField, btn('Save and test', { cls: 'accent', icon: icon('check'), onClick: saveKeys })), keyResult),
    panel('Games folder', 'One folder holds a folder per system: system_nes, system_snes, system_n64, system_gba, system_gc and system_xbox, each with its emulator and its games (sub-folders too). Box art: an image with the game’s file name beside it, or in a covers folder. A system picture: icon.png in its folder.',
      h('div.list', listRow('Folder', st.root, h('div.btn-row', { 'data-nav-group': '' },
        btn('Change', { cls: 'sm', icon: icon('folder'), onClick: act(() => api.games.chooseRoot()) }),
        btn('Open', { cls: 'ghost sm', icon: icon('external'), onClick: () => api.games.openFolder().then(ok => ok || toast('That folder doesn’t exist yet.', { error: true })) }))))),
    panel('Systems', 'How each game fills Belvedere’s screen. Fill the screen stretches the emulator’s window, without its frame and menu, over the screen. Emulator’s own full screen uses the emulator’s full-screen mode; some emulators can only use it on the main screen.',
      h('div.list', systems.map(s => listRow(`${s.name} · ${s.emulator}`,
        !s.found ? `Folder not found: ${s.folder}` : !s.ready ? `${s.emulator} not found in ${s.folder}` : `${s.games.length} game${s.games.length === 1 ? '' : 's'} · ${s.exe}`,
        h('div.chip-set', { 'data-nav-group': '' }, s.modes.map(m => chip(MODE_LABEL[m], s.mode === m, act(() => api.games.setMode(s.id, m))))))))));
}

export async function youtubeSection(body, repaint) {
  let channels = await api.youtube.channels().catch(() => []);
  const link = h('input.input', { placeholder: 'Channel link, e.g. https://www.youtube.com/@channelname', 'data-nav': '', spellcheck: false, style: { flex: 1 } });
  const result = h('p.setup-result');
  const addIt = async () => {
    result.className = 'setup-result'; result.textContent = 'Looking up the channel…';
    try {
      const before = new Set(channels.map(c => c.id));
      channels = await api.youtube.add(link.value);
      const added = channels.find(c => !before.has(c.id));
      toast(`Added ${added ? added.name : 'the channel'}`);
      repaint();
    } catch (e) { result.className = 'setup-result error'; result.textContent = YT_ERRORS[e.code] || YT_ERRORS[e.message] || errMsg(e); }
  };
  link.addEventListener('keydown', e => { if (e.key === 'Enter') addIt(); });
  const act = fn => async () => { try { channels = await fn(); repaint(); } catch (e) { toast(errMsg(e), { error: true }); } };
  body.append(
    panel('Add a channel', 'Paste a link to a YouTube channel (its @name address, a /channel/ address, or one of its videos). Its latest videos appear on the YouTube tab, newest first; anything from the last 30 days is marked New.',
      h('div.btn-row', { 'data-nav-group': '' }, link, btn('Add channel', { cls: 'accent', icon: icon('plus'), onClick: addIt })), result),
    panel('Channels', channels.length ? 'Shown on the YouTube tab in this order. Kids profiles see only the channels marked for them.' : 'No channels yet.',
      channels.length ? h('div.list', channels.map((c, i) => h('div.list-row.yt-channel-row', { 'data-nav-group': '' },
        c.avatar ? h('img.yt-avatar', { src: c.avatar, alt: '' }) : h('span.yt-avatar'),
        h('div.label', h('strong', c.name), h('span', c.handle || c.url)),
        h('span', { style: { color: 'var(--text-3)', fontSize: 'var(--fs-sm)' } }, 'Kids profiles'),
        toggle(Boolean(c.kids), on => api.youtube.setKids(c.id, on).catch(e => toast(errMsg(e), { error: true })), `Show ${c.name} to kids profiles`),
        i > 0 ? btn('Up', { cls: 'sm ghost', onClick: act(() => api.youtube.move(c.id, -1)) }) : null,
        i < channels.length - 1 ? btn('Down', { cls: 'sm ghost', onClick: act(() => api.youtube.move(c.id, 1)) }) : null,
        btn('Remove', { cls: 'sm ghost danger', icon: icon('trash'), onClick: async () => {
          if (await confirm({ title: `Remove ${c.name}?`, message: 'Its videos leave the YouTube tab. Videos saved to Watch later stay there.', okLabel: 'Remove', danger: true })) act(() => api.youtube.remove(c.id))();
        } })))) : null));
}

const RENDER = { services: (body) => renderServices(body, { embedded: true }), games: gamesSection, youtube: youtubeSection, hidden: hiddenSection, history: historySection, streaming: streamingSection, backup: backupSection, profiles: profilesSection, parental: parentalSection, library: librarySection, catalog: catalogSection, remote: remoteSection, display: displaySection, updates: updatesSection, about: aboutSection };

export async function render(el, params) {
  let section = params.section || 'profiles';
  let cleanup = null;
  const nav = h('nav.settings-nav', { 'data-nav-group': '' });
  const panelEl = h('div.settings-panel');

  const show = async (focusPanel = false) => {
    if (cleanup) { cleanup(); cleanup = null; }
    params.section = section;
    for (const b of nav.children) b.classList.toggle('is-on', b.dataset.section === section);
    const body = h('div');
    panelEl.replaceChildren(body);
    const parental = await api.parental.get();
    if (!parental.unlocked && !OPEN_SECTIONS.has(section)) {
      body.append(h('div.empty', { style: { margin: 0 } }, icon('lock'), h('h3', 'Settings are locked'), h('p', 'Enter the settings PIN to change profiles, services and parental controls.'),
        h('div.btn-row', btn('Unlock', { cls: 'accent', icon: icon('unlock'), onClick: async () => {
          const ok = await pinPrompt({ title: 'Settings PIN', verify: async p => { try { await api.parental.unlock(p); return true; } catch { return false; } } });
          if (ok) show(true);
        } }))));
    } else {
      cleanup = await RENDER[section](body, () => show(true)) || null;
    }
    if (focusPanel) requestAnimationFrame(() => panelEl.querySelector('[data-nav]')?.focus());
  };

  if (MAIN_ONLY.has(section) && !state.profile?.isMain) section = 'profiles';
  for (const [id, label, ic] of SECTIONS.filter(([id]) => !MAIN_ONLY.has(id) || state.profile?.isMain)) {
    const b = h('button', { 'data-nav': '', type: 'button', 'data-section': id, 'data-nav-autofocus': id === section ? '' : null }, icon(ic), label);
    b.addEventListener('click', () => { section = id; show(); });
    nav.append(b);
  }
  el.append(h('header.page-head', h('h1', 'Settings'), isMock ? h('span.badge', 'Browser preview') : null), h('div.settings-layout', nav, panelEl));
  await show();
  return () => cleanup && cleanup();
}

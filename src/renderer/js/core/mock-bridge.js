// Browser-only stand-in for the Electron bridge. Sample data, no network.
const SERVICES = [
  ['netflix', 'Netflix', '#E50914'], ['disney', 'Disney+', '#113CCF'], ['max', 'HBO Max', '#002BE7'],
  ['prime', 'Prime Video', '#00A8E1'], ['hulu', 'Hulu', '#1CE783'], ['appletv', 'Apple TV+', '#6E7378'],
  ['peacock', 'Peacock', '#C9A100'], ['paramount', 'Paramount+', '#0064FF'], ['tubi', 'Tubi', '#7B2FF7', true],
  ['pluto', 'Pluto TV', '#0E9F8E', true], ['youtube', 'YouTube', '#FF0033']
].map(([id, name, color, free], i) => free ? { id, name, color, free, enabled: true, signedIn: true, detection: 'free' }
  : { id, name, color, enabled: i < 4, signedIn: i < 3, detection: i % 2 ? 'manual' : 'automatic' })
 .map(s => ({ ...s, adReduction: ['tubi', 'pluto', 'youtube'].includes(s.id), routed: false }));
const tunnel = { mode: 'app', country: 'IT', configured: false, name: 'Italy', endpoint: null, services: [], running: false, available: true };

const TITLES = [
  ['The Long Meridian', 'movie', 2024, 'PG-13', 8.1, 'netflix'], ['Harbor Lights', 'tv', 2023, 'TV-14', 7.8, 'max'],
  ['Paper Lanterns', 'movie', 2022, 'PG', 7.2, 'disney'], ['Northbound', 'tv', 2025, 'TV-MA', 8.6, 'netflix'],
  ['Quiet Engines', 'movie', 2021, 'R', 7.4, 'prime'], ['The Orchard', 'tv', 2024, 'TV-PG', 7.0, 'disney'],
  ['Saltwater', 'movie', 2019, 'PG-13', 6.9, 'max'], ['Glass Cities', 'tv', 2022, 'TV-14', 8.2, 'prime'],
  ['Little Comet', 'movie', 2023, 'G', 7.6, 'disney'], ['Undertow', 'movie', 2025, 'R', 7.9, 'netflix'],
  ['Field Notes', 'tv', 2021, 'TV-G', 7.3, 'hulu'], ['Copper Sky', 'movie', 2020, 'PG', 6.8, 'prime'],
  ['Midnight Ferry', 'tv', 2025, 'TV-MA', 8.0, 'max'], ['Wildflower Road', 'movie', 2018, 'PG', 7.1, 'netflix']
];
const svc = id => SERVICES.find(s => s.id === id);
const catalog = TITLES.map(([title, type, year, rating, score, service], i) => ({
  id: `${type}-${1000 + i}`, tmdbId: 1000 + i, source: 'stream', type, title, year, rating, score, service,
  overview: 'A placeholder synopsis shown in browser preview mode. Connect a TMDB key in Settings to load real titles, artwork and availability from your services.',
  poster: null, backdrop: null, genreIds: [18]
}));

const library = {
  folders: ['D:\\Media\\Movies', 'D:\\Media\\Shows'], lastScan: Date.now(),
  items: [
    { id: 'l1', source: 'local', type: 'movie', title: 'Home Movies 2019', year: 2019, rating: null, path: 'D:\\Media\\Movies\\Home Movies 2019.mp4' },
    { id: 'l2', source: 'local', type: 'movie', title: 'Arrival', year: 2016, rating: 'PG-13', path: 'D:\\Media\\Movies\\Arrival (2016).mkv' },
    { id: 'l3', source: 'local', type: 'movie', title: 'The Iron Giant', year: 1999, rating: 'PG', path: 'D:\\Media\\Movies\\The Iron Giant (1999).mp4' },
    { id: 'l4', source: 'local', type: 'tv', title: 'Planet Survey', season: 1, episode: 1, rating: 'TV-G', path: 'D:\\Media\\Shows\\Planet.Survey.S01E01.mp4' },
    { id: 'l5', source: 'local', type: 'tv', title: 'Planet Survey', season: 1, episode: 2, rating: 'TV-G', path: 'D:\\Media\\Shows\\Planet.Survey.S01E02.mp4' },
    { id: 'l6', source: 'local', type: 'movie', title: 'Coastline', year: 2021, rating: null, path: 'D:\\Media\\Movies\\Coastline (2021).mp4' }
  ]
};

let profiles = [
  { id: 'p-main', name: 'Jordan', color: '#D4B07A', kind: 'adult', isMain: true, maxMovieRating: 'NC-17', maxTvRating: 'TV-MA', hasPin: false, blockedServices: [], allowLocalUnrated: true },
  { id: 'p-guest', name: 'Guest', color: '#9FB6C9', kind: 'adult', maxMovieRating: 'R', maxTvRating: 'TV-14', hasPin: true, blockedServices: [], allowLocalUnrated: true },
  { id: 'p-kids', name: 'Kids', color: '#F2B872', kind: 'kids', maxMovieRating: 'PG', maxTvRating: 'TV-Y7', hasPin: false, blockedServices: ['max'], allowLocalUnrated: false }
];
let active = null;
let progress = { l2: { position: 2400, duration: 6960, updatedAt: 1 } };
let mockAdCover = true;
let settings = { remote: { keymap: null, device: null }, display: { startFullscreen: true, reduceMotion: false }, updates: { channel: 'latest' } };
let setupDone = new URLSearchParams(location.search).has('setup') ? false : true;
let watchlist = [];
let parental = { hasAdminPin: true, unlocked: !/[?&]locked/.test(location.search), matureGate: true }; // ?locked starts with Settings locked
const wait = (v, ms = 120) => new Promise(r => setTimeout(() => r(structuredClone(v)), Math.max(ms, window.__slow || 0))); // __slow: a slower preview, to see loading screens
const fail = code => { const e = new Error(code); e.code = code; return Promise.reject(e); };

const fixStore = {};
export function createMock() {
  return {
    profiles: {
      list: () => wait(profiles), active: () => wait(active),
      select: (id, pin) => { const p = profiles.find(x => x.id === id); if (p.hasPin && pin !== '123456') return fail('BAD_PIN'); active = p; return wait(p); },
      save: p => { const i = profiles.findIndex(x => x.id === p.id); const next = { ...profiles[i], ...p, hasPin: p.pin ? true : p.pin === '' ? false : (profiles[i]?.hasPin || false) }; delete next.pin; if (i >= 0) profiles[i] = next; else profiles.push({ ...next, id: 'p-' + Date.now() }); return wait(profiles); },
      remove: id => { profiles = profiles.filter(p => p.id !== id); return wait(profiles); }
    },
    parental: {
      get: () => wait({ ...parental, ratings: { movie: ['G', 'PG', 'PG-13', 'R', 'NC-17'], tv: ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'] } }),
      unlock: pin => pin === '1234' ? (parental.unlocked = true, wait(true)) : fail('BAD_PIN'),
      verify: pin => pin === '1234' ? wait(true) : fail('BAD_PIN'),
      allowMature: pin => pin === '1234' ? wait(true) : fail('BAD_PIN'),
      lock: () => { parental.unlocked = !parental.hasAdminPin; return wait(true); },
      save: p => { const { adminPin, ...rest } = p; parental = { ...parental, ...rest }; if (adminPin) parental.hasAdminPin = true; if (adminPin === '') parental.hasAdminPin = false; return wait(true); }
    },
    services: {
      adCover: () => wait({ enabled: mockAdCover, notes: false }), setAdCover: on => { mockAdCover = on; return wait({ enabled: on }); }, openAdNotes: () => wait(false),
      setAdMusic: o => wait({ music: o.music ?? true, volume: o.volume ?? 1 }), openMusicFolder: () => wait(true), setAutoPlay: on => wait(on), setYtQuality: q => wait(q),
      list: () => wait(SERVICES), configure: (id, p) => { Object.assign(svc(id), p, 'signedInOverride' in p ? { signedIn: p.signedInOverride } : {}); return wait(SERVICES); },
      signIn: id => { Object.assign(svc(id), { enabled: true }, svc(id).detection === 'manual' ? {} : { signedIn: true }); return wait(SERVICES, 400); },
      signOut: id => { svc(id).signedIn = false; return wait(SERVICES); },
      markSignedIn: id => { Object.assign(svc(id), { enabled: true, signedIn: true }); return wait(SERVICES); },
      launch: (id, o = {}) => { console.info('[mock] launch', id); if (o.skipRegionCheck) return wait(true); return svc(id).region ? fail('REGION_MISMATCH:US') : id === 'netflix' ? fail('REGION_AWAY:IT') : wait(true); },
      setAdReduction: (id, on) => { svc(id).adReduction = on; return wait(SERVICES); }
    },
    tunnel: {
      status: () => wait({ ...tunnel }),
      import: name => { Object.assign(tunnel, { configured: true, name: name || 'Italy', endpoint: 'it-mil.prod.surfshark.com' }); return wait({ ...tunnel }, 300); },
      remove: () => { Object.assign(tunnel, { configured: false, endpoint: null, services: [] }); SERVICES.forEach(s => { s.routed = false; }); return wait({ ...tunnel }); },
      setName: n => { tunnel.name = n || 'VPN'; return wait({ ...tunnel }); },
      setServices: ids => { tunnel.services = ids; SERVICES.forEach(s => { s.region = ids.includes(s.id) ? tunnel.country : null; s.routed = tunnel.mode === 'wireguard' && tunnel.configured && ids.includes(s.id); }); return wait({ ...tunnel }); },
      test: () => wait({ country: 'IT', ip: '192.0.2.10' }, 600),
      setMode: m => { tunnel.mode = m; return wait({ ...tunnel }); },
      setCountry: c => { tunnel.country = c; return wait({ ...tunnel }); },
      where: () => wait({ country: 'US', ip: '192.0.2.20' }, 300)
    },
    // Quick buttons: the preview shows the black screen as a page overlay.
    quick: (() => {
      const st = { blackout: false, muted: false };
      const subs = new Set();
      const emit = () => { let el = document.getElementById('mock-blackout');
        if (st.blackout && !el) { el = document.createElement('div'); el.id = 'mock-blackout'; el.style.cssText = 'position:fixed;inset:0;background:#000;z-index:99999'; document.body.append(el); }
        if (!st.blackout && el) el.remove();
        for (const fn of subs) fn({ ...st }); };
      return {
        press: a => { if (a === 'blackout') st.blackout = !st.blackout; else if (a === 'mute') st.muted = !st.muted; else if (st.blackout) st.blackout = false; emit(); return wait({ ...st }, 0); },
        state: () => wait({ ...st }, 0), learning: () => wait(true, 0),
        onState: fn => { subs.add(fn); return () => subs.delete(fn); }
      };
    })(),
    physical: (() => {
      const meta = id => { const c = catalog.find(x => x.tmdbId === id); return { tmdbId: id, type: c.type, title: c.title, year: c.year, rating: c.rating, score: c.score, genreIds: c.genreIds, poster: null, backdrop: null, overview: c.overview, popularity: 10, match: 'auto' }; };
      let n = 0;
      const E = (label, formats, extra = {}) => ({ id: `d${++n}`, label, formats, addedAt: Date.now() - n * 1000, detail: null, note: null, typeHint: null, match: 'pending', ...extra });
      let items = [
        E('The Long Meridian', ['Blu-ray', 'DVD'], meta(1000)),
        E('Little Comet', ['4K UHD'], meta(1008)),
        E('Harbor Lights: Season 1', ['DVD'], { ...meta(1001), detail: 'Season 1', typeHint: 'tv' }),
        E('Harbor Lights: Season 2', ['DVD'], { ...meta(1001), detail: 'Season 2', typeHint: 'tv', note: 'Disc 2 scratched' }),
        E('Copper Sky', ['DVD'], meta(1011)),
        E('John Wayne 20 pack', ['DVD'], { match: 'none' }),
        E('Learning About Letters', ['DVD'], { match: 'none' }),
        E('Wildflower Road', ['Blu-ray'], { match: 'pending' })
      ];
      const subs = new Set();
      const changed = () => subs.forEach(fn => fn({}));
      const status = () => ({ waiting: items.filter(e => e.match === 'pending').length, running: false });
      // The pending one "matches" a moment later, as the real app does in the background.
      setTimeout(() => { items = items.map(e => e.match === 'pending' ? { ...e, ...meta(1013) } : e); changed(); }, 2500);
      return {
        list: () => wait({ items, ...status(), formats: ['4K UHD', 'Blu-ray', 'DVD'] }),
        add: e => { const x = E(e.label, e.formats, { typeHint: e.typeHint, detail: e.detail, note: e.note, match: e.tmdbId ? 'auto' : 'none', ...(e.tmdbId ? meta(e.tmdbId) : {}) }); items = [x, ...items]; return wait(x); },
        update: (id, e) => { items = items.map(x => x.id === id ? { ...x, ...e } : x); return wait(items.find(x => x.id === id)); },
        remove: id => { items = items.filter(x => x.id !== id); return wait(items); },
        setMatch: (id, m) => { items = items.map(x => x.id === id ? (m.tmdbId ? { ...x, ...meta(m.tmdbId), match: 'user' } : { ...x, tmdbId: null, match: 'none' }) : x); return wait(items.find(x => x.id === id)); },
        rematch: id => wait(items.find(x => x.id === id)),
        onChange: fn => { subs.add(fn); return () => subs.delete(fn); }
      };
    })(),
    feed: (() => {
      let hidden = [];
      return {
        hidden: () => wait(hidden), boot: () => wait(Number(sessionStorage.mockBoot || 0)),
        hide: item => { hidden = [{ ...item, hiddenAt: Date.now() }, ...hidden.filter(i => i.id !== item.id)]; return wait(hidden); },
        unhide: ids => { const d = new Set([].concat(ids)); hidden = hidden.filter(i => !d.has(i.id)); return wait(hidden); }
      };
    })(),
    history: (() => {
      const H = Date.now();
      let list = [
        { id: 'h1', at: H - 50 * 60e3, title: 'Arrival', type: 'movie', year: 2016, source: 'stream', service: 'netflix', profileId: 'p-main', profileName: 'Jordan' },
        { id: 'h2', at: H - 26 * 3600e3, title: 'Coastline', type: 'movie', year: 2019, source: 'local', service: null, profileId: 'p-guest', profileName: 'Guest' },
        { id: 'h3', at: H - 27 * 3600e3, title: 'Bluey', type: 'tv', year: 2018, source: 'stream', service: 'disney', profileId: 'p-kids', profileName: 'Kids' },
        { id: 'h4', at: H - 4 * 86400e3, title: 'Gremlins', type: 'movie', year: 1984, source: 'stream', service: 'max', profileId: 'p-main', profileName: 'Jordan' }
      ];
      return {
        add: () => wait(null), list: () => wait(list),
        mine: () => wait(list.filter(e => e.profileId === 'p-main').map((e, i) => ({ ...e, tmdbId: e.tmdbId || 1000 + i }))),
        remove: ids => { const d = new Set([].concat(ids)); list = list.filter(e => !d.has(e.id)); return wait(list); },
        clear: pid => { list = pid ? list.filter(e => e.profileId !== pid) : []; return wait(list); }
      };
    })(),
    reviews: {
      lookup: (source, item) => wait({ url: `https://example.org/${source}/${encodeURIComponent(item.title)}`, exact: source !== 'kidsinmind' }, 500),
      show: () => wait(true), bounds: () => wait(true), focus: () => wait(true), hide: () => wait(true), external: () => wait(true),
      onEvent: () => () => {}
    },
    catalog: {
      config: () => wait({ hasKey: false, tmdbApiKey: '', region: 'US', language: 'en-US' }), setConfig: () => wait(true),
      ratings: items => wait(items.map(i => ({ ...i, rating: catalog.find(c => c.tmdbId === i.tmdbId)?.rating || null }))), test: () => fail('NETWORK'),
      trending: () => wait(catalog.slice(0, 10)),
      providers: items => wait(Object.fromEntries(items.map(i => [`${i.type}-${i.tmdbId}`, [catalog.find(c => c.tmdbId === i.tmdbId)?.service].filter(Boolean)])), 300),
      discover: f => {
        let r = catalog.filter(c => (f.type || 'movie') === c.type);
        if (f.services?.length) r = r.filter(c => f.services.includes(c.service));
        if (f.minScore) r = r.filter(c => c.score >= f.minScore);
        if (f.certificationLte) { const scale = f.type === 'tv' ? ['TV-Y', 'TV-Y7', 'TV-G', 'TV-PG', 'TV-14', 'TV-MA'] : ['G', 'PG', 'PG-13', 'R', 'NC-17']; r = r.filter(c => scale.indexOf(c.rating) <= scale.indexOf(f.certificationLte)); }
        if (f.yearFrom) r = r.filter(c => c.year >= f.yearFrom);
        if (f.yearTo) r = r.filter(c => c.year <= f.yearTo);
        // Sorted and paged (3 a page) like the real catalog, so mixing discs in can be seen.
        const key = /vote_average/.test(f.sort || '') ? c => c.score : /release_date/.test(f.sort || '') ? c => c.year : null;
        if (key) r = [...r].sort((a, b) => /\.asc$/.test(f.sort) ? key(a) - key(b) : key(b) - key(a));
        if (f.sort === 'random') r = [...r].sort((a, b) => ((a.tmdbId * (f.seed % 97 + 3)) % 17) - ((b.tmdbId * (f.seed % 97 + 3)) % 17));
        const per = 3, pages = Math.max(1, Math.ceil(r.length / per)), page = f.page || 1;
        return wait({ page, totalPages: pages, results: r.slice((page - 1) * per, page * per) });
      },
      search: q => wait(catalog.filter(c => c.title.toLowerCase().includes(q.toLowerCase()))),
      details: (type, id) => { const c = catalog.find(x => x.tmdbId === Number(id)) || catalog[0]; const s = svc(c.service);
        return wait({ ...c, runtime: c.type === 'movie' ? 118 : 52, genres: ['Drama', 'Mystery'], tagline: 'Every road leads somewhere.', seasons: c.type === 'tv' ? 2 : null, justWatchLink: 'https://www.themoviedb.org/' + c.type + '/' + c.tmdbId + '/watch',
          offers: [{ kind: 'flatrate', label: 'Subscription', providerName: s.name, serviceId: s.id, logo: null }, { kind: 'rent', label: 'Rent', providerName: 'Amazon Video', serviceId: 'prime', logo: null }, { kind: 'rent', label: 'Rent', providerName: 'Apple TV Store', serviceId: null, logo: null }, { kind: 'rent', label: 'Rent', providerName: 'Fandango At Home', serviceId: null, logo: null }, { kind: 'rent', label: 'Rent', providerName: 'FlixFling', serviceId: null, logo: null }, { kind: 'rent', label: 'Rent', providerName: 'Plex', serviceId: null, logo: null }, { kind: 'buy', label: 'Buy', providerName: 'Amazon Video', serviceId: null, logo: null }, { kind: 'buy', label: 'Buy', providerName: 'Apple TV Store', serviceId: null, logo: null }, { kind: 'buy', label: 'Buy', providerName: 'Google Play Movies', serviceId: null, logo: null }, { kind: 'buy', label: 'Buy', providerName: 'YouTube', serviceId: null, logo: null }, { kind: 'buy', label: 'Buy', providerName: 'Fandango At Home', serviceId: null, logo: null }] }); },
      genres: () => wait([{ id: 28, name: 'Action' }, { id: 12, name: 'Adventure' }, { id: 16, name: 'Animation' }, { id: 35, name: 'Comedy' }, { id: 80, name: 'Crime' }, { id: 99, name: 'Documentary' }, { id: 18, name: 'Drama' }, { id: 10751, name: 'Family' }, { id: 14, name: 'Fantasy' }, { id: 27, name: 'Horror' }, { id: 9648, name: 'Mystery' }, { id: 10749, name: 'Romance' }, { id: 878, name: 'Science Fiction' }, { id: 53, name: 'Thriller' }])
    },
    library: {
      get: () => wait(library), scan: () => wait(library, 600), addFolder: () => wait(library), removeFolder: f => { library.folders = library.folders.filter(x => x !== f); return wait(library); },
      setMeta: (id, p) => { Object.assign(library.items.find(i => i.id === id), p); return wait(library); },
      setMatching: on => { library.matchMetadata = on; return wait(true); }, rematch: () => wait(library), onProgress: () => () => {}
    },
    progress: { get: () => wait(progress), set: (k, v) => { progress[k] = { ...v, updatedAt: Date.now() }; return wait(true); } },
    display: (() => { let pick = '2'; const list = () => [{ id: '1', number: 1, width: 1920, height: 1080, primary: true }, { id: '2', number: 2, width: 3840, height: 2160, primary: false }].map(d => ({ ...d, chosen: d.id === pick, current: d.id === pick })); let size = 'auto'; return { list: () => wait(list()), choose: id => { pick = id; return wait(list()); }, size: () => wait({ value: size, sizes: [1, 1.25, 1.5, 1.75, 2], auto: 1.5 }), setSize: v => { size = v; return wait({ value: v, sizes: [1, 1.25, 1.5, 1.75, 2], auto: 1.5 }); } }; })(),
    titles: {
      fix: (target, pick) => {
        if (target.source !== 'catalog') return wait({ source: target.source, ...pick });
        const own = `${target.type}:${target.tmdbId}`, key = `${target.service ? `${target.service}|` : ''}${own}`;
        const undo = pick.type === target.type && pick.tmdbId === target.tmdbId;
        if (undo) { delete fixStore[key]; delete fixStore[own]; } else fixStore[key] = { type: pick.type, tmdbId: pick.tmdbId };
        return wait({ source: 'catalog', ...pick, undone: undo });
      },
      fixes: () => wait({ ...fixStore })
    },
    games: (() => {
      const mk = (system, titles) => titles.map((t, i) => ({ id: `${system}-${i}`, system, title: t, file: t + '.rom', cover: null }));
      const systems = [
        { id: 'nes', name: 'NES', full: 'Nintendo Entertainment System', color: '#C8102E', emulator: 'FCEUX', folder: 'C:\\emulation\\system_nes', found: true, exe: 'C:\\emulation\\system_nes\\fceux64.exe', ready: true, canOpenAlone: true, icon: null, mode: 'borderless', modes: ['borderless', 'native'], games: mk('nes', ['Castlevania', 'Duck Tales', 'Mega Man 2', 'Metroid', 'Punch-Out!!', 'Super Mario Bros. 3', 'The Legend of Zelda']) },
        { id: 'snes', name: 'Super Nintendo', full: 'Super Nintendo Entertainment System', color: '#5B4FA8', emulator: 'Snes9x', folder: 'C:\\emulation\\system_snes', found: true, exe: 'C:\\emulation\\system_snes\\snes9x-x64.exe', ready: true, canOpenAlone: true, icon: null, mode: 'borderless', modes: ['borderless', 'native', 'flag'], games: mk('snes', ['Chrono Trigger', 'Donkey Kong Country', 'Super Metroid']) },
        { id: 'n64', name: 'Nintendo 64', full: 'Nintendo 64', color: '#1F7A3E', emulator: 'Project64', folder: 'C:\\emulation\\system_n64', found: true, exe: 'C:\\emulation\\system_n64\\Project64 3.0\\Project64.exe', ready: true, canOpenAlone: true, icon: null, mode: 'borderless', modes: ['borderless', 'native'], games: mk('n64', ['Banjo-Kazooie', 'GoldenEye 007', 'Mario Kart 64', 'Super Mario 64', 'The Legend of Zelda - Ocarina of Time']) },
        { id: 'gba', name: 'Game Boy Advance', full: 'Game Boy Advance', color: '#5A3E9B', emulator: 'VisualBoyAdvance-M', folder: 'C:\\emulation\\system_gba', found: true, exe: 'C:\\emulation\\system_gba\\visualboyadvance-m.exe', ready: true, canOpenAlone: true, icon: null, mode: 'borderless', modes: ['borderless', 'flag'], games: mk('gba', ['Advance Wars', 'Golden Sun', 'Metroid Fusion']) },
        { id: 'xbox', name: 'Xbox', full: 'Xbox', color: '#107C10', emulator: 'xemu', folder: 'C:\\emulation\\system_xbox', found: true, exe: null, ready: false, canOpenAlone: true, icon: null, mode: 'native', modes: ['native', 'borderless'], games: mk('xbox', ['Halo - Combat Evolved']) },
        { id: 'gc', name: 'GameCube', full: 'Nintendo GameCube', color: '#4B3F9E', emulator: 'Dolphin', folder: 'C:\\emulation\\system_gc', found: true, exe: 'C:\\emulation\\system_gc\\Dolphin-x64\\Dolphin.exe', ready: true, canOpenAlone: true, icon: null, mode: 'borderless', modes: ['borderless', 'native', 'flag'], games: mk('gc', ['Metroid Prime', 'Super Mario Sunshine', 'The Legend of Zelda - The Wind Waker']) }
      ];
      return { list: () => wait(systems), status: () => wait({ root: 'C:\\emulation', running: null }), launch: () => wait({ running: true }), quit: () => wait(true),
        setMode: (id, m) => { systems.find(s => s.id === id).mode = m; return wait(systems); }, chooseRoot: () => wait(systems), openFolder: () => wait(true), onState: fn => { (window.__gameState = window.__gameState || []).push(fn); return () => {}; }, pads: () => wait({ slots: [true, true, false, false], battery: ['full', 'low', null, null], source: 'xinput' }), onPads: fn => { (window.__pads = window.__pads || []).push(fn); return () => {}; }, onChanged: () => () => {},
        stopAll: () => wait({ stopping: 6, wasRunning: false }), launchSteam: () => wait(true), setLock: (id, on, pin) => { if (pin !== '1234') return fail('BAD_PIN'); const g = systems.flatMap(x => x.games).find(x => x.id === id); g.locked = Boolean(on); if (on) (window.__gameOpen ||= new Set()).add(id); return wait(g.locked); },
        unlockPlay: (id, pin) => { if (pin !== '1234') return fail('BAD_PIN'); (window.__gameOpen ||= new Set()).add(id); return wait(true); },
        details: id => { const lg = systems.flatMap(x => x.games).find(x => x.id === id); if (lg && lg.locked && !(window.__gameOpen && window.__gameOpen.has(id))) return fail('GAME_LOCKED'); const s = systems.find(x => x.games.some(g => g.id === id)); const g = s.games.find(x => x.id === id); return wait({ ...g, fileTitle: g.title, matched: true, year: 1990, systemName: s.name, systemColor: s.color, emulator: s.emulator, summary: 'A mock description of ' + g.title + '.', genres: ['Platform', 'Adventure'], rating: 8.7, developer: 'Mock Studio', backdrop: null, hasKeys: true, igdbId: 1 }); },
        search: (id, text) => wait([1, 2, 3].map(n => ({ igdbId: n, name: `${text} ${n}`, year: 1990 + n, cover: null, onSystem: n < 3 }))),
        setMatch: (id, igdbId) => { for (const s of systems) for (const g of s.games) if (g.id === id) g.title = igdbId ? `Matched game ${igdbId}` : g.title; return wait(true); },
        media: () => { const px = c => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='16' height='9'><rect width='16' height='9' fill='${c}'/></svg>`)}`; const pic = c => ({ thumb: px(c), full: px(c) });
          return wait({ screenshots: ['#345', '#534', '#453', '#355'].map(pic), artworks: ['#643'].map(pic), videos: [{ id: 'abc', name: 'Launch trailer', thumb: px('#222'), url: 'https://www.youtube.com/watch?v=abc' }] }); },
        igdb: () => wait({ clientId: '', hasSecret: false }), setIgdb: () => wait(true) };
    })(),
    youtube: (() => {
      const D = 864e5, now = Date.now();
      let channels = [
        { id: 'UCaaaaaaaaaaaaaaaaaaaaaa', name: 'Crash Course', handle: '@crashcourse', avatar: null, kids: false },
        { id: 'UCbbbbbbbbbbbbbbbbbbbbbb', name: 'Smarter Every Day', handle: '@smartereveryday', avatar: null, kids: true, tags: ['Science'] },
        { id: 'UCdddddddddddddddddddddd', name: 'Woodworking Weekly', handle: '@woodworking', avatar: null, kids: false, tags: ['Hobbies'] }
      ];
      let later = [], watch = {};
      const lag = c => ({ a: 5, b: 0, d: 2 })[c.id[2]] || 0;
      const vids = c => Array.from({ length: 9 }, (_, i) => ({ id: `yt-${c.id.slice(2, 8)}${String(i).padStart(5, '0')}`, source: 'youtube', videoId: `${c.id.slice(2, 8)}${String(i).padStart(5, '0')}`,
        title: `${c.name}: episode ${20 - i} — a longer video title to see how two lines wrap`, channelId: c.id, channelName: c.name,
        published: now - (i * 9 + 1 + lag(c)) * D, duration: 300 + i * 437, thumb: '', url: 'https://www.youtube.com/watch?v=x', isNew: i * 9 + 1 <= 30 }));
      return {
        channels: () => wait(channels), add: link => /youtube\.com|^@/.test(link) ? wait(channels = [...channels, { id: 'UCcccccccccccccccccccccc', name: 'New Channel', handle: link, avatar: null, kids: false }]) : Promise.reject(Object.assign(new Error('YT_LINK_BAD'), { code: 'YT_LINK_BAD' })),
        remove: id => wait(channels = channels.filter(c => c.id !== id)), setKids: (id, on) => wait(channels = channels.map(c => c.id === id ? { ...c, kids: on } : c)),
        move: (id, by) => { const i = channels.findIndex(c => c.id === id); const a = [...channels]; [a[i], a[i + by]] = [a[i + by], a[i]]; return wait(channels = a); },
        feeds: () => wait(channels.map(c => ({ channel: c, videos: vids(c), error: null })), 400),
        setTags: (id, tags) => wait(channels = channels.map(c => c.id === id ? { ...c, tags } : c)),
        watched: id => { watch[id] = { n: ((watch[id] || {}).n || 0) + 1, last: Date.now() }; return wait(true); }, watchCounts: () => wait({ ...watch }),
        later: () => wait(later), toggleLater: item => wait(later = later.some(i => i.id === item.id) ? later.filter(i => i.id !== item.id) : [item, ...later])
      };
    })(),
    watchlist: { get: () => wait(watchlist), toggle: item => { watchlist = watchlist.some(i => i.id === item.id) ? watchlist.filter(i => i.id !== item.id) : [item, ...watchlist]; return wait(watchlist); } },
    setup: { status: () => wait({ complete: setupDone }), complete: () => { setupDone = true; return wait(true); } },
    power: { keepAwake: () => wait(true) },
    backup: { export: () => wait('belvedere-backup.json'), import: () => wait(true) },
    settings: { get: () => wait(settings), set: (k, v) => { settings[k] = v; return wait(v); }, setDevice: d => { settings.remote = { ...settings.remote, device: d }; return wait(d); } },
    updates: {
      status: () => wait({ state: 'idle', version: '0.1.0', lastChecked: null }),
      check: () => wait({ state: 'available', version: '0.1.0', available: { version: '0.2.0', notes: 'Faster library scans.\nNew filter for audio language.\nFixes for remote repeat rate.' } }, 700),
      download: () => wait({ state: 'ready', progress: 100 }, 900), install: () => wait(true), installFromFile: () => wait(false),
      updateNow: () => wait({ state: 'ready', version: '0.1.0', progress: 100 }, 900),
      // The background check finds an update a moment after start.
      onStatus: fn => { const t = setTimeout(() => fn({ state: 'available', version: '0.1.0', available: { version: '0.2.0' } }), 1500); return () => clearTimeout(t); }
    },
    app: {
      report: (kind, text) => { (window.__reports ||= []).unshift({ at: new Date().toISOString(), kind: { bug: 'Bug', feature: 'Feature', polish: 'Polish' }[kind], where: '', text }); return wait(true); },
      reports: () => wait((window.__reports || []).slice(0, 10)), perf: () => {},
      toggleFullscreen: () => wait(true), quit: () => wait(true), minimize: () => wait(true), sleepPc: () => wait(true), openLogs: () => wait(true),
      openExternal: url => { window.open(url, '_blank'); return wait(true); }, getStartup: () => wait(false), setStartup: on => wait(on),
      info: () => wait({ version: '0.2.0', platform: 'win32', electron: '45.5.0', widevine: 'ready', packaged: true, dataDir: 'C:\\Users\\you\\AppData\\Roaming\\Belvedere' })
    }
  };
}

'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (ch, ...args) => ipcRenderer.invoke(ch, ...args).then(r => {
  if (!r.ok) { const e = new Error(r.error); e.code = r.error; throw e; }
  return r.data;
});
const on = ch => cb => { const fn = (_e, v) => cb(v); ipcRenderer.on(ch, fn); return () => ipcRenderer.removeListener(ch, fn); };

contextBridge.exposeInMainWorld('belvedere', {
  profiles: {
    list: () => call('profiles:list'), active: () => call('profiles:active'),
    select: (id, pin) => call('profiles:select', id, pin), save: p => call('profiles:save', p), remove: id => call('profiles:remove', id)
  },
  parental: {
    get: () => call('parental:get'), unlock: pin => call('parental:unlock', pin), verify: pin => call('parental:verify', pin), allowMature: (pin, keys) => call('parental:allowMature', pin, keys), lock: () => call('parental:lock'), save: p => call('parental:save', p)
  },
  services: {
    list: () => call('services:list'), configure: (id, p) => call('services:configure', id, p),
    signIn: (id, o) => call('services:signIn', id, o), signOut: id => call('services:signOut', id), markSignedIn: id => call('services:markSignedIn', id), launch: (id, o) => call('services:launch', id, o),
    setAdReduction: (id, on) => call('services:setAdReduction', id, on),
    adCover: () => call('ads:get'), setAdCover: on => call('ads:set', on), openAdNotes: () => call('ads:openNotes'),
    setAdMusic: opts => call('ads:setMusic', opts), openMusicFolder: () => call('music:openFolder'),
    setAutoPlay: on => call('streaming:setAutoPlay', on), setYtQuality: q => call('streaming:setYtQuality', q)
  },
  tunnel: {
    status: () => call('tunnel:status'), import: name => call('tunnel:import', name), remove: () => call('tunnel:remove'),
    setName: n => call('tunnel:setName', n), setServices: ids => call('tunnel:setServices', ids), test: () => call('tunnel:test'),
    setMode: m => call('tunnel:setMode', m), setCountry: c => call('tunnel:setCountry', c), where: () => call('tunnel:where')
  },
  quick: { press: action => call('quick:press', action), state: () => call('quick:state'), learning: on => call('quick:learning', on), onState: on('quick:state') },
  physical: {
    list: () => call('physical:list'), add: e => call('physical:add', e), update: (id, e) => call('physical:update', id, e),
    remove: id => call('physical:remove', id), setMatch: (id, m) => call('physical:setMatch', id, m), rematch: id => call('physical:rematch', id),
    onChange: on('physical:changed')
  },
  feed: { hidden: () => call('feed:hidden'), hide: item => call('feed:hide', item), unhide: ids => call('feed:unhide', ids), boot: () => call('home:boot') },
  history: { add: e => call('history:add', e), list: () => call('history:list'), mine: () => call('history:mine'), remove: ids => call('history:remove', ids), clear: profileId => call('history:clear', profileId) },
  reviews: {
    lookup: (source, item) => call('reviews:lookup', source, item), show: (url, b) => call('reviews:show', url, b), bounds: b => call('reviews:bounds', b),
    focus: () => call('reviews:focus'), hide: () => call('reviews:hide'), external: () => call('reviews:external'), onEvent: on('reviews:event')
  },
  catalog: {
    discover: f => call('catalog:discover', f), trending: t => call('catalog:trending', t), search: q => call('catalog:search', q),
    details: (t, id) => call('catalog:details', t, id), genres: t => call('catalog:genres', t),
    config: () => call('catalog:config'), setConfig: p => call('catalog:setConfig', p),
    ratings: items => call('catalog:ratings', items), providers: items => call('catalog:providers', items), test: () => call('catalog:test')
  },
  library: {
    get: () => call('library:get'), scan: () => call('library:scan'), addFolder: () => call('library:addFolder'),
    removeFolder: f => call('library:removeFolder', f), setMeta: (id, p) => call('library:setMeta', id, p),
    setMatching: on => call('library:setMatching', on), rematch: () => call('library:rematch'), onProgress: on('library:progress')
  },
  progress: { get: () => call('progress:get'), set: (k, v) => call('progress:set', k, v) },
  watchlist: { get: () => call('watchlist:get'), toggle: item => call('watchlist:toggle', item) },
  youtube: {
    channels: () => call('yt:channels'), add: link => call('yt:add', link), remove: id => call('yt:remove', id),
    setKids: (id, on) => call('yt:setKids', id, on), move: (id, by) => call('yt:move', id, by),
    feeds: opts => call('yt:feeds', opts), later: () => call('yt:later'), toggleLater: item => call('yt:toggleLater', item),
    setTags: (id, tags) => call('yt:setTags', id, tags), watched: channelId => call('yt:watched', channelId), watchCounts: () => call('yt:watchCounts')
  },
  titles: { fix: (target, pick) => call('titles:fix', target, pick), fixes: () => call('titles:fixes') },
  games: {
    list: opts => call('games:list', opts), status: () => call('games:status'), launch: (system, game) => call('games:launch', system, game),
    quit: () => call('games:quit'), stopAll: () => call('games:stopAll'), launchSteam: () => call('games:launchSteam'), setMode: (system, mode) => call('games:setMode', system, mode), chooseRoot: () => call('games:chooseRoot'),
    openFolder: () => call('games:openFolder'), onState: on('games:state'), onChanged: on('games:changed'),
    pads: watching => call('games:pads', watching), onPads: on('games:pads'),
    details: id => call('games:details', id), media: id => call('games:media', id), search: (id, text) => call('games:search', id, text), setMatch: (id, igdbId) => call('games:setMatch', id, igdbId),
    setLock: (id, on, pin) => call('games:setLock', id, on, pin), unlockPlay: (id, pin) => call('games:unlockPlay', id, pin),
    igdb: () => call('games:igdb'), setIgdb: (id, secret) => call('games:setIgdb', id, secret)
  },
  setup: { status: () => call('setup:status'), complete: () => call('setup:complete') },
  power: { keepAwake: on => call('power:keepAwake', on) },
  backup: { export: () => call('backup:export'), import: () => call('backup:import') },
  display: { list: () => call('display:list'), choose: id => call('display:choose', id), size: () => call('display:size'), setSize: v => call('display:setSize', v) },
  settings: { get: () => call('settings:get'), set: (k, v) => call('settings:set', k, v), setDevice: d => call('settings:setDevice', d) },
  updates: {
    status: () => call('updates:status'), check: () => call('updates:check'), download: () => call('updates:download'),
    install: () => call('updates:install'), updateNow: () => call('updates:updateNow'), installFromFile: () => call('updates:installFromFile'), onStatus: on('updates:status')
  },
  app: {
    toggleFullscreen: () => call('app:toggleFullscreen'), quit: () => call('app:quit'), info: () => call('app:info'),
    minimize: () => call('app:minimize'), openExternal: url => call('app:openExternal', url), sleepPc: () => call('app:sleepPc'),
    getStartup: () => call('app:getStartup'), setStartup: on => call('app:setStartup', on), openLogs: () => call('app:openLogs'),
    report: (kind, text, where) => call('app:report', kind, text, where), reports: () => call('app:reports'),
    perf: report => ipcRenderer.send('perf:screen', report)
  }
});

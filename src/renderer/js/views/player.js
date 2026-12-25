// Built-in player for local files. Remote: Select = play/pause, Left/Right = seek
// (when the scrubber or nothing is focused), Up/Down = show controls, Back = exit.
import { helpButton } from '../components/help.js';
import { h, btn, fmtTime } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, refreshProgress, isAllowed } from '../core/state.js';
import * as input from '../core/input.js';
import * as focus from '../core/focus.js';
import * as router from '../core/router.js';
import { matureGate } from '../core/gate.js';

export const chrome = false;

// The episode after this one in the library (same show, next season/episode), if allowed.
function nextEpisode(item) {
  if (item.type !== 'tv' || !item.season) return null;
  const eps = state.library.items
    .filter(i => i.type === 'tv' && i.title.toLowerCase() === item.title.toLowerCase() && !i.offline)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
  const next = eps[eps.findIndex(i => i.id === item.id) + 1];
  return next && isAllowed(next) ? next : null;
}

export async function render(el, { item, fromStart }) {
  el.className = 'view flush';
  // R, NC-17, TV-MA and unrated files ask for the settings PIN first (on every profile).
  if (!(await matureGate({ ...item, source: 'local' }))) { router.back(); return; }
  api.history.add({ title: item.showTitle || item.title, type: item.type, year: item.year || item.meta?.year, itemId: item.id,
    episode: item.type === 'tv' && item.season ? `S${item.season} E${item.episode}` : null, poster: item.meta?.poster }).catch(() => {});
  const video = h('video', { src: `media://item/${item.id}`, autoplay: true, preload: 'auto', crossorigin: 'anonymous' });
  if (item.subtitles) video.append(h('track', { kind: 'subtitles', src: `media://subs/${item.id}`, srclang: 'en', label: 'Subtitles', default: true }));

  const fill = h('span.fill'), knob = h('span.knob');
  const scrubber = h('div.scrubber', { 'data-nav': '', tabindex: '0', role: 'slider', 'aria-label': 'Seek' }, fill, knob);
  const time = h('span.time', '0:00 / 0:00');
  const playBtn = btn('', { cls: 'icon play', icon: icon('pause'), onClick: () => toggle(), attrs: { 'aria-label': 'Play or pause' } });
  const subsBtn = item.subtitles ? btn('', { cls: 'icon', icon: icon('captions'), onClick: () => { const t = video.textTracks[0]; if (t) t.mode = t.mode === 'showing' ? 'hidden' : 'showing'; }, attrs: { 'aria-label': 'Subtitles' } }) : null;
  const errorBox = h('div.player-error');
  const title = item.type === 'tv' && item.season ? `${item.title} · S${item.season} E${item.episode}` : item.title;

  const root = h('div.player', { 'data-nav-scope': '' },
    video, errorBox,
    h('div.player-chrome',
      h('div.player-top', btn('', { cls: 'icon', icon: icon('back'), onClick: () => exit(), attrs: { 'aria-label': 'Back' } }), h('h3', title), h('span', { style: { flex: 1 } }), helpButton()),
      h('div.player-bottom',
        scrubber,
        h('div.player-controls', { 'data-nav-group': '' },
          btn('', { cls: 'icon', icon: icon('rewind'), onClick: () => seek(-10), attrs: { 'aria-label': 'Back 10 seconds' } }),
          playBtn,
          btn('', { cls: 'icon', icon: icon('forward'), onClick: () => seek(30), attrs: { 'aria-label': 'Forward 30 seconds' } }),
          time, h('span.spacer'), subsBtn,
          btn('', { cls: 'icon', icon: icon('maximize'), onClick: () => api.app.toggleFullscreen(), attrs: { 'aria-label': 'Toggle full screen' } })))));
  el.append(root);

  let idleTimer = null;
  const wake = () => { root.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!video.paused) root.classList.add('idle'); }, 3500); };
  const toggle = () => { video.paused ? video.play() : video.pause(); wake(); };
  const seek = d => { if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration - 1, video.currentTime + d)); wake(); };
  // Past 95% counts as watched, so it leaves Continue watching.
  const save = () => {
    if (!video.duration) return;
    const watched = video.ended || video.currentTime / video.duration > 0.95;
    api.progress.set(item.id, { position: watched ? 0 : video.currentTime, duration: video.duration, watched: watched || Boolean(state.progress[item.id]?.watched) });
  };
  const next = nextEpisode(item);
  let upNext = null, countdown = null;
  const cancelUpNext = () => { clearInterval(countdown); countdown = null; if (upNext) { upNext.remove(); upNext = null; } };
  const playNext = async () => { cancelUpNext(); save(); await refreshProgress(); router.go('player', { item: next, fromStart: true }, { replace: true }); };
  const showUpNext = () => {
    if (!next || upNext) return;
    let left = 10;
    const label = h('span', `Starts in ${left}s`);
    upNext = h('div.up-next', { 'data-nav-group': '' },
      h('div', h('span.up-next-kicker', 'Up next'), h('strong', `S${next.season} · E${next.episode}  ${next.title}`), label),
      btn('Play now', { cls: 'primary', icon: icon('play'), onClick: playNext, attrs: { 'data-nav-autofocus': '' } }),
      btn('Cancel', { cls: 'ghost', onClick: cancelUpNext }));
    root.append(upNext);
    focus.focus(upNext.querySelector('[data-nav-autofocus]'), { scroll: false });
    countdown = setInterval(() => { left -= 1; label.textContent = `Starts in ${left}s`; if (left <= 0) playNext(); }, 1000);
  };
  const exit = async () => { save(); await refreshProgress(); router.back(); };

  video.addEventListener('loadedmetadata', () => {
    const p = state.progress[item.id];
    if (!fromStart && p && p.position > 30 && p.position < video.duration - 60) video.currentTime = p.position;
  });
  video.addEventListener('timeupdate', () => {
    const pct = video.duration ? (video.currentTime / video.duration) * 100 : 0;
    fill.style.width = pct + '%'; knob.style.left = pct + '%';
    time.textContent = `${fmtTime(video.currentTime)} / ${fmtTime(video.duration)}`;
  });
  video.addEventListener('play', () => { playBtn.replaceChildren(icon('pause')); wake(); api.power.keepAwake(true); });
  video.addEventListener('pause', () => { playBtn.replaceChildren(icon('play')); root.classList.remove('idle'); save(); api.power.keepAwake(false); });
  video.addEventListener('ended', () => { save(); root.classList.remove('idle'); api.power.keepAwake(false); showUpNext(); });
  // Credits: offer the next episode in the last 30 seconds.
  video.addEventListener('timeupdate', () => { if (next && video.duration > 120 && video.duration - video.currentTime < 30) showUpNext(); });
  video.addEventListener('error', () => {
    root.classList.add('has-error');
    errorBox.replaceChildren(h('div.empty', icon('info'), h('h3', 'This file can’t be played'),
      h('p', 'The video codec may not be supported. MP4 (H.264/AAC) and WebM play everywhere; some MKV files need re-muxing to MP4.'),
      h('div.btn-row', btn('Go back', { cls: 'accent', onClick: () => router.back() }))));
    focus.focusFirst(errorBox);
  });
  scrubber.addEventListener('click', e => { const r = scrubber.getBoundingClientRect(); if (video.duration) video.currentTime = ((e.clientX - r.left) / r.width) * video.duration; });
  root.addEventListener('mousemove', wake);
  const saveTimer = setInterval(save, 5000);

  const release = input.pushHandler(action => {
    const hidden = root.classList.contains('idle');
    wake();
    if (upNext && action === 'back') { cancelUpNext(); return true; }
    if (upNext) return false; // arrows and select move within the Up next card
    if (action === 'back') { exit(); return true; }
    if (action === 'playPause') { toggle(); return true; }
    if (hidden && action === 'select') { toggle(); return true; }
    if (hidden) {
      if (action === 'left') { seek(-10); return true; }
      if (action === 'right') { seek(30); return true; }
      if (action === 'up' || action === 'down') { focus.focus(playBtn, { scroll: false }); return true; }
    }
    if (focus.current() === scrubber && (action === 'left' || action === 'right')) { seek(action === 'left' ? -10 : 30); return true; }
    return false;
  });

  requestAnimationFrame(() => focus.focus(playBtn, { scroll: false }));
  wake();
  return () => { save(); release(); cancelUpNext(); clearInterval(saveTimer); clearTimeout(idleTimer); api.power.keepAwake(false); video.pause(); video.removeAttribute('src'); video.load(); };
}

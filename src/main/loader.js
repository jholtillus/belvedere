'use strict';
// Loading screen for opening a title on a streaming service. It covers the
// service window while Belvedere works through the service's pages (search,
// results), and fades away once the title's page is open or its video plays.
//  - A "Who's watching?" or sign-in page shows through, so it can be answered;
//    the loading screen comes back once it is.
//  - It gives up after 20 seconds (counted again after a profile is chosen),
//    in case the page is never found.
//  - It takes no input: the remote, controller and mouse reach the service
//    underneath, so Back still works while it shows.
const { BrowserWindow } = require('electron');

const LIMIT_MS = 20000;
const SETTLE_MS = 900; // after the title's page loads, before fading (lets it draw)

const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function page({ title, service, color, backdrop }) {
  const frame = /^https:\/\/image\.tmdb\.org\//.test(backdrop || '') ? backdrop : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; overflow: hidden; cursor: none; }
  /* The service's own colour as the backdrop, deepening to black at the edges. */
  body { background:
      radial-gradient(ellipse 70% 60% at 50% 42%, color-mix(in srgb, ${color} 42%, #0b0f15) 0%, color-mix(in srgb, ${color} 20%, #07090d) 48%, #040507 100%);
    color: #f2eadb; font-family: "Segoe UI", system-ui, sans-serif;
    display: grid; place-items: center; opacity: 0; transition: opacity .35s ease; }
  /* A still from the film, faint and without its own colours, blended into the
     service's colour beneath (overlay), with the edges kept dark for the text. */
  .frame { position: fixed; inset: 0; background: center / cover no-repeat; filter: grayscale(1) contrast(1.15); mix-blend-mode: overlay; opacity: 0; transition: opacity 1.2s ease; }
  .frame.on { opacity: .55; }
  .shade { position: fixed; inset: 0; background: radial-gradient(ellipse 60% 50% at 50% 45%, rgba(4,5,7,.35) 0%, rgba(4,5,7,.15) 45%, rgba(4,5,7,.75) 100%); }
  .box { position: relative; }
  body.in { opacity: 1; }
  body.out { opacity: 0; transition: opacity .5s ease; }
  .box { display: grid; justify-items: center; gap: 3.2vh; }
  /* Belvedere's Art Deco canopy, in gold: its rays light in turn like marquee bulbs. */
  .emblem { width: 22vh; height: auto; filter: drop-shadow(0 0 1.4vh rgba(212,176,122,.35)); }
  .label { font-size: 1.3vw; letter-spacing: .42em; text-transform: uppercase; color: #d4b07a; padding-left: .42em; }
  .title { font-family: Georgia, "Times New Roman", serif; font-size: 3.4vw; font-weight: 400; max-width: 70vw; text-align: center; line-height: 1.15; }
  .service { font-size: 1.4vw; letter-spacing: .12em; color: rgba(242,234,219,.78); }
  .dots span { display: inline-block; animation: blink 1.4s infinite both; }
  .dots span:nth-child(2) { animation-delay: .2s; } .dots span:nth-child(3) { animation-delay: .4s; }
  @keyframes blink { 0%, 80%, 100% { opacity: .15; } 40% { opacity: 1; } }
</style></head><body>${frame ? `<div class="frame" data-src="${esc(frame)}"></div><div class="shade"></div>` : ''}<div class="box">
  <svg class="emblem" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 52"><style>.s{fill:none;stroke:#d4b07a;stroke-width:1.4;stroke-linecap:round}.r{stroke:#d4b07a;stroke-width:2;stroke-linecap:round;opacity:.18;animation:chase 1.08s ease-in-out infinite}.arc{fill:none;stroke:#d4b07a;stroke-width:1.2;stroke-dasharray:110;stroke-dashoffset:110;animation:draw 2.16s ease-in-out infinite}@keyframes chase{0%,100%{opacity:.18}30%{opacity:1}60%{opacity:.18}}@keyframes draw{0%{stroke-dashoffset:110}45%,60%{stroke-dashoffset:0}100%{stroke-dashoffset:-110}}</style><path class="s" d="M30 44a10 10 0 0 1 20 0"/><line class="r" style="animation-delay:0.00s" x1="28.18" y1="41.92" x2="9.47" y2="38.62"/><line class="r" style="animation-delay:0.12s" x1="29.61" y1="38.00" x2="13.15" y2="28.50"/><line class="r" style="animation-delay:0.24s" x1="32.29" y1="34.81" x2="20.07" y2="20.25"/><line class="r" style="animation-delay:0.36s" x1="35.90" y1="32.72" x2="29.40" y2="14.87"/><line class="r" style="animation-delay:0.48s" x1="40.00" y1="32.00" x2="40.00" y2="13.00"/><line class="r" style="animation-delay:0.60s" x1="44.10" y1="32.72" x2="50.60" y2="14.87"/><line class="r" style="animation-delay:0.72s" x1="47.71" y1="34.81" x2="59.93" y2="20.25"/><line class="r" style="animation-delay:0.84s" x1="50.39" y1="38.00" x2="66.85" y2="28.50"/><line class="r" style="animation-delay:0.96s" x1="51.82" y1="41.92" x2="70.53" y2="38.62"/><path class="arc" d="M5 44a35 35 0 0 1 70 0"/><path class="s" d="M2 44h76M8 48h64M16 51.5h48"/></svg>
  <div class="label">Opening<span class="dots"><span>.</span><span>.</span><span>.</span></span></div>
  <div class="title">${esc(title)}</div>
  <div class="service">${esc(service)}</div>
</div>
<script>
  requestAnimationFrame(() => document.body.classList.add('in'));
  // The still fades in once it has loaded (none offline).
  const f = document.querySelector('.frame');
  if (f) { const img = new Image(); img.onload = () => { f.style.backgroundImage = 'url("' + img.src + '")'; f.classList.add('on'); }; img.src = f.dataset.src; }
  window.fadeIn = () => { document.body.classList.remove('out'); document.body.classList.add('in'); };
  window.say = t => { const l = document.querySelector('.label'); l.textContent = t; l.style.letterSpacing = '.18em'; };
  window.fadeOut = () => { document.body.classList.remove('in'); document.body.classList.add('out'); };
</script></body></html>`;
}

// What the service page shows: a profile choice or sign-in (let it through), or a playing video.
const PROBE = `(() => {
  const text = document.body ? document.body.innerText.slice(0, 4000) : '';
  const profile = /who.?s watching|choose (a |your )?profile|select (a |your )?profile|chi guarda|wer schaut|qui regarde|qui[eé]n est[aá] viendo/i.test(text)
    || /\\/(select-)?profiles?(\\/|$)|profile-?gate|\\/profile\\/select/i.test(location.pathname)
    || Boolean(document.querySelector('.profile-gate-container, .list-profiles, [data-testid*="profile-picker" i]'));
  const signIn = Boolean(document.querySelector('input[type=password]')) || /\\/(login|signin|sign-in|identity)\\b/i.test(location.pathname);
  const area = innerWidth * innerHeight;
  const video = [...document.querySelectorAll('video')].some(v => { const r = v.getBoundingClientRect(); return !v.paused && v.readyState >= 2 && r.width * r.height > area * 0.3; });
  return { profile, signIn, video };
})()`;

// Shows the loading screen over `win` (a service window) until arrived() or a limit.
function cover(win, { title, service, color = '#6EA8FE', backdrop = null }) {
  const wc = win.webContents;
  const screen = new BrowserWindow({
    parent: win, show: false, frame: false, transparent: false, backgroundColor: '#0B0F15', focusable: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  screen.setIgnoreMouseEvents(true);
  screen.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page({ title, service, color, backdrop })));

  let done = false, paused = false, limit = null, probe = null, arriving = null, held = false;
  const alive = () => !done && !screen.isDestroyed() && !win.isDestroyed();
  const fit = () => { if (alive()) screen.setBounds(win.getBounds()); };
  const run = js => (screen.isDestroyed() ? Promise.resolve() : screen.webContents.executeJavaScript(js).catch(() => {}));
  const startLimit = () => { clearTimeout(limit); limit = setTimeout(() => finish(), LIMIT_MS); };

  function finish() {
    if (done) return;
    done = true;
    clearTimeout(limit); clearInterval(probe); clearTimeout(arriving);
    win.off('resize', fit); win.off('move', fit);
    if (screen.isDestroyed()) return;
    run('fadeOut()');
    setTimeout(() => { if (!screen.isDestroyed()) screen.destroy(); }, 600);
  }
  // Out of the way for a profile choice or sign-in; back once it is answered.
  function pause() { if (paused || !alive()) return; paused = true; clearTimeout(limit); run('fadeOut()'); setTimeout(() => { if (paused && alive()) screen.hide(); }, 500); }
  function resume() { if (!paused || !alive()) return; paused = false; fit(); screen.showInactive(); run('fadeIn()'); startLimit(); }

  // The title's page is open (or its video started): let it draw, then fade.
  function arrived() {
    if (!alive() || arriving) return;
    const go = () => { arriving = setTimeout(finish, SETTLE_MS); };
    // A moment first, so a page Belvedere has just asked for has started loading.
    arriving = setTimeout(() => { if (!alive()) return; if (wc.isLoading()) wc.once('did-stop-loading', go); else go(); }, 300);
  }

  screen.once('ready-to-show', () => { if (alive() && !paused) { fit(); screen.showInactive(); } });
  win.on('resize', fit); win.on('move', fit);
  win.once('closed', () => { done = true; clearTimeout(limit); clearInterval(probe); if (!screen.isDestroyed()) screen.destroy(); });
  probe = setInterval(async () => {
    if (!alive() || wc.isLoading()) return;
    const r = await wc.executeJavaScript(PROBE, true).catch(() => null);
    if (!r || !alive()) return;
    if (r.video && !held) return arrived(); // while Play is being pressed, a trailer doesn't count
    if (r.profile || r.signIn) pause(); else resume();
  }, 700);
  startLimit();
  // Belvedere is pressing Play on the title page: stay up until release().
  const hold = () => { if (!alive()) return; held = true; clearTimeout(arriving); arriving = null; startLimit(); };
  // Done pressing Play; with a message, it shows a moment before fading.
  const release = message => {
    held = false;
    if (!alive()) return;
    if (!message) return arrived();
    run(`say(${JSON.stringify(String(message))})`);
    clearTimeout(arriving); arriving = setTimeout(finish, 1800);
  };
  return { arrived, finish, hold, release };
}

module.exports = { cover };

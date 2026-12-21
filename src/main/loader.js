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

function page({ title, service, color }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; overflow: hidden; cursor: none; }
  body { background: radial-gradient(ellipse at 50% 40%, #1a2230 0%, #0b0f15 62%); color: #f2eadb; font-family: "Segoe UI", system-ui, sans-serif;
    display: grid; place-items: center; opacity: 0; transition: opacity .35s ease; }
  body.in { opacity: 1; }
  body.out { opacity: 0; transition: opacity .5s ease; }
  .box { display: grid; justify-items: center; gap: 3.2vh; }
  .ring { position: relative; width: 11vh; height: 11vh; }
  .ring i { position: absolute; inset: 0; border-radius: 50%; border: .5vh solid transparent; border-top-color: #e3b54a; animation: spin 1.4s cubic-bezier(.55,.15,.45,.85) infinite; }
  .ring i:nth-child(2) { inset: 1.6vh; border-top-color: ${color}; animation-duration: 1.9s; animation-direction: reverse; opacity: .9; }
  .ring i:nth-child(3) { inset: 3.2vh; border-top-color: rgba(242,234,219,.55); animation-duration: 2.6s; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .label { font-size: 1.3vw; letter-spacing: .42em; text-transform: uppercase; color: #a99f8c; padding-left: .42em; }
  .title { font-family: Georgia, "Times New Roman", serif; font-size: 3.4vw; font-weight: 400; max-width: 70vw; text-align: center; line-height: 1.15; }
  .service { display: inline-flex; align-items: center; gap: .8vw; font-size: 1.4vw; color: #cfc6b4; }
  .service b { width: .8vw; height: .8vw; border-radius: 50%; background: ${color}; display: inline-block; }
  .dots span { display: inline-block; animation: blink 1.4s infinite both; }
  .dots span:nth-child(2) { animation-delay: .2s; } .dots span:nth-child(3) { animation-delay: .4s; }
  @keyframes blink { 0%, 80%, 100% { opacity: .15; } 40% { opacity: 1; } }
</style></head><body><div class="box">
  <div class="ring"><i></i><i></i><i></i></div>
  <div class="label">Opening<span class="dots"><span>.</span><span>.</span><span>.</span></span></div>
  <div class="title">${esc(title)}</div>
  <div class="service"><b></b>${esc(service)}</div>
</div>
<script>
  requestAnimationFrame(() => document.body.classList.add('in'));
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
function cover(win, { title, service, color = '#6EA8FE' }) {
  const wc = win.webContents;
  const screen = new BrowserWindow({
    parent: win, show: false, frame: false, transparent: false, backgroundColor: '#0B0F15', focusable: false, skipTaskbar: true,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  screen.setIgnoreMouseEvents(true);
  screen.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page({ title, service, color })));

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

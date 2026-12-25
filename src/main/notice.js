'use strict';
// A short notice in the top left corner of Belvedere's screen, shown above
// everything (games included) without taking the keyboard or the mouse.
const { BrowserWindow, screen } = require('electron');

let getWin = () => null;
let win = null;
let timer = null;

const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function page(title, text, kind) {
  const battery = kind !== 'info';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; background: transparent; overflow: hidden; font-family: "Segoe UI", system-ui, sans-serif; }
    .n.info { border-color: rgba(217, 183, 122, .7); }
    .c { flex: none; width: 30px; height: 30px; border-radius: 50%; background: #d9b77a; color: #10141b; display: grid; place-items: center; font-weight: 700; font-size: 18px; }
    .n { display: flex; align-items: center; gap: 16px; margin: 8px; padding: 16px 22px; border-radius: 16px; background: rgba(11, 15, 21, .92); border: 1.5px solid rgba(248, 81, 73, .8); color: #f3ede2; box-shadow: 0 8px 28px rgba(0, 0, 0, .5); animation: in .25s ease-out; }
    @keyframes in { from { opacity: 0; transform: translateY(-8px); } }
    .b { flex: none; display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; width: 44px; height: 20px; padding: 2px; border: 2px solid rgba(255,255,255,.6); border-radius: 5px; position: relative; }
    .b::after { content: ""; position: absolute; right: -6px; top: 30%; width: 3px; height: 40%; background: rgba(255,255,255,.6); border-radius: 0 2px 2px 0; }
    .b span { border-radius: 2px; background: rgba(255,255,255,.08); } .b span.on { background: #f85149; }
    strong { display: block; font-size: 20px; } span.t { font-size: 15px; color: #c9c2b6; }
  </style></head><body><div class="n${battery ? '' : ' info'}">${battery ? '<div class="b"><span class="on"></span><span></span><span></span><span></span></div>' : '<div class="c">✓</div>'}
  <div><strong>${esc(title)}</strong><span class="t">${esc(text)}</span></div></div></body></html>`;
}

function show(title, text, ms = 5000, kind = 'battery') {
  const main = getWin();
  const display = main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
  const b = { x: display.bounds.x + 24, y: display.bounds.y + 24, width: 460, height: 110 };
  if (!win || win.isDestroyed()) {
    win = new BrowserWindow({
      ...b, show: false, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false,
      title: 'Belvedere notice', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
  }
  win.setBounds(b); win.setBounds(b);
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(title, text, kind))}`).then(() => {
    if (!win || win.isDestroyed()) return;
    win.showInactive(); win.setAlwaysOnTop(true, 'screen-saver'); win.moveTop();
  }).catch(() => {});
  clearTimeout(timer);
  // Gone once it has been shown (notices are rare): made again for the next one.
  timer = setTimeout(destroy, ms);
}

function init(getter) { getWin = getter; }
function destroy() { clearTimeout(timer); if (win && !win.isDestroyed()) win.destroy(); win = null; }

module.exports = { init, show, destroy };

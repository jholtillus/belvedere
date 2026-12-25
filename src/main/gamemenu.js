'use strict';
// The controller while a game runs (Windows). Belvedere's page doesn't see the
// controller while the emulator is in front, so it is read straight from Windows
// (XInput, the Xbox controller interface; reading it doesn't take it from the
// emulator).
//   View + Menu + LB + RB held for a second: quit the game.
//   View + Menu held for a second: the game menu, over the game. The emulator is
//   paused while it is open. Resume, Save state, Load state (in the chosen slot),
//   Slot, Quit game. D-pad (or left stick) to move, A to choose, B to resume.
// Save and load are the emulator's own keys, pressed for it: Shift+F1..F9 and
// F1..F9 (FCEUX, Snes9x, VisualBoyAdvance-M), or the slot's number key then F5 or
// F7 (Project64). xemu has no save states.
const { BrowserWindow, screen, app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const log = require('./logger');
const notice = require('./notice');

// Virtual-key codes
const VK = { SHIFT: 0x10, PAUSE: 0x13, F2: 0x71, F5: 0x74, F7: 0x76, F10: 0x79 };
const F = n => 0x6f + n; // F1 = 0x70
const SAVES = {
  nes: { pause: [VK.PAUSE], save: n => [VK.SHIFT, F(n)], load: n => [F(n)] },
  snes: { pause: [VK.PAUSE], save: n => [VK.SHIFT, F(n)], load: n => [F(n)] },
  gba: { pause: [VK.PAUSE], save: n => [VK.SHIFT, F(n)], load: n => [F(n)] },
  n64: { pause: [VK.F2], select: n => [0x30 + n], save: () => [VK.F5], load: () => [VK.F7] },
  // Dolphin: F10 pauses; slots 1-8 (Shift+F1..F8 save, F1..F8 load).
  gc: { pause: [VK.F10], save: n => [VK.SHIFT, F(n)], load: n => [F(n)], slots: 8 }
};
const slotsOf = sys => (SAVES[sys] && SAVES[sys].slots) || 9;

// Buttons (XInput)
const B = { UP: 0x1, DOWN: 0x2, LEFT: 0x4, RIGHT: 0x8, MENU: 0x10, VIEW: 0x20, LB: 0x100, RB: 0x200, A: 0x1000, B: 0x2000 };
const QUIT = B.VIEW | B.MENU | B.LB | B.RB;
const MENU = B.VIEW | B.MENU;

const PAD_PS1 = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class BelvederePad {
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint Packet; public ushort Buttons; public byte LT, RT; public short LX, LY, RX, RY; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint Get14(uint i, out STATE s);
  [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] static extern uint Get910(uint i, out STATE s);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  static bool old = false;
  static int Read(uint i) {
    STATE s; uint r;
    try { r = old ? Get910(i, out s) : Get14(i, out s); } catch (DllNotFoundException) { old = true; r = Get910(i, out s); }
    if (r != 0) return 0;
    int b = s.Buttons;
    // The left stick counts as the D-pad.
    if (s.LY > 16000) b |= 0x1; if (s.LY < -16000) b |= 0x2; if (s.LX < -16000) b |= 0x4; if (s.LX > 16000) b |= 0x8;
    return b;
  }
  // Buttons held on any controller, reported when they change.
  public static void Watch() {
    int last = -1;
    while (true) {
      int now = 0;
      for (uint i = 0; i < 4; i++) now |= Read(i);
      if (now != last) { Console.WriteLine("B " + now); Console.Out.Flush(); last = now; }
      Thread.Sleep(25);
    }
  }
  // Keys pressed together (in order), then let go.
  public static void Press(string keys) {
    byte[] vks = Array.ConvertAll(keys.Split(','), s => Convert.ToByte(s, 16));
    foreach (byte k in vks) { keybd_event(k, (byte)MapVirtualKey(k, 0), 0, UIntPtr.Zero); Thread.Sleep(40); }
    Thread.Sleep(80);
    for (int i = vks.Length - 1; i >= 0; i--) { keybd_event(vks[i], (byte)MapVirtualKey(vks[i], 0), 2, UIntPtr.Zero); Thread.Sleep(40); }
  }
}
"@
# Keys to press come in on standard input ("K 10,70"), from another thread.
$job = [PowerShell]::Create().AddScript({ [BelvederePad]::Watch() })
$null = $job.BeginInvoke()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  if ($line.StartsWith('K ')) { [BelvederePad]::Press($line.Substring(2)) }
}
`;

let helper = null;
let session = null; // { sys, title, quit, mask, menu }
let comboTimer = null;
let getWin = () => null;

function send(keys) {
  if (!helper || !helper.stdin.writable || !keys || !keys.length) return;
  helper.stdin.write(`K ${keys.map(k => k.toString(16)).join(',')}\n`);
}

// ---------- The menu window ----------
let menuWin = null;
const ITEMS = ['resume', 'save', 'load', 'slot', 'quit'];
const slotOf = sys => { const s = (store.get('gameSlots') || {})[sys]; return s >= 1 && s <= slotsOf(sys) ? s : 1; };
const setSlot = (sys, n) => store.set('gameSlots', { ...(store.get('gameSlots') || {}), [sys]: n });

const MENU_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: transparent; font-family: "Segoe UI", system-ui, sans-serif; color: #f3ede2; overflow: hidden; }
  .wrap { position: fixed; inset: 0; display: grid; place-items: center; background: rgba(5, 7, 10, .55); }
  .m { width: 440px; padding: 26px 26px 18px; border-radius: 22px; background: rgba(14, 19, 27, .96); border: 1px solid rgba(217, 183, 122, .35); box-shadow: 0 20px 60px rgba(0, 0, 0, .6); animation: in .18s ease-out; }
  @keyframes in { from { opacity: 0; transform: scale(.97); } }
  .k { font-size: 13px; letter-spacing: .18em; text-transform: uppercase; color: #d9b77a; }
  h1 { margin: 6px 0 18px; font: 600 26px/1.2 Georgia, serif; }
  .i { display: flex; align-items: center; justify-content: space-between; padding: 13px 16px; margin: 6px 0; border-radius: 12px; font-size: 19px; border: 2px solid transparent; }
  .i.sel { background: #f3ede2; color: #10141b; }
  .i.off { opacity: .4; }
  .slot b { font-variant-numeric: tabular-nums; }
  .slot .arr { opacity: .55; padding: 0 6px; }
  .hint { margin-top: 14px; font-size: 13px; color: #9a9389; text-align: center; }
</style></head><body><div class="wrap"><div class="m"><div class="k">Game menu</div><h1 id="t"></h1><div id="l"></div>
<div class="hint">D-pad to move · A to choose · B to resume</div></div></div>
<script>
  window.update = s => {
    document.getElementById('t').textContent = s.title;
    const L = { resume: 'Resume', save: 'Save state', load: 'Load state', slot: 'Slot', quit: 'Quit game' };
    document.getElementById('l').innerHTML = s.items.map((it, i) => {
      const sel = i === s.index ? ' sel' : '', off = (it === 'save' || it === 'load' || it === 'slot') && !s.saves ? ' off' : '';
      const right = it === 'slot' ? '<span><span class="arr">◀</span><b>' + s.slot + '</b><span class="arr">▶</span></span>'
        : (it === 'save' || it === 'load') ? '<span>' + (s.saves ? 'Slot ' + s.slot : 'Not available') + '</span>' : '';
      return '<div class="i' + sel + off + (it === 'slot' ? ' slot' : '') + '"><span>' + L[it] + '</span>' + right + '</div>';
    }).join('');
  };
</script></body></html>`;

function paintMenu() {
  if (!menuWin || menuWin.isDestroyed() || !session || !session.menu) return;
  const st = { title: session.title, items: ITEMS, index: session.menu.index, slot: slotOf(session.sys), saves: Boolean(SAVES[session.sys]) };
  menuWin.webContents.executeJavaScript(`window.update(${JSON.stringify(st)})`).catch(() => {});
}

function openMenu() {
  if (!session || session.menu) return;
  const saves = SAVES[session.sys];
  if (saves) send(saves.pause);
  session.menu = { index: 0, opened: Date.now() };
  const main = getWin();
  const display = main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
  if (!menuWin || menuWin.isDestroyed()) {
    menuWin = new BrowserWindow({
      ...display.bounds, show: false, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false,
      enableLargerThanScreen: true, title: 'Belvedere game menu', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    menuWin.setIgnoreMouseEvents(true);
  }
  menuWin.setBounds(display.bounds); menuWin.setBounds(display.bounds);
  menuWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(MENU_HTML)}`).then(() => {
    if (!menuWin || menuWin.isDestroyed() || !session || !session.menu) return;
    paintMenu();
    menuWin.showInactive(); menuWin.setAlwaysOnTop(true, 'screen-saver'); menuWin.moveTop();
  }).catch(() => {});
}

// then: what to do once the buttons are let go (so the game doesn't get them).
function closeMenu(then) {
  if (!session || !session.menu) return;
  session.menu = null;
  if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
  session.afterRelease = then || 'resume';
}

function act(what) {
  if (!session) return;
  const saves = SAVES[session.sys];
  const n = slotOf(session.sys);
  if (what === 'quit') { session.quit(); return; }
  if (saves) send(saves.pause); // resume first
  if (!saves) return;
  if (what === 'save' || what === 'load') {
    setTimeout(() => {
      if (saves.select) send(saves.select(n));
      setTimeout(() => {
        send(saves[what](n));
        notice.show(what === 'save' ? `Saved to slot ${n}` : `Loaded slot ${n}`, session ? session.title : '', 2500, 'info');
      }, saves.select ? 250 : 0);
    }, 250);
  }
}

function onButtons(mask) {
  if (!session) return;
  const was = session.mask;
  session.mask = mask;
  const pressed = mask & ~was;

  // Waiting for every button to be let go after the menu closed.
  if (session.afterRelease) { if (mask === 0) { const t = session.afterRelease; session.afterRelease = null; act(t); } return; }

  if (session.menu) {
    if (Date.now() - session.menu.opened < 300) return; // the buttons that opened it
    const m = session.menu;
    const item = ITEMS[m.index];
    const saves = SAVES[session.sys];
    if (pressed & B.UP) m.index = (m.index + ITEMS.length - 1) % ITEMS.length;
    if (pressed & B.DOWN) m.index = (m.index + 1) % ITEMS.length;
    if (item === 'slot' && saves && (pressed & (B.LEFT | B.RIGHT))) { const max = slotsOf(session.sys); setSlot(session.sys, ((slotOf(session.sys) - 1 + (pressed & B.RIGHT ? 1 : max - 1)) % max) + 1); }
    if (pressed & B.B) { closeMenu('resume'); return; }
    if (pressed & B.A) {
      if (item === 'resume') closeMenu('resume');
      else if (item === 'quit') closeMenu('quit');
      else if ((item === 'save' || item === 'load') && saves) closeMenu(item);
      else if (item === 'slot' && saves) setSlot(session.sys, (slotOf(session.sys) % slotsOf(session.sys)) + 1);
      if (!session || !session.menu) return;
    }
    paintMenu();
    return;
  }

  // Combinations held for a second.
  const combo = (mask & QUIT) === QUIT ? 'quit' : (mask & (MENU | B.LB | B.RB)) === MENU ? 'menu' : null;
  if (combo !== session.combo) {
    session.combo = combo;
    clearTimeout(comboTimer);
    if (combo) comboTimer = setTimeout(() => {
      if (!session || session.combo !== combo) return;
      session.combo = 'done';
      if (combo === 'quit') { log.info('games: quit with the controller'); session.quit(); } else openMenu();
    }, 1000);
  }
}

function start(sys, title, quit) {
  if (process.platform !== 'win32') return;
  stop();
  session = { sys, title, quit, mask: 0, menu: null, combo: null, afterRelease: null };
  const script = path.join(app.getPath('userData'), 'games-pad.ps1');
  try { fs.writeFileSync(script, PAD_PS1); } catch (e) { log.warn(`games: pad helper not written: ${e.message}`); return; }
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  helper = p;
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = /^B (\d+)/.exec(buf.slice(0, i).trim()); buf = buf.slice(i + 1);
      if (m && helper === p) onButtons(Number(m[1]));
    }
  });
  const gone = () => { if (helper === p) helper = null; };
  p.once('exit', gone); p.once('error', gone);
}

function stop() {
  clearTimeout(comboTimer);
  session = null;
  if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
  if (helper) { try { helper.stdin.end(); helper.kill(); } catch { /* gone */ } helper = null; }
}

function init(getter) {
  getWin = getter;
  app.on('before-quit', () => { stop(); if (menuWin && !menuWin.isDestroyed()) menuWin.destroy(); });
}
function destroy() { stop(); if (menuWin && !menuWin.isDestroyed()) menuWin.destroy(); menuWin = null; }

module.exports = { init, start, stop, destroy, onButtons, _state: () => session };

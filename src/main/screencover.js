'use strict';
// Blacks out the other screens while Belvedere is up (Settings → Display), so a
// desk monitor beside the TV doesn't light the room. Each other screen gets a
// black window that never takes focus. Moving the mouse lifts it at once; it
// comes back once the mouse has been still for the chosen time and the PC isn't
// being used with the keyboard elsewhere. With "Also turn down the monitor", the
// monitor's own brightness is set to 0 while it is covered (DDC/CI, if the monitor
// allows it) and put back when the cover lifts.
const { BrowserWindow, screen, powerMonitor, app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const log = require('./logger');

let getWin = () => null;
let isGameRunning = () => false;
const covers = new Map(); // display id → BrowserWindow
let shown = false;
let lastCursor = null;
let lastMove = 0;
let timer = null;

const prefs = () => ({ coverOthers: true, coverAfter: 60, coverDim: false, ...(store.get('display') || {}) });

function belvedereDisplay() {
  const win = getWin();
  if (!win || win.isDestroyed()) return null;
  return screen.getDisplayMatching(win.getBounds());
}
const otherDisplays = () => { const own = belvedereDisplay(); return own ? screen.getAllDisplays().filter(d => d.id !== own.id) : []; };
function belvedereUp() {
  const win = getWin();
  if (isGameRunning() && win && !win.isDestroyed()) return true; // hidden behind the game while it runs
  return Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
}
// A Belvedere window (its own, a service, a review page) has the keyboard.
const belvedereFocused = () => Boolean(BrowserWindow.getFocusedWindow());

// A little past the screen's edges, set twice: between screens with different
// scaling Windows sizes a window for the old screen's scaling on the first call,
// which left a strip showing.
const over = d => ({ x: d.bounds.x - 4, y: d.bounds.y - 4, width: d.bounds.width + 8, height: d.bounds.height + 8 });
function place(w, d) { const b = over(d), c = w.getBounds(); if (c.x === b.x && c.y === b.y && c.width === b.width && c.height === b.height) return; w.setBounds(b); w.setBounds(b); }
function coverFor(display) {
  let w = covers.get(display.id);
  if (w && !w.isDestroyed()) return w;
  w = new BrowserWindow({
    ...over(display), show: false, frame: false, enableLargerThanScreen: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false, backgroundColor: '#000000',
    title: 'Belvedere screen cover', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setVisibleOnAllWorkspaces(true);
  w.loadURL('data:text/html,<html style="background:%23000;cursor:none"></html>');
  w.on('closed', () => { if (covers.get(display.id) === w) covers.delete(display.id); });
  covers.set(display.id, w);
  return w;
}

function show() {
  const list = otherDisplays();
  if (!list.length) return;
  for (const d of list) { const w = coverFor(d); if (!w.isVisible()) w.showInactive(); place(w, d); }
  // Covers for screens that are gone, or that Belvedere is now on.
  const keep = new Set(list.map(d => d.id));
  for (const [id, w] of covers) if (!keep.has(id) && !w.isDestroyed()) w.hide();
  const first = !shown;
  shown = true;
  if (first && prefs().coverDim) dim(list);
}

function hide() {
  for (const w of covers.values()) if (!w.isDestroyed() && w.isVisible()) w.hide();
  if (shown) restore();
  shown = false;
}

function tick() {
  const p = prefs();
  if (!p.coverOthers || !belvedereUp()) { hide(); return; }
  const now = Date.now();
  const c = screen.getCursorScreenPoint();
  const moved = lastCursor && (Math.abs(c.x - lastCursor.x) > 2 || Math.abs(c.y - lastCursor.y) > 2);
  lastCursor = c;
  if (moved) { lastMove = now; hide(); return; }
  if (shown) { show(); return; } // keeps up with screens that change
  const still = (now - lastMove) / 1000 >= p.coverAfter;
  // Typing in another program (with the mouse still) keeps it lifted; Belvedere's
  // own remote presses and games don't.
  const elsewhereIdle = belvedereFocused() || isGameRunning() || powerMonitor.getSystemIdleTime() >= p.coverAfter;
  if (still && elsewhereIdle) show();
}

// Belvedere brought up: cover straight away.
function belvedereShown() {
  const p = prefs();
  if (!p.coverOthers) return;
  lastMove = 0;
  lastCursor = screen.getCursorScreenPoint();
  show();
}

// ---------- Monitor brightness (DDC/CI) ----------
const DDC_PS1 = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class BelvedereDdc {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PHYS { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string d; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint f);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr m, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr m, uint n, [Out] PHYS[] a);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint n, PHYS[] a);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out uint cur, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr h, byte code, uint v);
  static PHYS[] At(int x, int y) {
    POINT p; p.X = x; p.Y = y; IntPtr m = MonitorFromPoint(p, 0);
    uint n; if (m == IntPtr.Zero || !GetNumberOfPhysicalMonitorsFromHMONITOR(m, out n) || n == 0) return new PHYS[0];
    PHYS[] a = new PHYS[n]; if (!GetPhysicalMonitorsFromHMONITOR(m, n, a)) return new PHYS[0]; return a;
  }
  // Brightness (VCP 0x10) of the monitor at a point; -1 if it can't be read.
  public static int Get(int x, int y) {
    PHYS[] a = At(x, y); int r = -1;
    foreach (PHYS p in a) { uint c, m; if (GetVCPFeatureAndVCPFeatureReply(p.h, 0x10, IntPtr.Zero, out c, out m)) { r = (int)c; break; } }
    if (a.Length > 0) DestroyPhysicalMonitors((uint)a.Length, a); return r;
  }
  public static void Set(int x, int y, int v) {
    PHYS[] a = At(x, y);
    foreach (PHYS p in a) SetVCPFeature(p.h, 0x10, (uint)v);
    if (a.Length > 0) DestroyPhysicalMonitors((uint)a.Length, a);
  }
}
"@
# Commands on standard input: "get x y" (answers "x y value"), "set x y value".
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $p = $line.Trim().Split(' ')
  if ($p[0] -eq 'get') { [Console]::Out.WriteLine("$($p[1]) $($p[2]) $([BelvedereDdc]::Get([int]$p[1], [int]$p[2]))"); [Console]::Out.Flush() }
  elseif ($p[0] -eq 'set') { [BelvedereDdc]::Set([int]$p[1], [int]$p[2], [int]$p[3]) }
}
`;
let ddc = null;
const waiting = new Map(); // "x y" → resolve
function helper() {
  if (process.platform !== 'win32') return null;
  if (ddc) return ddc;
  const script = path.join(app.getPath('userData'), 'screen-brightness.ps1');
  try { fs.writeFileSync(script, DDC_PS1); } catch { return null; }
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const [x, y, v] = buf.slice(0, i).trim().split(' '); buf = buf.slice(i + 1);
      const fn = waiting.get(`${x} ${y}`); if (fn) { waiting.delete(`${x} ${y}`); fn(Number(v)); }
    }
  });
  p.once('exit', () => { if (ddc === p) ddc = null; });
  p.once('error', () => { if (ddc === p) ddc = null; });
  ddc = p;
  return p;
}
const send = line => { const p = helper(); if (p && p.stdin.writable) p.stdin.write(`${line}\n`); return Boolean(p); };
const get = (x, y) => new Promise(resolve => {
  if (!send(`get ${x} ${y}`)) return resolve(-1);
  waiting.set(`${x} ${y}`, resolve);
  setTimeout(() => { if (waiting.has(`${x} ${y}`)) { waiting.delete(`${x} ${y}`); resolve(-1); } }, 4000);
});
// A point inside a screen, in physical pixels.
const pointIn = d => { const r = screen.dipToScreenRect(null, d.bounds); return { x: r.x + Math.floor(r.width / 2), y: r.y + Math.floor(r.height / 2) }; };

// Brightness to put back, kept in the settings so it survives a crash.
const saved = () => store.get('screenBrightness') || {};
async function dim(list) {
  for (const d of list) {
    const { x, y } = pointIn(d); const key = `${x},${y}`;
    if (saved()[key] == null) {
      const v = await get(x, y);
      if (v < 0) { log.warn('screen cover: this monitor does not take brightness from the PC (DDC/CI)'); continue; }
      store.set('screenBrightness', { ...saved(), [key]: v });
    }
    if (shown) send(`set ${x} ${y} 0`);
  }
}
function restore() {
  const s = saved();
  for (const [key, v] of Object.entries(s)) { const [x, y] = key.split(','); send(`set ${x} ${y} ${v}`); }
  if (Object.keys(s).length) store.set('screenBrightness', {});
}

function init(getter, gameRunning) {
  getWin = getter;
  isGameRunning = gameRunning;
  restore(); // left turned down by a crash
  const onShow = () => setTimeout(belvedereShown, 300);
  const watchWin = () => {
    const win = getWin();
    if (!win || win.isDestroyed() || win.__coverWatched) return;
    win.__coverWatched = true;
    win.on('show', onShow); win.on('restore', onShow);
    win.on('minimize', hide); win.on('hide', () => { if (!isGameRunning()) hide(); });
    win.once('ready-to-show', onShow);
    win.webContents.once('did-finish-load', onShow);
    win.once('closed', () => { hide(); for (const w of covers.values()) if (!w.isDestroyed()) w.destroy(); });
  };
  timer = setInterval(() => { watchWin(); try { tick(); } catch (e) { log.warn(`screen cover: ${e.message}`); } }, 300);
  screen.on('display-removed', () => { for (const [id, w] of covers) if (!screen.getAllDisplays().some(d => d.id === id) && !w.isDestroyed()) w.destroy(); });
  powerMonitor.on('lock-screen', hide);
  app.on('before-quit', () => { clearInterval(timer); hide(); for (const w of covers.values()) if (!w.isDestroyed()) w.destroy(); if (ddc) setTimeout(() => { try { ddc.kill(); } catch { /* gone */ } }, 500); });
}

// Settings changed: apply at once.
function refresh() { const p = prefs(); if (!p.coverOthers) hide(); else if (!p.coverDim && shown) restore(); else if (p.coverDim && shown) dim(otherDisplays()); }

module.exports = { init, refresh, show: belvedereShown, hide };

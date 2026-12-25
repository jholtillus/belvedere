'use strict';
// Games: emulators and their games, from one folder (C:\emulation by default)
// with a sub-folder per system. Each system's emulator is started straight into
// the chosen game and placed on Belvedere's screen, full screen. When the
// emulator closes, Belvedere comes back to the front.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { app, screen } = require('electron');
const store = require('./store');
const log = require('./logger');
const igdb = require('./igdb');

// fullscreen: how the game fills Belvedere's screen.
//   'borderless': the emulator's window loses its frame and menu and is stretched over the screen
//   'native':     the emulator's own full screen (moved to Belvedere's screen first, then its hotkey)
//   'flag':       the emulator's own full screen, asked for on its command line
const SYSTEMS = [
  {
    id: 'nes', name: 'NES', full: 'Nintendo Entertainment System', folder: 'system_nes', color: '#C8102E',
    // The Qt FCEUX (bin\qfceux.exe) or the older Windows one; Alt+Enter is full screen in both.
    emulator: 'FCEUX', exe: [path.join('bin', 'qfceux.exe'), 'qfceux.exe', 'fceux64.exe', 'fceux.exe'], ext: ['.nes'],
    args: rom => [rom], modes: ['native', 'borderless'], fullscreen: 'native', hotkey: 'alt+enter', bare: true
  },
  {
    id: 'snes', name: 'Super Nintendo', full: 'Super Nintendo Entertainment System', folder: 'system_snes', color: '#5B4FA8',
    // Snes9x: -hidemenu hides its menu bar; Alt+Enter is its full-screen key.
    emulator: 'Snes9x', exe: ['snes9x-x64.exe', 'snes9x.exe'], ext: ['.sfc', '.smc'],
    args: (rom, mode) => (mode === 'flag' ? ['-fullscreen', '-hidemenu', rom] : ['-hidemenu', rom]), modes: ['borderless', 'native', 'flag'], fullscreen: 'borderless', hotkey: 'alt+enter', bare: true
  },
  {
    id: 'n64', name: 'Nintendo 64', full: 'Nintendo 64', folder: 'system_n64', color: '#1F7A3E',
    emulator: 'Project64', exe: path.join('Project64 3.0', 'Project64.exe'), ext: ['.z64'],
    // Project64's standard video plugin only goes full screen on the main screen, so
    // its GLideN64 plugin (included with it) is used, set to draw at the size of
    // Belvedere's screen, and the window is made frameless over that screen.
    args: rom => [rom], modes: ['borderless', 'native'], fullscreen: 'borderless', hotkey: 'alt+enter', bare: true
  },
  {
    id: 'gba', name: 'Game Boy Advance', full: 'Game Boy Advance', folder: 'system_gba', color: '#5A3E9B',
    emulator: 'VisualBoyAdvance-M', exe: 'visualboyadvance-m.exe', ext: ['.gba'],
    // VisualBoyAdvance-M: the game as its parameter; -f starts it in full screen.
    args: (rom, mode) => (mode === 'flag' ? ['-f', rom] : [rom]), modes: ['borderless', 'flag'], fullscreen: 'borderless', bare: true
  },
  {
    id: 'xbox', name: 'Xbox', full: 'Xbox', folder: 'system_xbox', color: '#107C10',
    emulator: 'xemu', exe: 'xemu.exe', ext: ['.xiso', '.iso'],
    // xemu: -dvd_path puts the disc in the drive. Its picture stops updating when
    // its full-screen window is moved between screens, and goes wrong when its
    // frame is removed, so by default it stays an ordinary window, moved and sized
    // (as by hand) so that its picture exactly covers Belvedere's screen, with its
    // frame just outside it and its menu bar hidden.
    args: (rom, mode) => [...(mode === 'flag' ? ['-full-screen'] : []), ...(rom ? ['-dvd_path', rom] : [])], modes: ['fill', 'flag', 'borderless', 'native'], fullscreen: 'fill', hotkey: 'ctrl+alt+f', bare: true
  },
  {
    id: 'gc', name: 'GameCube', full: 'Nintendo GameCube', folder: 'system_gc', color: '#4B3F9E',
    emulator: 'Dolphin', exe: [path.join('Dolphin-x64', 'Dolphin.exe'), 'Dolphin.exe'], ext: ['.iso', '.gcm', '.rvz', '.gcz', '.ciso', '.wia', '.wbfs'],
    // Dolphin: -b opens only the game's window (no main window; Dolphin closes
    // when the game stops), -e the game. -C settings apply to this run only, not
    // saved: no "stop?" question, the game in its own window, not paused when
    // another window has the keyboard, no mouse pointer, and its own full screen
    // borderless (so Belvedere's game menu can show over it). Its window is left
    // alone for a few seconds while it sets up its picture (it reads the window's
    // size then; changing it during that failed with "Failed to create swap
    // chain"), then moved onto Belvedere's screen and put in its own full screen.
    args: (rom, mode) => (rom ? ['-b',
      ...['Dolphin.Interface.ConfirmStop=False', 'Dolphin.Display.RenderToMain=False', `Dolphin.Display.Fullscreen=${mode === 'flag' ? 'True' : 'False'}`,
        'Dolphin.Interface.PauseOnFocusLost=False', 'Dolphin.Interface.CursorVisibility=0', 'Graphics.Settings.BorderlessFullscreen=True'].flatMap(c => ['-C', c]),
      '-e', rom] : []),
    modes: ['native', 'borderless', 'flag'], fullscreen: 'native', hotkey: 'alt+enter', bare: true, settle: 4000
  }
];

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp'];
const settings = () => ({ root: 'C:\\emulation', modes: {}, ...(store.get('games') || {}) });
const MODES_REV = 4; // defaults changed: earlier saved choices for these are dropped once
const savedModes = g => { const rev = g.modesRev || 0, m = { ...(g.modes || {}) }; if (rev < 2) delete m.n64; if (rev < 3) delete m.xbox; if (rev < 4) delete m.gc; return m; };
const modeFor = sys => { const m = savedModes(settings())[sys.id]; return sys.modes.includes(m) ? m : sys.fullscreen; };
const idFor = file => crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 16);

// "Super Mario Bros. 3 (USA) (Rev 1) [!].nes" -> "Super Mario Bros. 3"
function titleOf(file) {
  const base = path.basename(file, path.extname(file));
  const clean = base.replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean || base;
}

async function walk(dir, exts, depth = 4, out = []) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0 && !e.name.startsWith('.')) await walk(full, exts, depth - 1, out); }
    else if (exts.includes(path.extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

// The emulator: where it was said to be, else found by name inside the system's folder.
async function findExe(sys, dir) {
  const names = [].concat(sys.exe);
  for (const n of names) { const want = path.join(dir, n); if (fs.existsSync(want)) return want; }
  const exes = await walk(dir, ['.exe'], 3);
  for (const n of names) {
    const found = exes.find(f => path.basename(f).toLowerCase() === path.basename(n).toLowerCase());
    if (found) return found;
  }
  return null;
}

// Box art: an image with the game's file name, beside it or in a covers/boxart folder.
function coverOf(file) {
  const dir = path.dirname(file), base = path.basename(file, path.extname(file));
  for (const d of [dir, path.join(dir, 'covers'), path.join(dir, 'boxart'), path.join(dir, 'Covers'), path.join(dir, 'Boxart')]) {
    for (const ext of IMAGE_EXT) { const f = path.join(d, base + ext); if (fs.existsSync(f)) return f; }
  }
  return null;
}

let cache = null; // { systems, games: Map(id -> game) }
async function scan() {
  const { root } = settings();
  const systems = [], games = new Map(), icons = new Map();
  for (const sys of SYSTEMS) {
    const dir = path.join(root, sys.folder);
    const exists = fs.existsSync(dir);
    const exe = exists ? await findExe(sys, dir) : null;
    const files = exists ? await walk(dir, sys.ext) : [];
    const list = files.map(file => {
      const g = { id: idFor(file), system: sys.id, title: titleOf(file), file: path.basename(file), path: file, cover: coverOf(file) };
      games.set(g.id, g);
      return view(g);
    }).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
    // A system picture: icon.png (or logo.png) in the system's folder.
    const icon = exists ? ['icon', 'logo'].flatMap(n => IMAGE_EXT.map(e => path.join(dir, n + e))).find(f => fs.existsSync(f)) : null;
    if (icon) icons.set(sys.id, icon);
    systems.push({
      id: sys.id, name: sys.name, full: sys.full, color: sys.color, emulator: sys.emulator, folder: dir,
      found: exists, exe, ready: Boolean(exe), canOpenAlone: sys.bare, games: list,
      icon: icon ? `media://game/system-${sys.id}` : null, mode: modeFor(sys), modes: sys.modes
    });
  }
  cache = { systems, games, icons };
  matchAll();
  return systems;
}

// ---------- Game information (IGDB) ----------
// Kept per game file: { igdbId, name, year, summary, cover, backdrop, genres, rating, developer, user }
// or { none: true } when IGDB had nothing. A match chosen by hand (user) is never replaced.
const metaAll = () => store.get('gameMeta') || {};
const metaOf = id => metaAll()[id] || null;
// ---------- Locked games ----------
// A locked game's page opens only with the settings PIN, on every profile; once
// open, the game plays without asking again (for half an hour). Locking and
// unlocking also take the PIN (main.js checks it), on any profile.
const locks = () => store.get('gameLocks') || {};
const isLocked = id => Boolean(locks()[id]);
function setLock(id, on) {
  if (!cache || !cache.games.get(id)) throw new Error('NO_GAME');
  store.update('gameLocks', all => { const next = { ...(all || {}) }; if (on) next[id] = true; else delete next[id]; return next; });
  for (const sys of cache.systems) for (const v of sys.games) if (v.id === id) v.locked = isLocked(id); // the list shows it without a rescan
  if (on) allowOnce(id); // locked from its open page: it stays open
  return isLocked(id);
}
const openOnce = new Map(); // game id -> until when its page (and Play) is open, after the PIN
const allowOnce = id => openOnce.set(id, Date.now() + 30 * 60 * 1000);
const lockedNow = id => isLocked(id) && (openOnce.get(id) || 0) < Date.now();
const lockedError = () => Object.assign(new Error('This game is locked. Enter the settings PIN to open it.'), { code: 'GAME_LOCKED' });

function view(g) {
  const m = metaOf(g.id);
  const info = m && !m.none ? m : null;
  return {
    id: g.id, system: g.system, file: g.file, fileTitle: g.title,
    title: info ? info.name : g.title,
    cover: g.cover ? `media://game/${g.id}` : info ? info.cover : null,
    year: info ? info.year : null, matched: Boolean(info), userMatch: Boolean(info && info.user), locked: isLocked(g.id)
  };
}
function saveMeta(id, meta) { store.update('gameMeta', all => ({ ...(all || {}), [id]: meta })); }

let matching = false;
async function matchAll() {
  if (matching || !cache || !igdb.hasKeys()) return;
  matching = true;
  let changed = 0;
  try {
    for (const g of cache.games.values()) {
      if (metaOf(g.id)) continue;
      try { const m = await igdb.match(g.title, g.system); saveMeta(g.id, m ? { ...m, user: false } : { none: true }); changed++; }
      catch (e) { if (/KEYS/.test(e.code || '')) break; log.warn(`games: IGDB match failed for ${g.title}: ${e.message}`); }
      if (changed && changed % 10 === 0) refreshViews();
    }
  } finally { matching = false; if (changed) refreshViews(); }
}
function refreshViews() {
  if (!cache) return;
  for (const s of cache.systems) s.games = s.games.map(x => view(cache.games.get(x.id))).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
  notify({ changed: true }, 'games:changed');
}

async function details(id) {
  if (!cache) await scan();
  const g = cache.games.get(id);
  if (!g) throw Object.assign(new Error('That game is no longer in the folder.'), { code: 'NO_GAME' });
  if (lockedNow(id)) throw lockedError();
  const sys = cache.systems.find(s => s.id === g.system);
  const m = metaOf(id);
  const info = m && !m.none ? m : {};
  return { ...view(g), systemName: sys.name, systemColor: sys.color, emulator: sys.emulator, summary: info.summary || null, genres: info.genres || [], rating: info.rating || null, developer: info.developer || null, backdrop: info.backdrop || null, igdbId: info.igdbId || null, hasKeys: igdb.hasKeys() };
}
const mediaCache = new Map(); // igdbId -> media, for the session
async function media(id) {
  if (lockedNow(id)) return { screenshots: [], artworks: [], videos: [] };
  const m = metaOf(id);
  if (!m || !m.igdbId || !igdb.hasKeys()) return { screenshots: [], artworks: [], videos: [] };
  if (!mediaCache.has(m.igdbId)) mediaCache.set(m.igdbId, await igdb.media(m.igdbId));
  return mediaCache.get(m.igdbId);
}
const searchFor = (id, text) => { const g = cache && cache.games.get(id); return igdb.search(text, g ? g.system : null); };
// Choose the IGDB game by hand, or none (igdbId null): the file's name is used then.
async function setMatch(id, igdbId) {
  if (!cache || !cache.games.get(id)) throw new Error('NO_GAME');
  if (!igdbId) saveMeta(id, { none: true, user: true });
  else { const m = await igdb.byId(igdbId); if (!m) throw new Error('NOT_FOUND'); saveMeta(id, { ...m, user: true }); }
  refreshViews();
  return details(id);
}
// Keys changed: games IGDB had nothing for are looked up again.
function rematch() {
  store.update('gameMeta', all => Object.fromEntries(Object.entries(all || {}).filter(([, m]) => m.user || !m.none)));
  matchAll();
}
const list = async ({ refresh = false } = {}) => (cache && !refresh ? cache.systems : scan());

function fileFor(id) {
  if (!cache) return null;
  if (id.startsWith('system-')) return cache.icons.get(id.slice(7)) || null;
  const g = cache.games.get(id);
  return g ? g.cover : null;
}


// ---------- Placing the emulator's window (Windows) ----------
// A small PowerShell helper finds the emulator's main window and either makes it
// a frameless window over Belvedere's screen, or moves it there and presses the
// emulator's own full-screen key. Coordinates are in physical pixels.
const PLACE_PS1 = String.raw`
param([int]$TargetPid, [string]$Mode, [int]$X, [int]$Y, [int]$W, [int]$H, [string]$Keys, [int]$Settle = 700)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class BelvedereWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetLong(IntPtr h, int i);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern IntPtr SetLong(IntPtr h, int i, IntPtr v);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetMenu(IntPtr h, IntPtr m);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Aware() { SetThreadDpiAwarenessContext((IntPtr)(-4)); }
  public static IntPtr Find(uint pid) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero) {
        RECT r; GetWindowRect(h, out r); long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
        if (a > area) { area = a; best = h; }
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static RECT Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  // "title | class | left,top right,bottom", for Belvedere's log.
  public static string Describe(IntPtr h) {
    var t = new System.Text.StringBuilder(200); var c = new System.Text.StringBuilder(200);
    GetWindowText(h, t, 200); GetClassName(h, c, 200); RECT r = Rect(h);
    return t + " | " + c + " | " + r.Left + "," + r.Top + " " + r.Right + "," + r.Bottom;
  }
  public static bool Covers(IntPtr h, int x, int y, int w, int hh) { RECT r = Rect(h); return r.Left <= x && r.Top <= y && r.Right >= x + w && r.Bottom >= y + hh; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  // A status bar along the bottom (Project64's) is kept just below the screen:
  // the game is drawn above it.
  static int StatusBarHeight(IntPtr h) {
    IntPtr sb = FindWindowEx(h, IntPtr.Zero, "msctls_statusbar32", null);
    if (sb == IntPtr.Zero || !IsWindowVisible(sb)) return 0;
    RECT r = Rect(sb); return r.Bottom - r.Top;
  }
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  // Only what isn't right yet is changed: redoing it every time upsets some emulators.
  public static void Borderless(IntPtr h, int x, int y, int w, int hh) {
    long style = (long)GetLong(h, -16);
    long frameless = style & ~(0x00C00000L | 0x00040000L | 0x00080000L | 0x00020000L | 0x00010000L);
    bool changed = false;
    if (frameless != style) { SetLong(h, -16, (IntPtr)frameless); changed = true; }
    if (GetMenu(h) != IntPtr.Zero) { SetMenu(h, IntPtr.Zero); changed = true; }
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    hh += StatusBarHeight(h);
    RECT r = Rect(h);
    if (changed || r.Left != x || r.Top != y || r.Right - r.Left != w || r.Bottom - r.Top != hh)
      SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0020 | 0x0040);
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  // An ordinary window, frame kept, sized so its inside exactly covers the screen.
  // True once it does.
  public static bool Fill(IntPtr h, int x, int y, int w, int hh) {
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    RECT wr = Rect(h), cr; GetClientRect(h, out cr);
    POINT p = new POINT(); ClientToScreen(h, ref p);
    if (p.X == x && p.Y == y && cr.Right == w && cr.Bottom == hh) return true;
    int l = p.X - wr.Left, t = p.Y - wr.Top, r = wr.Right - (p.X + cr.Right), b = wr.Bottom - (p.Y + cr.Bottom);
    SetWindowPos(h, IntPtr.Zero, x - l, y - t, w + l + r, hh + t + b, 0x0004 | 0x0040);
    return false;
  }
  // Above the taskbar (a window that only nearly fills the screen leaves it showing).
  public static void Topmost(IntPtr h) {
    if (((long)GetLong(h, -20) & 0x8L) != 0) return;
    SetWindowPos(h, (IntPtr)(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }
  public static void Center(IntPtr h, int x, int y, int w, int hh) {
    ShowWindow(h, 9);
    RECT r = Rect(h); int ww = Math.Min(r.Right - r.Left, w), wh = Math.Min(r.Bottom - r.Top, hh);
    SetWindowPos(h, IntPtr.Zero, x + (w - ww) / 2, y + (hh - wh) / 2, ww, wh, 0x0040 | 0x0004);
  }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  // Full screen on whichever screen it is on.
  public static bool FullOnOwnScreen(IntPtr h) {
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    RECT r = Rect(h); RECT m = mi.rcMonitor;
    return r.Left <= m.Left && r.Top <= m.Top && r.Right >= m.Right && r.Bottom >= m.Bottom;
  }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  public static bool IsFront(IntPtr h) { return GetForegroundWindow() == h; }
  // Makes the emulator the active window, so it gets the keyboard and doesn't
  // pause itself (Project64 pauses when it isn't active). Windows lets a helper
  // do this only while joined to the active window's input.
  public static void Front(IntPtr h) {
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return;
    uint pid; uint fgThread = GetWindowThreadProcessId(fg, out pid), me = GetCurrentThreadId();
    bool joined = fg != IntPtr.Zero && fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h); SetForegroundWindow(h);
    if (joined) AttachThreadInput(me, fgThread, false);
  }
  // A full-screen window moved whole onto another screen (no style changes).
  // The window is minimized, or its middle is off Belvedere's screen (Dolphin can
  // open its game window where it last was, even off every screen).
  public static bool Lost(IntPtr h, int x, int y, int w, int hh) {
    if (IsIconic(h)) return true;
    RECT r = Rect(h); int cx = (r.Left + r.Right) / 2, cy = (r.Top + r.Bottom) / 2;
    return cx < x || cy < y || cx >= x + w || cy >= y + hh;
  }
  // Brought back onto Belvedere's screen: full screen size stays full screen there.
  public static void Bring(IntPtr h, int x, int y, int w, int hh) {
    if (IsIconic(h)) ShowWindow(h, 9);
    RECT r = Rect(h);
    if (r.Right - r.Left >= w && r.Bottom - r.Top >= hh) Move(h, x, y, w, hh); else Center(h, x, y, w, hh);
  }
  public static void Move(IntPtr h, int x, int y, int w, int hh) { SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0004 | 0x0040); }
  public static void Press(string keys) {
    byte[] vks = Array.ConvertAll(keys.Split(','), s => Convert.ToByte(s, 16));
    foreach (byte k in vks) { keybd_event(k, 0, 0, UIntPtr.Zero); Thread.Sleep(30); }
    Thread.Sleep(60);
    for (int i = vks.Length - 1; i >= 0; i--) { keybd_event(vks[i], 0, 2, UIntPtr.Zero); Thread.Sleep(30); }
  }
}
"@
[BelvedereWin]::Aware()
function Alive { return [bool](Get-Process -Id $TargetPid -ErrorAction SilentlyContinue) }
# Kept above Belvedere (whose window is full screen too) for the rest of the game,
# and brought to the front for the first several seconds.
function KeepUp {
  $lost = 0
  for ($i = 0; Alive; $i++) {
    $n = [BelvedereWin]::Find([uint32]$TargetPid); if ($n -ne [IntPtr]::Zero) { $script:h = $n }
    # Off Belvedere's screen (or minimized) on two checks in a row: brought back.
    if ($script:h -ne [IntPtr]::Zero -and [BelvedereWin]::Lost($script:h, $X, $Y, $W, $H)) { $lost++ } else { $lost = 0 }
    if ($lost -ge 2) {
      [Console]::Out.WriteLine('OFFSCREEN ' + [BelvedereWin]::Describe($script:h)); [Console]::Out.Flush()
      [BelvedereWin]::Bring($script:h, $X, $Y, $W, $H); [BelvedereWin]::Front($script:h); $lost = 0
    }
    if ($script:h -ne [IntPtr]::Zero) { [BelvedereWin]::Topmost($script:h); if ($i -lt 15 -and -not [BelvedereWin]::IsFront($script:h)) { [BelvedereWin]::Front($script:h) } }
    if ($i -lt 40) { Start-Sleep -Milliseconds 400 } else { Start-Sleep -Milliseconds 1000 }
  }
}
$h = [IntPtr]::Zero
for ($i = 0; $i -lt 150 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep -Milliseconds 200; $h = [BelvedereWin]::Find([uint32]$TargetPid) }
if ($h -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('NOWINDOW'); exit 1 }
[Console]::Out.WriteLine('FOUND ' + [BelvedereWin]::Describe($h)); [Console]::Out.Flush()
Start-Sleep -Milliseconds $Settle
$h = [BelvedereWin]::Find([uint32]$TargetPid)
[Console]::Out.WriteLine('PLACING ' + [BelvedereWin]::Describe($h)); [Console]::Out.Flush()
if ($Mode -eq 'borderless') {
  # Kept over the screen for a while: emulators resize their window once the game has loaded.
  # Then for the rest of the game, since some (Project64) put their menu bar back.
  for ($i = 0; Alive; $i++) {
    $n = [BelvedereWin]::Find([uint32]$TargetPid); if ($n -ne [IntPtr]::Zero) { $h = $n }
    if ($h -ne [IntPtr]::Zero) { [BelvedereWin]::Borderless($h, $X, $Y, $W, $H); [BelvedereWin]::Topmost($h); if ($i -lt 15 -and -not [BelvedereWin]::IsFront($h)) { [BelvedereWin]::Front($h) } }
    if ($i -lt 40) { Start-Sleep -Milliseconds 400 } else { Start-Sleep -Milliseconds 1000 }
  }
} elseif ($Mode -eq 'native') {
  [BelvedereWin]::Front($h)
  if ([BelvedereWin]::Covers($h, $X, $Y, $W, $H)) { KeepUp; exit 0 }   # already full screen on this screen
  # Full screen on the other screen (it remembered full screen): out of it first.
  if ($Keys -and [BelvedereWin]::FullOnOwnScreen($h)) { [BelvedereWin]::Press($Keys); Start-Sleep -Milliseconds 900 }
  [BelvedereWin]::Center($h, $X, $Y, $W, $H)
  Start-Sleep -Milliseconds 500
  [BelvedereWin]::Front($h)
  Start-Sleep -Milliseconds 150
  if ($Keys) { [BelvedereWin]::Press($Keys) }
  Start-Sleep -Milliseconds 800
  KeepUp
} elseif ($Mode -eq 'fill') {
  # Moved onto the screen first (as if dragged), then sized; again until it fits,
  # since the frame changes size between screens with different scaling.
  [BelvedereWin]::Center($h, $X, $Y, $W, $H)
  Start-Sleep -Milliseconds 400
  # Kept above the taskbar, and kept in place, for the rest of the game.
  for ($i = 0; Alive; $i++) {
    $n = [BelvedereWin]::Find([uint32]$TargetPid); if ($n -ne [IntPtr]::Zero) { $h = $n }
    $null = [BelvedereWin]::Fill($h, $X, $Y, $W, $H)
    [BelvedereWin]::Topmost($h)
    if ($i -lt 15 -and -not [BelvedereWin]::IsFront($h)) { [BelvedereWin]::Front($h) }
    if ($i -lt 40) { Start-Sleep -Milliseconds 400 } else { Start-Sleep -Milliseconds 1000 }
  }
} elseif ($Mode -eq 'move') {
  # Started full screen on the main screen by its own option: wait for that, then
  # move the full-screen window onto Belvedere's screen.
  for ($i = 0; $i -lt 40 -and -not [BelvedereWin]::FullOnOwnScreen($h); $i++) { Start-Sleep -Milliseconds 300; $n = [BelvedereWin]::Find([uint32]$TargetPid); if ($n -ne [IntPtr]::Zero) { $h = $n } }
  Start-Sleep -Milliseconds 500
  for ($i = 0; $i -lt 10; $i++) {
    $n = [BelvedereWin]::Find([uint32]$TargetPid); if ($n -ne [IntPtr]::Zero) { $h = $n }
    if ([BelvedereWin]::Covers($h, $X, $Y, $W, $H)) { break }
    [BelvedereWin]::Move($h, $X, $Y, $W, $H)
    Start-Sleep -Milliseconds 700
  }
  [BelvedereWin]::Front($h)
  KeepUp
} else {
  [BelvedereWin]::Front($h)
  KeepUp
}
exit 0
`;

// ---------- The controller during a game: quit, and the game menu (gamemenu.js) ----------
function watchForQuit() { if (running) require('./gamemenu').start(running.system, running.title, quit); }
function stopQuitWatch() { require('./gamemenu').stop(); }

// FCEUX (Qt): its menu bar hides itself in full screen when its "auto-hide menu
// in full screen" option is on; it is turned on in its settings file.
function prepare(sys, exe, mode) {
  if (sys.id === 'n64' && mode === 'borderless') return prepareProject64(exe);
  if (sys.id === 'xbox') return prepareXemu(exe, mode);
  if (sys.id === 'gc') return prepareDolphin(exe);
  if (sys.id !== 'nes' || !/qfceux/i.test(path.basename(exe))) return;
  const os = require('os');
  const dirs = [process.env.FCEUX_HOME && path.join(process.env.FCEUX_HOME, '.fceux'), path.dirname(exe), path.dirname(path.dirname(exe)), path.join(os.homedir(), '.fceux'), process.env.APPDATA && path.join(process.env.APPDATA, 'fceux'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'fceux')].filter(Boolean);
  for (const d of dirs) {
    const f = path.join(d, 'fceux.cfg');
    try {
      if (!fs.existsSync(f)) continue;
      const text = fs.readFileSync(f, 'utf8');
      const line = /^(\s*SDL\.AutoHideMenuFullsreen\s*=\s*)(\S+)/m;
      const next = line.test(text) ? text.replace(line, (_m, start) => `${start}1`) : text.replace(/\s*$/, '\nSDL.AutoHideMenuFullsreen = 1\n');
      if (next !== text) fs.writeFileSync(f, next);
    } catch (e) { log.warn(`games: FCEUX settings: ${e.message}`); }
  }
}

// Sets a key in one section of an INI file's text (added if missing).
function iniSet(text, section, key, value) {
  const nl = text.includes('\r\n') || !text.trim() ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let start = lines.findIndex(l => l.trim().toLowerCase() === `[${section}]`.toLowerCase());
  if (start < 0) { if (lines.length && lines[lines.length - 1] === '') lines.pop(); lines.push(`[${section}]`, `${key}=${value}`, ''); return lines.join(nl); }
  let end = start + 1;
  while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
  const want = key.toLowerCase();
  for (let i = start + 1; i < end; i++) {
    const m = /^([^=]+)=/.exec(lines[i]);
    if (m && m[1].trim().toLowerCase() === want) { lines[i] = `${m[1]}=${value}`; return lines.join(nl); }
  }
  let at = end; while (at > start + 1 && lines[at - 1].trim() === '') at--;
  lines.splice(at, 0, `${key}=${value}`);
  return lines.join(nl);
}
function iniGet(text, section, key) {
  let inSection = false;
  for (const l of text.split(/\r?\n/)) {
    const sec = /^\s*\[(.*)\]\s*$/.exec(l);
    if (sec) { inSection = sec[1].trim().toLowerCase() === section.toLowerCase(); continue; }
    const m = inSection && /^([^=]+)=(.*)$/.exec(l);
    if (m && m[1].trim().toLowerCase() === key.toLowerCase()) return m[2].trim();
  }
  return null;
}
function editFile(file, fn) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const next = fn(text);
  if (next !== text) fs.writeFileSync(file, next);
}

// Project64: its GLideN64 video plugin draws at the size of Belvedere's screen in a
// window (Belvedere then makes the window frameless over that screen); its own
// full screen, which is on the main screen only, is turned off.
function prepareProject64(exe) {
  const dir = path.dirname(exe);
  const glDir = path.join(dir, 'Plugin', 'GFX', 'GLideN64');
  let dll = null;
  try { dll = fs.readdirSync(glDir).find(f => /^GLideN64.*\.dll$/i.test(f)); } catch { /* not included */ }
  const cfg = path.join(dir, 'Config', 'Project64.cfg');
  try {
    editFile(cfg, t => {
      let n = iniSet(t, 'Settings', 'Auto Full Screen', '0');
      n = iniSet(n, 'Settings', 'Auto Sleep', '0'); // don't pause when another window is active
      if (dll) n = iniSet(n, 'Plugin', 'Graphics Dll', `GFX\\GLideN64\\${dll}`);
      return n;
    });
  } catch (e) { log.warn(`games: Project64 settings: ${e.message}`); }
  if (!dll) { log.warn('games: GLideN64 not found with Project64'); return; }
  // GLideN64.ini sits with the plugin. Without one, GLideN64 takes up settings left
  // in [General] (as from its older versions) and fills in the rest itself.
  const ini = path.join(glDir, 'GLideN64.ini');
  const r = targetRect();
  try {
    editFile(ini, t => {
      const profile = t.trim() ? (iniGet(t, 'General', 'profile') || 'User') : 'General';
      return iniSet(iniSet(t, profile, 'video\\windowedWidth', String(r.width)), profile, 'video\\windowedHeight', String(r.height));
    });
  } catch (e) { log.warn(`games: GLideN64 settings: ${e.message}`); }
}

// xemu: its exclusive full screen (which changes the screen's mode) stops the
// picture when the window is moved to Belvedere's screen, at the startup
// animation; its ordinary full screen follows the move. The startup animation is
// skipped, and full screen is left to Belvedere's launch. Its settings file is
// next to xemu.exe (portable) or in AppData\Roaming\xemu\xemu.
function prepareXemu(exe, mode) {
  const files = [path.join(path.dirname(exe), 'xemu.toml'), process.env.APPDATA && path.join(process.env.APPDATA, 'xemu', 'xemu', 'xemu.toml')].filter(Boolean);
  const file = files.find(f => fs.existsSync(f));
  if (!file) return;
  try {
    editFile(file, t => {
      let n = iniSet(t, 'general', 'skip_boot_anim', 'true');
      n = iniSet(n, 'display.window', 'fullscreen_exclusive', 'false');
      n = iniSet(n, 'display.window', 'fullscreen_on_startup', 'false');
      // Filling the screen as a window: its menu bar would show along the top.
      if (mode === 'fill') n = iniSet(n, 'display.ui', 'show_menubar', 'false');
      return n;
    });
  } catch (e) { log.warn(`games: xemu settings: ${e.message}`); }
}

// Dolphin: its game window opens where it last was, saved in Qt.ini, which can be
// off every screen (a screen since moved or unplugged). The saved place is cleared,
// so it opens on the main screen, for Belvedere to place. Qt.ini is in User\Config
// next to Dolphin.exe (portable), in Documents\Dolphin Emulator or in
// AppData\Roaming\Dolphin Emulator.
function prepareDolphin(exe) {
  const home = process.env.USERPROFILE || '';
  const dirs = [path.join(path.dirname(exe), 'User'), home && path.join(home, 'Documents', 'Dolphin Emulator'), process.env.APPDATA && path.join(process.env.APPDATA, 'Dolphin Emulator')].filter(Boolean);
  for (const dir of dirs) {
    const file = path.join(dir, 'Config', 'Qt.ini');
    if (!fs.existsSync(file)) continue;
    try {
      editFile(file, t => {
        const lines = t.split(/\r?\n/); let section = '';
        return lines.filter(l => { const m = /^\s*\[(.+)\]\s*$/.exec(l); if (m) section = m[1].toLowerCase(); return !(section === 'renderwidget' && /^\s*geometry\s*=/i.test(l)); }).join(t.includes('\r\n') ? '\r\n' : '\n');
      });
    } catch (e) { log.warn(`games: Dolphin settings: ${e.message}`); }
  }
}

// Virtual-key codes for the full-screen hotkeys (left-hand modifiers: xemu checks for them).
const VK = { ctrl: 'A2', alt: 'A4', shift: 'A0', enter: '0D', f: '46' };
const vkList = hotkey => (hotkey || '').split('+').map(k => VK[k]).filter(Boolean).join(',');

let running = null; // { child, system, title, startedAt }
let notify = () => {}; // (payload, channel = 'games:state')
let getWin = () => null;

// Belvedere's screen, in physical pixels.
function targetRect() {
  const win = getWin();
  const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  return screen.dipToScreenRect(win && !win.isDestroyed() ? win : null, display.bounds);
}

function placeWindow(child, sys, mode) {
  if (process.platform !== 'win32') return null;
  const r = targetRect();
  if (mode === 'flag') mode = 'move';
  const script = path.join(app.getPath('userData'), 'games-window.ps1');
  try { fs.writeFileSync(script, PLACE_PS1); } catch (e) { log.warn(`games: helper not written: ${e.message}`); return null; }
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script,
    '-TargetPid', String(child.pid), '-Mode', mode, '-X', String(r.x), '-Y', String(r.y), '-W', String(r.width), '-H', String(r.height), '-Keys', vkList(sys.hotkey) || '', '-Settle', String(sys.settle || 700)];
  // Runs until the game ends (it keeps the window in place); stopped then.
  const p = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      log.info(`games: window ${line.slice(0, 200)}`);
    }
  });
  p.once('error', e => log.warn(`games: window placement: ${e.message}`));
  return p;
}

async function launch(systemId, gameId) {
  if (running) throw Object.assign(new Error('A game is already running.'), { code: 'GAME_RUNNING' });
  const sys = SYSTEMS.find(s => s.id === systemId);
  if (!sys) throw new Error('Unknown system');
  if (!cache) await scan();
  const info = cache.systems.find(s => s.id === systemId);
  if (!info || !info.exe) throw Object.assign(new Error(`${sys.emulator} wasn't found in ${path.join(settings().root, sys.folder)}.`), { code: 'NO_EMULATOR' });
  const game = gameId ? cache.games.get(gameId) : null;
  if (gameId && !game) throw Object.assign(new Error('That game is no longer in the folder. Refresh the Games tab.'), { code: 'NO_GAME' });
  if (!game && !sys.bare) throw Object.assign(new Error(`${sys.emulator} needs a game to start.`), { code: 'NEEDS_GAME' });
  if (game && lockedNow(game.id)) throw lockedError();
  const mode = modeFor(sys);
  const args = game ? sys.args(game.path, mode) : [];
  try { prepare(sys, info.exe, mode); } catch { /* the emulator starts all the same */ }
  const child = spawn(info.exe, args, { cwd: path.dirname(info.exe), stdio: 'ignore', windowsHide: false });
  running = { child, system: sys.id, title: game ? game.title : sys.emulator, startedAt: Date.now() };
  notify({ running: true, system: sys.id, title: running.title });
  child.once('error', e => { log.warn(`games: start failed: ${e.message}`); done(); });
  log.info(`games: started ${sys.emulator} (${mode})${game ? `: ${game.file}` : ''}`);
  child.once('exit', code => { log.info(`games: ${sys.emulator} closed after ${Math.round((Date.now() - (running && running.child === child ? running.startedAt : Date.now())) / 1000)} s (code ${code})`); done(); });
  const done = () => {
    if (!running || running.child !== child) return;
    const { placer } = running;
    running = null;
    stopQuitWatch();
    if (placer) { try { placer.kill(); } catch { /* gone */ } }
    notify({ running: false });
    const win = getWin();
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); win.webContents.focus(); }
  };
  running.done = done;
  running.placer = placeWindow(child, sys, mode);
  watchForQuit();
  return { running: true, title: running.title };
}

// "Stop emulators": every emulator Belvedere knows (by program name), whether
// Belvedere started it or not, asked to close (so it can save), then forced
// after three seconds. Belvedere's own game state is cleared and it comes back.
function stopAll() {
  const names = [...new Set(SYSTEMS.flatMap(s => [].concat(s.exe).map(e => path.basename(e))))];
  const was = running;
  log.info('games: stop emulators');
  if (process.platform === 'win32') {
    const kill = force => execFile('taskkill', [...(force ? ['/F'] : []), '/T', ...names.flatMap(n => ['/IM', n])], { windowsHide: true }, () => {});
    kill(false);
    setTimeout(() => kill(true), 3000);
  } else if (was) was.child.kill();
  setTimeout(() => { if (running && running === was && running.done) running.done(); }, 4000); // in case its exit was never seen
  return { stopping: names.length, wasRunning: Boolean(was) };
}

// Closes the emulator the way its close button would (so it saves), then forcibly.
function quit() {
  if (!running) return false;
  const { child } = running;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T'], { windowsHide: true }, () => {});
    setTimeout(() => { if (running && running.child === child) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); }, 8000);
  } else child.kill();
  return true;
}

function setRoot(root) {
  store.update('games', g => ({ ...(g || {}), root }));
  return scan();
}
function setMode(systemId, mode) {
  const sys = SYSTEMS.find(s => s.id === systemId);
  if (!sys || !sys.modes.includes(mode)) throw new Error('BAD_MODE');
  store.update('games', g => ({ ...(g || {}), modesRev: MODES_REV, modes: { ...savedModes(g || {}), [systemId]: mode } }));
  return scan();
}

// getter: Belvedere's window, which is made after this is set up.
function init(getter, send) { getWin = getter; notify = send; }
const status = () => ({ root: settings().root, running: running ? { system: running.system, title: running.title } : null });

module.exports = { SYSTEMS, init, list, scan, launch, stopAll, setLock, allowOnce, isLocked, quit, setRoot, setMode, status, fileFor, titleOf, details, media, searchFor, setMatch, rematch, matchAll };

'use strict';
// One small Windows helper for everything Belvedere needs from Windows itself:
//   - the Xbox controllers (XInput): which slots are in use and their batteries,
//     and, while a game runs, the buttons held (for the game menu);
//   - key presses for an emulator (save, load, pause, full screen);
//   - monitor brightness (DDC/CI), for blacking out the other screens;
//   - placing an emulator's window on Belvedere's screen for the whole game.
// It is compiled once with the C# compiler that comes with Windows (.NET
// Framework), and runs as a single small process. Where that compiler isn't
// there, the same code runs inside PowerShell instead.
//
// Commands (one per line, on its standard input):
//   FAST 1 | FAST 0              report the buttons held ("B <mask>") every 25 ms, or stop
//   K 10,70                      press these keys together (hex virtual-key codes), then let go
//   DDC GET x y                  brightness of the monitor at a point: answers "DDC x y <value>"
//   DDC SET x y value
//   PLACE pid mode x y w h keys settle   place that process's window (keys: "-" for none)
//   PLACE STOP
// It reports "PADS <slots> <charge>" whenever the controllers change, and "W ..."
// lines about the window it places. It ends when its standard input closes.
const { app } = require('electron');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const log = require('./logger');

const SOURCE = String.raw`
using System; using System.Runtime.InteropServices; using System.Threading; using System.Diagnostics; using System.Text;
public static class BelvedereHelper {
  static readonly object outLock = new object();
  static void Say(string s) { lock (outLock) { try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { } } }

  // ---------- Controllers (XInput) ----------
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint Packet; public ushort Buttons; public byte LT, RT; public short LX, LY, RX, RY; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint Get14(uint i, out STATE s);
  [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] static extern uint Get910(uint i, out STATE s);
  [StructLayout(LayoutKind.Sequential)] public struct BATTERY { public byte Type; public byte Level; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetBatteryInformation")] static extern uint Battery14(uint i, byte devType, out BATTERY b);
  static bool oldXInput = false;
  static volatile bool fast = false;
  // -1: no controller in that slot; otherwise its buttons (the left stick counts as the D-pad).
  static int Read(uint i) {
    STATE s; uint r;
    try { r = oldXInput ? Get910(i, out s) : Get14(i, out s); }
    catch (DllNotFoundException) { oldXInput = true; try { r = Get910(i, out s); } catch { return -1; } }
    catch { return -1; }
    if (r != 0) return -1;
    int b = s.Buttons;
    if (s.LY > 16000) b |= 0x1; if (s.LY < -16000) b |= 0x2; if (s.LX < -16000) b |= 0x4; if (s.LX > 16000) b |= 0x8;
    return b;
  }
  // w: wired; 0-3: empty, low, medium, full; u: not known; -: no controller
  static string Charge(uint i) {
    if (oldXInput) return "u";
    BATTERY b;
    try { if (Battery14(i, 0, out b) != 0) return "u"; } catch { return "u"; }
    if (b.Type == 0) return "-";
    if (b.Type == 1) return "w";
    if (b.Type == 0xFF) return "u";
    return b.Level.ToString();
  }
  static void Pads() {
    string last = "", charge = "----"; int lastMask = -1, n = 0;
    Stopwatch clock = Stopwatch.StartNew(); long nextSlots = 0;
    while (true) {
      int[] st = new int[4];
      for (uint i = 0; i < 4; i++) st[i] = Read(i);
      if (fast) {
        int mask = 0; for (int i = 0; i < 4; i++) if (st[i] > 0) mask |= st[i];
        if (mask != lastMask) { Say("B " + mask); lastMask = mask; }
      } else lastMask = -1;
      if (clock.ElapsedMilliseconds >= nextSlots) {
        nextSlots = clock.ElapsedMilliseconds + 700;
        string slots = "";
        for (int i = 0; i < 4; i++) slots += st[i] >= 0 ? "1" : "0";
        // Batteries every few seconds, and as soon as a controller comes or goes.
        if (n++ % 8 == 0 || !last.StartsWith(slots)) { charge = ""; for (uint i = 0; i < 4; i++) charge += slots[(int)i] == '1' ? Charge(i) : "-"; }
        string now = slots + " " + charge;
        if (now != last) { Say("PADS " + now); last = now; }
      }
      Thread.Sleep(fast ? 25 : 700);
    }
  }

  // ---------- Keys ----------
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  // Pressed together (in order), then let go. With scan codes, which some emulators read.
  static void Press(string keys, bool scan, int gap) {
    byte[] vks = Array.ConvertAll(keys.Split(','), s => Convert.ToByte(s, 16));
    foreach (byte k in vks) { keybd_event(k, scan ? (byte)MapVirtualKey(k, 0) : (byte)0, 0, UIntPtr.Zero); Thread.Sleep(gap); }
    Thread.Sleep(gap * 2);
    for (int i = vks.Length - 1; i >= 0; i--) { keybd_event(vks[i], scan ? (byte)MapVirtualKey(vks[i], 0) : (byte)0, 2, UIntPtr.Zero); Thread.Sleep(gap); }
  }

  // ---------- Monitor brightness (DDC/CI) ----------
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PHYS { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string d; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT p, uint f);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr m, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr m, uint n, [Out] PHYS[] a);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint n, PHYS[] a);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out uint cur, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr h, byte code, uint v);
  static PHYS[] MonitorsAt(int x, int y) {
    POINT p; p.X = x; p.Y = y; IntPtr m = MonitorFromPoint(p, 0);
    uint n; if (m == IntPtr.Zero || !GetNumberOfPhysicalMonitorsFromHMONITOR(m, out n) || n == 0) return new PHYS[0];
    PHYS[] a = new PHYS[n]; if (!GetPhysicalMonitorsFromHMONITOR(m, n, a)) return new PHYS[0]; return a;
  }
  // Brightness (VCP 0x10) of the monitor at a point; -1 if it can't be read.
  static int GetBrightness(int x, int y) {
    PHYS[] a = MonitorsAt(x, y); int r = -1;
    foreach (PHYS p in a) { uint c, m; if (GetVCPFeatureAndVCPFeatureReply(p.h, 0x10, IntPtr.Zero, out c, out m)) { r = (int)c; break; } }
    if (a.Length > 0) DestroyPhysicalMonitors((uint)a.Length, a); return r;
  }
  static void SetBrightness(int x, int y, int v) {
    PHYS[] a = MonitorsAt(x, y);
    foreach (PHYS p in a) SetVCPFeature(p.h, 0x10, (uint)v);
    if (a.Length > 0) DestroyPhysicalMonitors((uint)a.Length, a);
  }

  // ---------- Windows ----------
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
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
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  // Physical pixels, whatever the screens' scaling.
  static void Aware() { try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch { } }

  // The process's largest visible top-level window.
  static IntPtr Find(uint pid) {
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
  static RECT Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
  // "title | class | left,top right,bottom", for Belvedere's log.
  static string Describe(IntPtr h) {
    StringBuilder t = new StringBuilder(200), c = new StringBuilder(200);
    GetWindowText(h, t, 200); GetClassName(h, c, 200); RECT r = Rect(h);
    return t + " | " + c + " | " + r.Left + "," + r.Top + " " + r.Right + "," + r.Bottom;
  }
  static bool Covers(IntPtr h, int x, int y, int w, int hh) { RECT r = Rect(h); return r.Left <= x && r.Top <= y && r.Right >= x + w && r.Bottom >= y + hh; }
  // A status bar along the bottom (Project64's) is kept just below the screen:
  // the game is drawn above it.
  static int StatusBarHeight(IntPtr h) {
    IntPtr sb = FindWindowEx(h, IntPtr.Zero, "msctls_statusbar32", null);
    if (sb == IntPtr.Zero || !IsWindowVisible(sb)) return 0;
    RECT r = Rect(sb); return r.Bottom - r.Top;
  }
  // Frame and menu bar off, over the screen. Only what isn't right yet is changed:
  // redoing it every time upsets some emulators.
  static void Borderless(IntPtr h, int x, int y, int w, int hh) {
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
  // An ordinary window, frame kept, sized so its inside exactly covers the screen.
  static void Fill(IntPtr h, int x, int y, int w, int hh) {
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    RECT wr = Rect(h), cr; GetClientRect(h, out cr);
    POINT p = new POINT(); ClientToScreen(h, ref p);
    if (p.X == x && p.Y == y && cr.Right == w && cr.Bottom == hh) return;
    int l = p.X - wr.Left, t = p.Y - wr.Top, r = wr.Right - (p.X + cr.Right), b = wr.Bottom - (p.Y + cr.Bottom);
    SetWindowPos(h, IntPtr.Zero, x - l, y - t, w + l + r, hh + t + b, 0x0004 | 0x0040);
  }
  // Above the taskbar and Belvedere's own (full-screen) window.
  static void Topmost(IntPtr h) {
    if (((long)GetLong(h, -20) & 0x8L) != 0) return;
    SetWindowPos(h, (IntPtr)(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }
  static void Center(IntPtr h, int x, int y, int w, int hh) {
    ShowWindow(h, 9);
    RECT r = Rect(h); int ww = Math.Min(r.Right - r.Left, w), wh = Math.Min(r.Bottom - r.Top, hh);
    SetWindowPos(h, IntPtr.Zero, x + (w - ww) / 2, y + (hh - wh) / 2, ww, wh, 0x0040 | 0x0004);
  }
  static void Move(IntPtr h, int x, int y, int w, int hh) { SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0004 | 0x0040); }
  // Full screen on whichever screen it is on.
  static bool FullOnOwnScreen(IntPtr h) {
    MONITORINFO mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    RECT r = Rect(h); RECT m = mi.rcMonitor;
    return r.Left <= m.Left && r.Top <= m.Top && r.Right >= m.Right && r.Bottom >= m.Bottom;
  }
  static bool IsFront(IntPtr h) { return GetForegroundWindow() == h; }
  // Makes the emulator the active window, so it gets the keyboard and doesn't
  // pause itself (Project64 pauses when it isn't active). Windows lets a helper
  // do this only while joined to the active window's input.
  static void Front(IntPtr h) {
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return;
    uint pid; uint fgThread = GetWindowThreadProcessId(fg, out pid), me = GetCurrentThreadId();
    bool joined = fg != IntPtr.Zero && fgThread != me && AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h); SetForegroundWindow(h);
    if (joined) AttachThreadInput(me, fgThread, false);
  }
  // Minimized, or its middle off Belvedere's screen (Dolphin can open its game
  // window where it last was, even off every screen).
  static bool Lost(IntPtr h, int x, int y, int w, int hh) {
    if (IsIconic(h)) return true;
    RECT r = Rect(h); int cx = (r.Left + r.Right) / 2, cy = (r.Top + r.Bottom) / 2;
    return cx < x || cy < y || cx >= x + w || cy >= y + hh;
  }
  // Brought back onto Belvedere's screen: full screen size stays full screen there.
  static void Bring(IntPtr h, int x, int y, int w, int hh) {
    if (IsIconic(h)) ShowWindow(h, 9);
    RECT r = Rect(h);
    if (r.Right - r.Left >= w && r.Bottom - r.Top >= hh) Move(h, x, y, w, hh); else Center(h, x, y, w, hh);
  }

  // ---------- Placing an emulator's window ----------
  // Modes: borderless (frame and menu off, over the screen), fill (frame kept,
  // its inside over the screen), native (the emulator's own full screen, by its
  // hotkey, on this screen), move (started full screen on the main screen by its
  // own option: moved onto this screen). In every mode the window is kept above
  // Belvedere and on its screen for the rest of the game.
  static volatile int placeGen = 0;
  sealed class Placement {
    public int Gen; public uint Pid; public string Mode, Keys; public int X, Y, W, H, Settle;
    Process proc; IntPtr h = IntPtr.Zero;
    bool Alive() {
      if (Gen != placeGen) return false;
      try { if (proc == null) proc = Process.GetProcessById((int)Pid); return !proc.HasExited; } catch { return false; }
    }
    void Refind() { IntPtr n = Find(Pid); if (n != IntPtr.Zero) h = n; }
    void Pause(int i) { Thread.Sleep(i < 40 ? 400 : 1000); }
    void Raise(int i) { Topmost(h); if (i < 15 && !IsFront(h)) Front(h); }
    // Kept above Belvedere, and on its screen, for the rest of the game; brought
    // to the front for the first several seconds.
    void KeepUp() {
      int lost = 0;
      for (int i = 0; Alive(); i++) {
        Refind();
        if (h != IntPtr.Zero && Lost(h, X, Y, W, H)) lost++; else lost = 0;
        if (lost >= 2) { Say("W OFFSCREEN " + Describe(h)); Bring(h, X, Y, W, H); Front(h); lost = 0; }
        if (h != IntPtr.Zero) Raise(i);
        Pause(i);
      }
    }
    public void Run() { try { Place(); } catch (Exception e) { Say("W ERROR " + e.Message); } }
    void Place() {
      Aware();
      for (int i = 0; i < 150 && h == IntPtr.Zero && Gen == placeGen; i++) { Thread.Sleep(200); h = Find(Pid); }
      if (h == IntPtr.Zero) { if (Gen == placeGen) Say("W NOWINDOW"); return; }
      Say("W FOUND " + Describe(h));
      Thread.Sleep(Settle);
      if (!Alive()) return;
      Refind();
      Say("W PLACING " + Describe(h));
      bool keys = Keys != null && Keys != "-" && Keys.Length > 0;
      if (Mode == "borderless") {
        // Kept over the screen for the whole game: emulators resize their window
        // once the game has loaded, and some (Project64) put their menu bar back.
        for (int i = 0; Alive(); i++) { Refind(); if (h != IntPtr.Zero) { Borderless(h, X, Y, W, H); Raise(i); } Pause(i); }
      } else if (Mode == "fill") {
        // Moved onto the screen first (as if dragged), then sized; again until it
        // fits, since the frame changes size between screens with different scaling.
        Center(h, X, Y, W, H);
        Thread.Sleep(400);
        for (int i = 0; Alive(); i++) { Refind(); if (h != IntPtr.Zero) { Fill(h, X, Y, W, H); Raise(i); } Pause(i); }
      } else if (Mode == "native") {
        Front(h);
        if (Covers(h, X, Y, W, H)) { KeepUp(); return; } // already full screen on this screen
        // Keys with their scan codes: some emulators (Dolphin) read only those.
        // Full screen on the other screen (it remembered full screen): out of it first.
        if (keys && FullOnOwnScreen(h)) { Press(Keys, true, 30); Thread.Sleep(900); }
        Center(h, X, Y, W, H);
        Thread.Sleep(500);
        Front(h);
        Thread.Sleep(150);
        if (keys) Press(Keys, true, 30);
        Thread.Sleep(1500);
        // Not full screen yet: once more, then (if it still isn't) its window is
        // made frameless over the screen instead.
        Refind();
        if (keys && Alive() && !Covers(h, X, Y, W, H)) {
          Say("W NOT FULL SCREEN, again " + Describe(h));
          Front(h); Thread.Sleep(150); Press(Keys, true, 30); Thread.Sleep(1500); Refind();
        }
        if (Alive() && !Covers(h, X, Y, W, H)) {
          Say("W NOT FULL SCREEN, filling the screen " + Describe(h));
          for (int i = 0; Alive(); i++) { Refind(); if (h != IntPtr.Zero) { Borderless(h, X, Y, W, H); Raise(i); } Pause(i); }
          return;
        }
        KeepUp();
      } else if (Mode == "move") {
        for (int i = 0; i < 40 && !FullOnOwnScreen(h) && Alive(); i++) { Thread.Sleep(300); Refind(); }
        Thread.Sleep(500);
        for (int i = 0; i < 10 && Alive(); i++) {
          Refind();
          if (Covers(h, X, Y, W, H)) break;
          Move(h, X, Y, W, H);
          Thread.Sleep(700);
        }
        Front(h);
        KeepUp();
      } else {
        Front(h);
        KeepUp();
      }
    }
  }

  // ---------- Commands ----------
  public static void Run() {
    Aware();
    Thread pads = new Thread(Pads); pads.IsBackground = true; pads.Start();
    while (true) {
      string line; try { line = Console.In.ReadLine(); } catch { break; }
      if (line == null) break;
      string[] p = line.Trim().Split(' ');
      try {
        if (p[0] == "FAST") fast = p.Length > 1 && p[1] == "1";
        else if (p[0] == "K" && p.Length > 1) Press(p[1], true, 40);
        else if (p[0] == "DDC" && p.Length >= 4 && p[1] == "GET") Say("DDC " + p[2] + " " + p[3] + " " + GetBrightness(int.Parse(p[2]), int.Parse(p[3])));
        else if (p[0] == "DDC" && p.Length >= 5 && p[1] == "SET") SetBrightness(int.Parse(p[2]), int.Parse(p[3]), int.Parse(p[4]));
        else if (p[0] == "PLACE" && p.Length == 2 && p[1] == "STOP") placeGen++;
        else if (p[0] == "PLACE" && p.Length >= 9) {
          Placement pl = new Placement();
          pl.Gen = ++placeGen; pl.Pid = uint.Parse(p[1]); pl.Mode = p[2];
          pl.X = int.Parse(p[3]); pl.Y = int.Parse(p[4]); pl.W = int.Parse(p[5]); pl.H = int.Parse(p[6]); pl.Keys = p[7]; pl.Settle = int.Parse(p[8]);
          Thread t = new Thread(pl.Run); t.IsBackground = true; t.Start();
        }
      } catch (Exception e) { Say("ERR " + e.Message); }
    }
    Environment.Exit(0);
  }
}
public static class Program { public static void Main() { BelvedereHelper.Run(); } }
`;

let proc = null;
let starting = null;
let queue = [];
let fastOn = false;
let quitting = false;
let restarts = 0;
const listeners = new Set();

const hash = crypto.createHash('sha256').update(SOURCE).digest('hex').slice(0, 12);
const dir = () => path.join(app.getPath('userData'), 'helper');

// The C# compiler that comes with Windows (.NET Framework 4).
function compiler() {
  const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  return ['Framework64', 'Framework'].map(f => path.join(win, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find(f => fs.existsSync(f)) || null;
}

// The helper, compiled once per version of its code; older copies are removed.
async function build() {
  const out = path.join(dir(), `belvedere-helper-${hash}.exe`);
  if (fs.existsSync(out)) return out;
  const csc = compiler();
  if (!csc) return null;
  await fs.promises.mkdir(dir(), { recursive: true });
  const src = path.join(dir(), `belvedere-helper-${hash}.cs`);
  await fs.promises.writeFile(src, SOURCE);
  const ok = await new Promise(resolve => execFile(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${out}`, src], { windowsHide: true, timeout: 60000 }, (err, stdout) => {
    if (err) log.warn(`helper: not compiled (${(stdout || err.message).toString().trim().slice(0, 300)})`);
    resolve(!err);
  }));
  fs.promises.rm(src, { force: true }).catch(() => {});
  if (!ok || !fs.existsSync(out)) return null;
  for (const f of await fs.promises.readdir(dir()).catch(() => [])) if (/^belvedere-helper-.*\.exe$/.test(f) && !out.endsWith(f)) fs.promises.rm(path.join(dir(), f), { force: true }).catch(() => {});
  return out;
}

// The same code inside PowerShell, where it can't be compiled.
function powershellArgs() {
  const script = path.join(app.getPath('userData'), 'belvedere-helper.ps1');
  fs.writeFileSync(script, `$ErrorActionPreference = 'SilentlyContinue'\nAdd-Type -TypeDefinition @'\n${SOURCE}\n'@\n[BelvedereHelper]::Run()\n`);
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script]];
}

function attach(p) {
  proc = p;
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line) for (const fn of listeners) { try { fn(line); } catch (e) { log.warn(`helper: ${e.message}`); } }
    }
  });
  const gone = () => {
    if (proc !== p) return;
    proc = null;
    // Started again if it stops on its own (a few times at most).
    if (!quitting && restarts++ < 5) setTimeout(() => ensure(), 3000);
  };
  p.once('exit', gone); p.once('error', gone);
  p.stdin.on('error', () => {});
  if (fastOn) p.stdin.write('FAST 1\n');
  for (const line of queue.splice(0)) p.stdin.write(`${line}\n`);
}

// Scripts earlier versions of Belvedere ran in PowerShell.
const OLD_SCRIPTS = ['games-window.ps1', 'games-pad.ps1', 'games-pads.ps1', 'screen-brightness.ps1'];

function ensure() {
  if (process.platform !== 'win32' || quitting) return null;
  if (proc || starting) return starting;
  starting = (async () => {
    for (const f of OLD_SCRIPTS) fs.promises.rm(path.join(app.getPath('userData'), f), { force: true }).catch(() => {});
    let exe = null;
    try { exe = await build(); } catch (e) { log.warn(`helper: ${e.message}`); }
    try {
      const [cmd, args] = exe ? [exe, []] : powershellArgs();
      if (!exe) log.info('helper: running in PowerShell (no C# compiler)');
      attach(spawn(cmd, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }));
    } catch (e) { log.warn(`helper: not started: ${e.message}`); }
  })().finally(() => { starting = null; });
  return starting;
}

// Sends a command (queued until the helper is up).
function send(line) {
  if (process.platform !== 'win32') return false;
  if (proc && proc.stdin.writable) proc.stdin.write(`${line}\n`);
  else { queue.push(line); if (queue.length > 50) queue.shift(); ensure(); }
  return true;
}

// Every line the helper reports; returns a function that stops listening.
function onLine(fn) { listeners.add(fn); ensure(); return () => listeners.delete(fn); }

function setFast(on) { fastOn = Boolean(on); send(`FAST ${fastOn ? 1 : 0}`); }

// On quit: after the other quit handlers (the screen cover puts the monitors'
// brightness back through it). It ends once it has read what was sent.
function stop() {
  setImmediate(() => { quitting = true; if (proc) { try { proc.stdin.end(); } catch { /* gone */ } } });
}
app.on('before-quit', stop);

module.exports = { send, onLine, setFast, ensure, SOURCE };

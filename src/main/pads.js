'use strict';
// Which of the four Xbox controller slots are in use (Player 1 to 4: the lit
// quarter of each controller's Xbox button), read from Windows' Xbox controller
// interface (XInput) while the Games tab is open. A small helper reports the
// slots whenever they change.
const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const log = require('./logger');

const PADS_PS1 = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class BelvederePads {
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint Packet; public ushort Buttons; public byte LT, RT; public short LX, LY, RX, RY; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetState")] static extern uint Get14(uint i, out STATE s);
  [DllImport("xinput9_1_0.dll", EntryPoint = "XInputGetState")] static extern uint Get910(uint i, out STATE s);
  [StructLayout(LayoutKind.Sequential)] public struct BATTERY { public byte Type; public byte Level; }
  [DllImport("xinput1_4.dll", EntryPoint = "XInputGetBatteryInformation")] static extern uint Battery14(uint i, byte devType, out BATTERY b);
  // w: wired; 0-3: empty, low, medium, full; u: not known; -: no controller
  static string Charge(uint i) {
    if (old) return "u";
    BATTERY b;
    try { if (Battery14(i, 0, out b) != 0) return "u"; } catch { return "u"; }
    if (b.Type == 0) return "-";
    if (b.Type == 1) return "w";
    if (b.Type == 0xFF) return "u";
    return b.Level.ToString();
  }
  static bool old = false;
  static bool On(uint i) {
    STATE s;
    try { return (old ? Get910(i, out s) : Get14(i, out s)) == 0; }
    catch (DllNotFoundException) { old = true; return Get910(i, out s) == 0; }
  }
  public static void Watch() {
    string last = "", charge = "----"; int n = 0;
    while (true) {
      string slots = "";
      for (uint i = 0; i < 4; i++) slots += On(i) ? "1" : "0";
      // Battery every few seconds, and as soon as a controller comes or goes.
      if (n++ % 8 == 0 || !last.StartsWith(slots)) { charge = ""; for (uint i = 0; i < 4; i++) charge += slots[(int)i] == '1' ? Charge(i) : "-"; }
      string now = slots + " " + charge;
      if (now != last) { Console.WriteLine("PADS " + now); Console.Out.Flush(); last = now; }
      Thread.Sleep(700);
    }
  }
}
"@
[BelvederePads]::Watch()
`;

let helper = null;
let slots = [false, false, false, false];
const BATTERY = c => ({ w: 'wired', u: null, '-': null, 0: 'empty', 1: 'low', 2: 'medium', 3: 'full' })[c];
let battery = [null, null, null, null]; // per slot: full, medium, low, empty, wired or null
let send = () => {};
let users = 0;

function start() {
  if (process.platform !== 'win32' || helper) return;
  const script = path.join(app.getPath('userData'), 'games-pads.ps1');
  try { fs.writeFileSync(script, PADS_PS1); } catch (e) { log.warn(`pads: helper not written: ${e.message}`); return; }
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  helper = p;
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = /PADS ([01]{4})(?: ([-wu0-3]{4}))?/.exec(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m) { slots = [...m[1]].map(c => c === '1'); battery = [...(m[2] || '----')].map(BATTERY); send({ slots, battery, source: 'xinput' }); warnLow(); }
    }
  });
  const gone = () => { if (helper === p) helper = null; };
  p.once('exit', gone); p.once('error', gone);
}
function stop() { if (helper) { try { helper.kill(); } catch { /* gone */ } helper = null; } }

// A controller down to its last bar: a notice every 10 minutes, for 5 seconds.
const WARN_EVERY = 10 * 60 * 1000;
const warned = [0, 0, 0, 0];
function warnLow() {
  const now = Date.now();
  battery.forEach((b, i) => {
    if (b !== 'empty') { if (!slots[i]) warned[i] = 0; return; }
    if (now - warned[i] < WARN_EVERY) return;
    warned[i] = now;
    require('./notice').show(`Player ${i + 1}: battery low`, 'Charge or change its batteries soon.');
  });
}
// Checked each minute too, as the battery reading may not change for a long time.
setInterval(() => { if (helper) warnLow(); }, 60 * 1000).unref();

// The Games tab opens (true) or closes (false). The helper runs all the time on
// Windows (for the low battery notice); this only reports the slots.
function watch(on) {
  users = Math.max(0, users + (on ? 1 : -1));
  start();
  return { slots, battery, source: process.platform === 'win32' ? 'xinput' : 'none' };
}

function init(sender) { send = sender; app.on('before-quit', stop); start(); }

module.exports = { init, watch };

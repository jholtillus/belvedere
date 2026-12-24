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
  static bool old = false;
  static bool On(uint i) {
    STATE s;
    try { return (old ? Get910(i, out s) : Get14(i, out s)) == 0; }
    catch (DllNotFoundException) { old = true; return Get910(i, out s) == 0; }
  }
  public static void Watch() {
    string last = "";
    while (true) {
      string now = "";
      for (uint i = 0; i < 4; i++) now += On(i) ? "1" : "0";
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
      const m = /PADS ([01]{4})/.exec(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m) { slots = [...m[1]].map(c => c === '1'); send({ slots, source: 'xinput' }); }
    }
  });
  const gone = () => { if (helper === p) helper = null; };
  p.once('exit', gone); p.once('error', gone);
}
function stop() { if (helper) { try { helper.kill(); } catch { /* gone */ } helper = null; } }

// The Games tab opens (true) or closes (false).
function watch(on) {
  users = Math.max(0, users + (on ? 1 : -1));
  if (users > 0) start(); else stop();
  return { slots, source: process.platform === 'win32' ? 'xinput' : 'none' };
}

function init(sender) { send = sender; app.on('before-quit', stop); }

module.exports = { init, watch };

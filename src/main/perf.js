'use strict';
// Performance notes for the log, kept light: one summary line every 10 minutes
// and a warning only when something is clearly wrong. Nothing here polls
// faster than the summary itself, except Node's own event-loop delay monitor,
// which runs inside the runtime and costs next to nothing.
//
// The summary (log lines starting "perf:"):
//   cpu      Belvedere's CPU use over the last 10 minutes, all processes, then by kind
//            (main, screens: Belvedere's own window, each open service by site, gpu, other)
//   mem      memory in use (working set), the same way
//   loop     how late the main process answered (99th percentile and worst, ms):
//            high values mean the whole app felt slow
//   ipc      calls from the screens that took over 0.75 s (count, slowest)
//   screen   from Belvedere's window: long tasks (busy over 50 ms), JS memory
//   system   free memory of the PC
const os = require('os');
const { app, webContents } = require('electron');
const { monitorEventLoopDelay } = require('perf_hooks');
const log = require('./logger');

const EVERY = 10 * 60 * 1000;
const loop = monitorEventLoopDelay({ resolution: 20 });
const slow = new Map(); // channel -> { n, max }
let screen = null;      // the latest report from Belvedere's window
let timer = null;
const started = Date.now();

const mb = kb => Math.round(kb / 1024);
const secs = ms => (ms / 1000).toFixed(1);

// The site each renderer process shows, so its CPU and memory can be named.
function labels() {
  const byPid = new Map();
  for (const wc of webContents.getAllWebContents()) {
    try {
      if (wc.isDestroyed()) continue;
      const pid = wc.getOSProcessId();
      const url = wc.getURL();
      const name = url.startsWith('file:') || url.startsWith('app:') || url.includes('localhost') ? 'belvedere' : (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'page'; } })();
      if (!byPid.has(pid)) byPid.set(pid, name);
    } catch { /* closing */ }
  }
  return byPid;
}

function summary() {
  try {
    const names = labels();
    const groups = new Map();
    let cpu = 0, mem = 0;
    for (const m of app.getAppMetrics()) {
      const kind = m.type === 'Browser' ? 'main' : m.type === 'GPU' ? 'gpu' : m.type === 'Tab' ? (names.get(m.pid) || 'page') : 'other';
      const g = groups.get(kind) || { cpu: 0, mem: 0 };
      g.cpu += m.cpu.percentCPUUsage || 0;
      g.mem += (m.memory && m.memory.workingSetSize) || 0;
      groups.set(kind, g);
      cpu += m.cpu.percentCPUUsage || 0;
      mem += (m.memory && m.memory.workingSetSize) || 0;
    }
    const parts = [...groups].sort((a, b) => b[1].mem - a[1].mem);
    const cores = os.cpus().length || 1;
    const p99 = loop.percentile(99) / 1e6, worst = loop.max / 1e6;
    loop.reset();
    const slowText = slow.size ? [...slow].sort((a, b) => b[1].max - a[1].max).slice(0, 3).map(([c, s]) => `${c} ×${s.n} (worst ${secs(s.max)} s)`).join(', ') : 'none';
    slow.clear();
    const scr = screen ? `long tasks ${screen.longTasks} (${secs(screen.longMs)} s busy, worst ${Math.round(screen.worst)} ms), JS memory ${screen.heapMb} MB` : 'no report';
    screen = null;
    // CPU as a share of the whole PC (all cores), which is what Task Manager shows.
    log.info(`perf: up ${Math.round((Date.now() - started) / 60000)} min; cpu ${(cpu / cores).toFixed(1)}% (${parts.map(([k, g]) => `${k} ${(g.cpu / cores).toFixed(1)}`).join(', ')}); `
      + `mem ${mb(mem)} MB (${parts.map(([k, g]) => `${k} ${mb(g.mem)}`).join(', ')}); loop p99 ${Math.round(p99)} ms, worst ${Math.round(worst)} ms; `
      + `slow calls: ${slowText}; screen: ${scr}; system free ${Math.round(os.freemem() / 1048576)} of ${Math.round(os.totalmem() / 1048576)} MB`);
    if (cpu / cores > 25) log.warn(`perf: Belvedere used ${(cpu / cores).toFixed(0)}% of the CPU over the last 10 minutes`);
    if (worst > 2000) log.warn(`perf: the main process stopped answering for ${secs(worst)} s at least once`);
  } catch (e) { log.warn(`perf: ${e.message}`); }
}

function start() {
  if (timer) return;
  loop.enable();
  app.getAppMetrics(); // starts the CPU measurement window
  timer = setInterval(summary, EVERY);
  timer.unref();
}

// An IPC call's duration (main.js wraps every handler).
function call(channel, ms) {
  if (ms < 750) return;
  const s = slow.get(channel) || { n: 0, max: 0 };
  s.n++; s.max = Math.max(s.max, ms);
  slow.set(channel, s);
  if (ms > 5000) log.warn(`perf: ${channel} took ${secs(ms)} s`);
}

// A startup moment, timed from the start of Belvedere's process.
const mark = what => log.info(`perf: ${what} ${(process.uptime()).toFixed(1)} s after start`);

// From Belvedere's window: startup moments, and its long-task totals.
function fromScreen(report) {
  if (!report || typeof report !== 'object') return;
  if (report.mark) { mark(String(report.mark).slice(0, 60)); return; }
  screen = {
    longTasks: Number(report.longTasks) || 0, longMs: Number(report.longMs) || 0,
    worst: Number(report.worst) || 0, heapMb: Number(report.heapMb) || 0
  };
}

module.exports = { start, call, fromScreen, summary, mark };

// Belvedere's window reports to the performance notes in the log (main/perf.js):
// long tasks (the screen busy for over 50 ms at a time, felt as stutter), its
// JavaScript memory every 10 minutes, and when the first screens were ready.
// The browser counts long tasks itself; this only adds them up.
import { api } from './bridge.js';

const EVERY = 10 * 60 * 1000;
let longTasks = 0, longMs = 0, worst = 0;

export function start() {
  if (!api.app || !api.app.perf) return;
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) { longTasks++; longMs += e.duration; worst = Math.max(worst, e.duration); }
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* not supported */ }
  setInterval(() => {
    const heapMb = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0;
    api.app.perf({ longTasks, longMs, worst, heapMb });
    longTasks = 0; longMs = 0; worst = 0;
  }, EVERY);
  // The first time each of these screens has drawn.
  const first = new Set(['profiles', 'home']);
  window.addEventListener('route-shown', e => {
    if (!first.delete(e.detail)) return;
    api.app.perf({ mark: `${e.detail === 'home' ? 'home page' : 'profile choice'} ready` });
  });
}

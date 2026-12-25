'use strict';
// Which of the four Xbox controller slots are in use (Player 1 to 4: the lit
// quarter of each controller's Xbox button), read from Windows' Xbox controller
// interface (XInput) by Belvedere's Windows helper (winhelper.js), which reports
// them whenever they change.
const helper = require('./winhelper');

let slots = [false, false, false, false];
const BATTERY = c => ({ w: 'wired', u: null, '-': null, 0: 'empty', 1: 'low', 2: 'medium', 3: 'full' })[c];
let battery = [null, null, null, null]; // per slot: full, medium, low, empty, wired or null
let send = () => {};
let started = false;

function start() {
  if (process.platform !== 'win32' || started) return;
  started = true;
  helper.onLine(line => {
    const m = /^PADS ([01]{4})(?: ([-wu0-3]{4}))?/.exec(line);
    if (m) { slots = [...m[1]].map(c => c === '1'); battery = [...(m[2] || '----')].map(BATTERY); send({ slots, battery, source: 'xinput' }); warnLow(); }
  });
}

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
setInterval(() => { if (started) warnLow(); }, 60 * 1000).unref();

// The Games tab opens: the slots as they are now (changes follow as they come).
// The helper runs all the time on Windows, for the low battery notice.
function watch() {
  start();
  return { slots, battery, source: process.platform === 'win32' ? 'xinput' : 'none' };
}

function init(sender) { send = sender; start(); }

module.exports = { init, watch };

// Shared overlays: toasts, modals, confirm dialogs and the PIN pad.
import { h, btn } from './dom.js';
import { icon } from './icons.js';
import * as focus from './focus.js';
import * as input from './input.js';

let toastHost = null;
export function toast(message, { error = false, ms = 2800 } = {}) {
  if (!toastHost) { toastHost = h('div.toasts'); document.body.append(toastHost); }
  const t = h('div.toast', { class: error ? 'error' : '' }, message);
  toastHost.append(t);
  setTimeout(() => t.remove(), ms);
}

// Opens content inside a focus-trapping overlay. Back closes it.
export function openOverlay(content, { drawer = false, onClose } = {}) {
  const previous = focus.current();
  const overlay = h('div.overlay', { class: drawer ? 'drawer-overlay' : '', 'data-nav-scope': '' }, content);
  const close = () => {
    overlay.remove(); release();
    onClose && onClose();
    if (previous && previous.isConnected) focus.focus(previous, { scroll: false });
  };
  const release = input.pushHandler(action => {
    if (!overlay.isConnected) return false;
    if (action === 'back' || action === 'home') { close(); return true; }
    return false;
  });
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  requestAnimationFrame(() => focus.focusFirst(overlay));
  return { close, el: overlay };
}

// A dialog with several answers. options: [{ label, value, cls }]; resolves to the chosen value, or null.
export function choose({ title, message, options }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); ov.close(); } };
    const ov = openOverlay(h('div.modal',
      h('h3', title), h('p', message),
      h('div.btn-row', options.map((o, i) => btn(o.label, { cls: o.cls || 'ghost', onClick: () => finish(o.value), attrs: i === options.length - 1 ? { 'data-nav-autofocus': '' } : {} })))
    ), { onClose: () => finish(null) });
  });
}

export function confirm({ title, message, okLabel = 'Confirm', cancelLabel = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); ov.close(); } };
    const ov = openOverlay(h('div.modal',
      h('h3', title), h('p', message),
      h('div.btn-row',
        btn(cancelLabel, { cls: 'ghost', onClick: () => finish(false) }),
        btn(okLabel, { cls: danger ? 'danger' : 'accent', onClick: () => finish(true), attrs: { 'data-nav-autofocus': '' } }))
    ), { onClose: () => finish(false) });
  });
}

// Resolves with the entered PIN after `verify(pin)` succeeds, or null if cancelled.
export function pinPrompt({ title = 'Enter PIN', message = '', length = 4, verify = async () => true } = {}) {
  return new Promise(resolve => {
    let pin = '';
    let settled = false;
    const dots = h('div.pin-dots', Array.from({ length }, () => h('span')));
    const note = h('p.pin-note', message || '\u00a0');
    const paint = () => [...dots.children].forEach((d, i) => d.classList.toggle('on', i < pin.length));
    const press = async d => {
      if (d === 'del') pin = pin.slice(0, -1);
      else if (d === 'clr') pin = '';
      else if (pin.length < length) pin += d;
      note.textContent = message || '\u00a0'; note.classList.remove('error'); dots.classList.remove('error'); paint();
      if (pin.length === length) {
        const ok = await verify(pin).catch(() => false);
        if (ok) { settled = true; ov.close(); resolve(pin); }
        else { note.textContent = 'Incorrect PIN. Try again.'; note.classList.add('error'); dots.classList.add('error'); pin = ''; paint(); }
      }
    };
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clr', '0', 'del'].map(k =>
      h('button.btn', { 'data-nav': '', type: 'button', 'data-nav-autofocus': k === '5' ? '' : null, 'aria-label': k === 'del' ? 'Delete' : k === 'clr' ? 'Clear' : k, on: { click: () => press(k) } },
        k === 'del' ? icon('backspace') : k === 'clr' ? icon('x') : k));
    // Digits type; Backspace and Delete remove the last digit (they never close the pad).
    const onKey = e => {
      if (/^\d$/.test(e.key)) { e.stopPropagation(); press(e.key); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); press('del'); }
    };
    window.addEventListener('keydown', onKey, true);
    const ov = openOverlay(h('div.modal', { 'data-pin-pad': '', style: { width: 'min(26rem, calc(100vw - 4rem))', textAlign: 'center' } },
      h('h3', title), note, dots, h('div.pin-pad', keys)
    ), { onClose: () => { window.removeEventListener('keydown', onKey, true); if (!settled) resolve(null); } });
  });
}

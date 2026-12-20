// On-screen keyboard for remote-only text entry.
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function keyboard(onKey) {
  const keys = 'abcdefghijklmnopqrstuvwxyz1234567890'.split('');
  const k = (label, value, cls = '', content) => h('button.btn', { 'data-nav': '', type: 'button', class: cls, 'aria-label': label, on: { click: () => onKey(value) } }, content || label);
  return h('div.osk', { 'data-nav-group': '' },
    keys.map(c => k(c.toUpperCase(), c)),
    k('Space', ' ', 'wide-3', 'Space'),
    k('Delete', 'del', 'wide-2', icon('backspace')),
    k('Clear', 'clr', '', icon('x')));
}

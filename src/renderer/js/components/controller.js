// Controller choice (Bluetooth remote or Xbox controller), shared by the setup guide and Settings → Remote.
import { h } from '../core/dom.js';
import { icon } from '../core/icons.js';

export const DEVICES = [
  ['remote', 'Bluetooth remote', 'remote', 'A TV-style remote paired with Windows.'],
  ['xbox', 'Xbox controller', 'gamepad', 'Wireless adapter, Bluetooth or USB cable.']
];

export function deviceChoice(value, onPick) {
  const wrap = h('div.device-choice', { 'data-nav-group': '', role: 'radiogroup' });
  for (const [id, title, ic, sub] of DEVICES) {
    const card = h('button.device-card', { 'data-nav': '', type: 'button', role: 'radio', 'aria-checked': String(id === value), class: id === value ? 'is-on' : '' },
      icon(ic), h('span.device-text', h('strong', title), h('span', sub)), h('span.device-check', icon('check')));
    card.addEventListener('click', () => {
      for (const c of wrap.children) { const on = c === card; c.classList.toggle('is-on', on); c.setAttribute('aria-checked', String(on)); }
      onPick(id);
    });
    wrap.append(card);
  }
  return wrap;
}

export const PAIR_REMOTE = 'Put the remote in pairing mode, then in Windows open Settings → Bluetooth & devices → Add device → Bluetooth and select it. Most remotes work as a keyboard with no drivers.';
export const PAIR_XBOX = 'With the Xbox Wireless Adapter, press the adapter’s pair button, then hold the pair button on top of the controller until the Xbox button flashes quickly; it turns solid when connected. A USB cable also works.';

const XBOX_APP = [['D-pad or left stick', 'Move'], ['A', 'Select'], ['B', 'Back'], ['X', 'Play / pause'], ['Y', 'Hide title'], ['RB', 'Save to My List'], ['Menu', 'Filters'], ['View', 'Home']];
const XBOX_SERVICE = [['Left stick', 'Move the pointer'], ['A', 'Click (OK when the pointer is hidden)'], ['Right stick', 'Scroll'], ['D-pad', 'Arrow keys'],
  ['LB / RB', 'Previous / next control'], ['X', 'Play / pause'], ['Y', 'Full screen'], ['B', 'Back to the title, then to Belvedere'], ['Menu (Start)', 'Play / pause'], ['View', 'Close the service']];

const table = rows => h('div.button-table', rows.map(([b, a]) => h('div.button-row', h('kbd', b), h('span', a))));

export function xboxLayout() {
  return h('div.button-columns',
    h('div', h('div.section-label', 'In Belvedere'), table(XBOX_APP)),
    h('div', h('div.section-label', 'In streaming services'), table(XBOX_SERVICE)));
}

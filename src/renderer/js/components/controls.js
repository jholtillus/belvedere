import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';

export function toggle(on, onChange, label) {
  const el = h('button.toggle', { 'data-nav': '', type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label, class: on ? 'is-on' : '' });
  el.addEventListener('click', () => { on = !on; el.classList.toggle('is-on', on); el.setAttribute('aria-checked', String(on)); onChange(on); });
  return el;
}

export function segmented(options, value, onChange) {
  const wrap = h('div.segmented', { role: 'tablist', 'data-nav-group': '' });
  for (const [val, label] of options) {
    const b = h('button', { 'data-nav': '', type: 'button', class: val === value ? 'is-on' : '', on: { click: () => {
      for (const c of wrap.children) c.classList.toggle('is-on', c === b);
      onChange(val);
    } } }, label);
    wrap.append(b);
  }
  return wrap;
}

export function chip(label, on, onChange, { color } = {}) {
  const el = h('button.chip', { 'data-nav': '', type: 'button', class: on ? 'is-on' : '', 'aria-pressed': String(on) },
    color ? h('span.dot', { style: { background: color } }) : null, label);
  el.addEventListener('click', () => { on = !on; el.classList.toggle('is-on', on); el.setAttribute('aria-pressed', String(on)); onChange(on); });
  return el;
}

// Single-select chips
export function choice(options, value, onChange) {
  const set = h('div.chip-set', { 'data-nav-group': '' });
  for (const [val, label] of options) {
    const el = h('button.chip', { 'data-nav': '', type: 'button', class: val === value ? 'is-on' : '' }, label);
    el.addEventListener('click', () => { for (const c of set.children) c.classList.toggle('is-on', c === el); onChange(val); });
    set.append(el);
  }
  return set;
}

// Steps through a fixed list of values (keeps remote presses meaningful).
export function stepper({ values, value, format = v => v, onChange }) {
  let i = Math.max(0, values.indexOf(value));
  const display = h('span.value', format(values[i]));
  const move = d => { i = Math.max(0, Math.min(values.length - 1, i + d)); display.textContent = format(values[i]); onChange(values[i]); };
  return h('div.stepper', { 'data-nav-group': '' },
    btn('', { cls: 'icon sm', icon: icon('minus'), onClick: () => move(-1), attrs: { 'aria-label': 'Decrease' } }),
    display,
    btn('', { cls: 'icon sm', icon: icon('plus'), onClick: () => move(1), attrs: { 'aria-label': 'Increase' } }));
}

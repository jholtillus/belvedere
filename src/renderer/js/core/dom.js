// Minimal element builder: h('div.class#id', { attrs, on: { click } }, ...children)
export function h(tag, attrs, ...children) {
  if (attrs == null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) { children.unshift(attrs); attrs = {}; }
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i);
  const el = document.createElement(name || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) || []) {
    if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'class') el.className += ' ' + v;
    else if (k === 'style' && typeof v === 'object') { for (const [p, val] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val; } } // custom properties (--x) need setProperty
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function add(el, ...children) { append(el, children); return el; }
export function set(el, ...children) { clear(el); append(el, children); return el; }

export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }
export function mount(el, ...children) { clear(el); append(el, children); return el; }

// A focusable button with consistent remote navigation hooks.
export function btn(label, { cls = '', icon, onClick, attrs = {} } = {}) {
  return h('button.btn', { class: cls, 'data-nav': '', type: 'button', on: { click: onClick }, ...attrs }, icon || null, label ? h('span', label) : null);
}

export function fmtTime(sec) {
  if (!Number.isFinite(sec)) return '0:00';
  sec = Math.max(0, Math.floor(sec));
  const hrs = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (hrs ? `${hrs}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(s).padStart(2, '0')}`;
}

export function hueFor(text) {
  // Placeholder art stays within the palette: ochre, terracotta, oxblood,
  // olive and a few weathered blues and greens.
  const HUES = [8, 20, 32, 42, 52, 95, 160, 195, 215, 350];
  let n = 0; for (const ch of String(text)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[n % HUES.length];
}

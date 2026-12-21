import { h, hueFor } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { isAllowed, progressFor, serviceById, onShelf, inWatchlist } from '../core/state.js';

function placeholder(item) {
  const hue = hueFor(item.title);
  return h('div.card-placeholder', { style: { background: `linear-gradient(160deg, hsl(${hue} 26% 27%), hsl(${(hue + 14) % 360} 22% 12%))` } }, h('span', item.title.replace(/^(the|a|an)\s+/i, '').slice(0, 1).toUpperCase()));
}

// Local sidecar poster first, then TMDB artwork, then a generated placeholder.
export function posterSrc(item) {
  if (item.source === 'local') return item.poster ? `media://poster/${item.posterId || item.id}` : item.meta?.poster || null;
  return item.poster || null;
}

export function artwork(item) {
  const art = h('div.card-art');
  const src = posterSrc(item);
  if (src) {
    const img = h('img', { src, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.replaceWith(placeholder(item)), { once: true });
    art.append(img);
  } else art.append(placeholder(item));
  return art;
}

export function sourceLabel(item, { shelf = true } = {}) {
  if (item.source === 'local') return { name: 'Local file', color: 'var(--text-3)' };
  // A disc on the shelf comes before any streaming service (unless physical media is filtered out).
  const disc = shelf && onShelf(item);
  if (disc) return { name: disc.formats.join(' · ') || 'Disc', color: 'var(--accent)' };
  const s = item.service && serviceById(item.service);
  return s ? { name: s.name, color: s.color } : { name: item.type === 'tv' ? 'Series' : 'Movie', color: 'var(--text-3)' };
}

// A small gold banner on titles that are on My List.
export const listedMark = () => h('span.card-listed', { title: 'On My List', 'aria-hidden': 'true' });
export function markListed(item, on) {
  for (const c of document.querySelectorAll('.card')) {
    if (items.get(c)?.id !== item.id) continue;
    const art = c.querySelector('.card-art'), mark = art && art.querySelector('.card-listed');
    if (on && art && !mark) art.append(listedMark());
    if (!on && mark) mark.remove();
  }
}

// The title behind each card, for the Hide title button.
const items = new WeakMap();
export function registerCard(el, item) { items.set(el, item); return el; }
export function cardItem(el) { const c = el && el.closest && el.closest('.card'); return c ? items.get(c) || null : null; }

export function card(item, { onSelect, sub, shelf = true } = {}) {
  const allowed = isAllowed(item);
  const art = artwork(item);
  const prog = progressFor(item);
  if (prog && prog.watched) art.append(h('span.card-watched', { title: 'Watched' }, icon('check')));
  else if (prog && prog.duration) art.append(h('div.card-progress', h('span', { style: { width: `${Math.min(100, (prog.position / prog.duration) * 100)}%` } })));
  if (!allowed) art.append(h('div.card-lock', icon('lock')));
  if (inWatchlist(item)) art.append(listedMark());
  const src = sourceLabel(item, { shelf });
  const subline = sub || item.sub || [item.year || item.meta?.year, item.type === 'tv' && item.season ? `S${item.season} · E${item.episode}` : null].filter(Boolean).join(' · ');
  const el = h('button.card', { 'data-nav': '', type: 'button', 'aria-label': item.title, on: { click: () => onSelect && onSelect(item) } },
    art,
    h('div.card-meta',
      h('div.card-title', item.title),
      h('div.card-sub', h('span.dot', { style: { background: src.color } }), h('span', [src.name, subline].filter(Boolean).join(' · ')))
    ));
  items.set(el, item);
  if (!shelf) el.dataset.noShelf = '';
  return el;
}

// more: optional action for a "See more" tile at the end of the row.
export function row(title, items, { sub, onSelect, more } = {}) {
  if (!items.length) return null;
  const tail = more ? h('button.card.card-more', { 'data-nav': '', type: 'button', 'aria-label': `See more: ${title}`, on: { click: more } },
    h('div.card-art', h('div.card-more-body', icon('arrowRight'), h('span', 'See more')))) : null;
  return h('section.row',
    h('div.row-head', h('h3', title), sub ? h('span.sub', sub) : null),
    h('div.row-track', { 'data-nav-group': '' }, items.map(i => card(i, { onSelect })), tail));
}

export function grid(items, { onSelect } = {}) {
  return h('div.grid', { 'data-nav-group': '' }, items.map(i => card(i, { onSelect })));
}

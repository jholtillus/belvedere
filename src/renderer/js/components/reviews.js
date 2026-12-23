// Content reviews: Plugged In, Kids-In-Mind and Common Sense Media, shown in a
// panel inside Belvedere. The page itself is an embedded browser view placed
// by the main process over the panel's frame.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { openOverlay, toast } from '../core/ui.js';
import * as input from '../core/input.js';
import * as focus from '../core/focus.js';

export const REVIEW_SOURCES = [
  ['pluggedin', 'Plugged In'],
  ['kidsinmind', 'Kids-In-Mind'],
  ['commonsense', 'Common Sense Media']
];

// The row of "Check …" buttons for a title's details page.
export function reviewButtons(item) {
  return h('div.btn-row.review-row', { 'data-nav-group': '' },
    REVIEW_SOURCES.map(([id, name]) => btn(`Check ${name}`, { cls: 'sm', icon: icon('review'), onClick: () => openReviews(item, id) })));
}

export function openReviews(item, sourceId) {
  const year = item.year || item.meta?.year || null;
  const info = { title: item.title, year, type: item.type === 'tv' || item.episodes ? 'tv' : 'movie' };
  let current = sourceId;
  let shown = false;
  let closed = false;

  const note = h('span.review-note');
  const frame = h('div.review-frame', h('div.review-wait', h('div.spinner'), h('span', 'Finding the review…')));
  const tabs = h('div.segmented.review-tabs', { 'data-nav-group': '' }, REVIEW_SOURCES.map(([id, name]) =>
    h('button', { 'data-nav': '', type: 'button', 'data-source': id, class: id === current ? 'is-on' : '', on: { click: () => load(id) } }, name)));

  const sheet = h('div.review-sheet',
    h('header.review-head', { 'data-nav-group': '' },
      h('div.review-title', h('span.review-kicker', 'Content review'), h('h3', info.title, year ? h('span.review-year', ` (${year})`) : null)),
      tabs,
      h('div.btn-row',
        btn('Open in browser', { cls: 'ghost sm', icon: icon('external'), onClick: () => api.reviews.external() }),
        btn('Close', { cls: 'sm', icon: icon('x'), onClick: () => ov.close() }))),
    h('div.review-sub', note, h('span.review-hint', 'Press Down to scroll the page · Back to return here')),
    frame);

  const rect = () => { const r = frame.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const resize = new ResizeObserver(() => { if (shown) api.reviews.bounds(rect()); });

  async function load(id) {
    current = id;
    for (const b of tabs.children) b.classList.toggle('is-on', b.dataset.source === id);
    const name = REVIEW_SOURCES.find(s => s[0] === id)[1];
    note.textContent = `Looking up ${name}…`;
    try {
      const res = await api.reviews.lookup(id, info);
      if (closed || current !== id) return;
      note.textContent = res.exact ? `Showing the ${name} review.` : `${name} has no exact match; showing search results.`;
      if (isMock) {
        frame.replaceChildren(h('div.review-wait', h('span', 'Browser preview: the review page appears here in the app.'), h('code', res.url)));
        return;
      }
      frame.replaceChildren();
      await api.reviews.show(res.url, rect());
      shown = true;
    } catch {
      if (!closed) note.textContent = `Couldn’t reach ${name}. Check the internet connection.`;
    }
  }

  const stopEvents = api.reviews.onEvent(ev => {
    if (ev.type === 'close') ov.close();
    else if (ev.type === 'service') { ov.close(); import('../views/services.js').then(m => m.openService(ev.id, { url: ev.url })); }
    else if (ev.type === 'header') focus.focusFirst(tabs.querySelector('.is-on') ? tabs : sheet);
  });
  // Down from the header moves into the page; the page's Back comes back here.
  const release = input.pushHandler(action => {
    if (closed) return false;
    if (action === 'down' && shown && sheet.contains(document.activeElement)) { api.reviews.focus(); return true; }
    return false;
  });

  const ov = openOverlay(sheet, {
    onClose: () => {
      closed = true; resize.disconnect(); release(); stopEvents();
      api.reviews.hide().catch(() => {});
    }
  });
  ov.el.classList.add('review-overlay');
  resize.observe(frame);
  requestAnimationFrame(() => {
    const active = tabs.querySelector('.is-on');
    if (active) focus.focus(active, { scroll: false });
    load(current).catch(() => toast('Couldn’t open the review.', { error: true }));
  });
}

// Any web page in the same in-app panel (the title page's "All options": where
// to watch, rent or buy). Links to one of your streaming services open that
// service instead.
export function openPage({ url, title, kicker = 'Web page' }) {
  let shown = false, closed = false;
  const frame = h('div.review-frame', h('div.review-wait', h('div.spinner'), h('span', 'Loading…')));
  const sheet = h('div.review-sheet',
    h('header.review-head', { 'data-nav-group': '' },
      h('div.review-title', h('span.review-kicker', kicker), h('h3', title)),
      h('div.btn-row',
        btn('Open in browser', { cls: 'ghost sm', icon: icon('external'), onClick: () => api.reviews.external() }),
        btn('Close', { cls: 'sm', icon: icon('x'), attrs: { 'data-nav-autofocus': '' }, onClick: () => ov.close() }))),
    h('div.review-sub', h('span.review-note', ''), h('span.review-hint', 'Press Down to scroll the page · Back to return here')),
    frame);
  const rect = () => { const r = frame.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const resize = new ResizeObserver(() => { if (shown) api.reviews.bounds(rect()); });
  const stopEvents = api.reviews.onEvent(ev => {
    if (ev.type === 'close') ov.close();
    else if (ev.type === 'service') { ov.close(); import('../views/services.js').then(m => m.openService(ev.id, { url: ev.url })); }
    else if (ev.type === 'header') focus.focusFirst(sheet);
  });
  const release = input.pushHandler(action => {
    if (closed) return false;
    if (action === 'down' && shown && sheet.contains(document.activeElement)) { api.reviews.focus(); return true; }
    return false;
  });
  const ov = openOverlay(sheet, { onClose: () => { closed = true; resize.disconnect(); release(); stopEvents(); api.reviews.hide().catch(() => {}); } });
  ov.el.classList.add('review-overlay');
  resize.observe(frame);
  requestAnimationFrame(async () => {
    focus.focusFirst(sheet);
    if (isMock) { frame.replaceChildren(h('div.review-wait', h('span', 'Browser preview: the page appears here in the app.'), h('code', url))); return; }
    try { frame.replaceChildren(); await api.reviews.show(url, rect()); shown = true; }
    catch { if (!closed) toast('Couldn’t open the page.', { error: true }); }
  });
}

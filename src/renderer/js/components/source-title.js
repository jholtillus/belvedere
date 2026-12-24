// "Change source title": when Belvedere matched a title to the wrong film, show
// or game, search for the right one and choose it. Used on a title's page and on
// a game's page. Text can be typed, or entered with the on-screen keyboard.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { openOverlay, toast } from '../core/ui.js';
import { keyboard } from './keyboard.js';
import * as focus from '../core/focus.js';

// search(text) -> [{ key, title, year, sub, poster }]; pick(result) applies it.
export function openSourceTitle({ current, query, search, pick, extra = null }) {
  const field = h('input.input', { 'data-nav': '', value: query || '', spellcheck: false, placeholder: 'Title to search for', 'aria-label': 'Title to search for' });
  const results = h('div.source-results', { 'data-nav-group': '' });
  const status = h('p.source-status');
  let timer = null, seq = 0;

  const run = async () => {
    const text = field.value.trim();
    const mine = ++seq;
    if (!text) { results.replaceChildren(); status.textContent = 'Type a title to search.'; return; }
    status.textContent = 'Searching…';
    let list = [];
    try { list = await search(text); } catch (e) { if (mine === seq) status.textContent = e.message || 'The search didn’t work.'; return; }
    if (mine !== seq) return;
    status.textContent = list.length ? `${list.length} result${list.length === 1 ? '' : 's'}. Choose the right one.` : 'Nothing found. Try fewer words, or another spelling.';
    results.replaceChildren(...list.map(r => h('button.source-result', { 'data-nav': '', type: 'button', on: { click: () => choose(r) } },
      r.poster ? h('img', { src: r.poster, alt: '', loading: 'lazy' }) : h('span.source-noart', icon('search')),
      h('span.source-text', h('strong', r.title), h('span', [r.year, r.sub].filter(Boolean).join(' · '))))));
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 450); };
  field.addEventListener('input', later);
  field.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });

  const onKey = v => {
    if (v === 'del') field.value = field.value.slice(0, -1);
    else if (v === 'clr') field.value = '';
    else field.value += v;
    later();
  };

  let busy = false;
  async function choose(r) {
    if (busy) return;
    busy = true; status.textContent = `Changing to ${r.title}…`;
    try { await pick(r); ov.close(); toast(`Now matched to ${r.title}${r.year ? ` (${r.year})` : ''}.`); }
    catch (e) { status.textContent = e.message || 'Couldn’t change the title.'; }
    finally { busy = false; }
  }

  const ov = openOverlay(h('div.modal.wide.source-modal',
    h('h3', 'Change source title'),
    h('p', current ? `Belvedere matched this to ${current}. Search for the right title and choose it.` : 'Search for the right title and choose it.'),
    h('div.source-body',
      h('div.source-side', h('label.search-box', icon('search'), field), keyboard(onKey)),
      h('div.source-main', status, results)),
    h('div.btn-row', { 'data-nav-group': '' }, extra ? btn(extra.label, { cls: 'ghost', onClick: () => choose(extra.result) }) : null, btn('Cancel', { onClick: () => ov.close() }))));
  requestAnimationFrame(() => { focus.focus(ov.el.querySelector('.osk [data-nav]'), { scroll: false }); run(); });
  return ov;
}

export const sourceButton = onClick => btn('Change source title', { cls: 'sm ghost', icon: icon('edit'), onClick });

// Physical media: the household's DVDs, Blu-rays and 4K discs, as titles.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api, isMock } from '../core/bridge.js';
import { state, isAllowed, physicalTitles, refreshPhysical } from '../core/state.js';
import { segmented, chip } from '../components/controls.js';
import { grid } from '../components/card.js';
import { openDiscEditor } from '../components/disc-editor.js';
import * as router from '../core/router.js';

// Kept while the app is open, like Discover's filters.
const view = { type: 'all', format: 'all', unmatched: false };
const sortKey = t => t.title.toLowerCase().replace(/^(the|a|an)\s+/, '');

export async function render(el) {
  const status = h('p.page-sub');
  const results = h('div');
  const head = h('header.page-head');

  const paint = () => {
    const all = physicalTitles();
    const unmatched = all.filter(t => t.unmatched && !t.matching).length;
    if (!unmatched) view.unmatched = false;
    const shown = all
      .filter(t => view.type === 'all' || t.type === view.type)
      .filter(t => view.format === 'all' || t.formats.includes(view.format))
      .filter(t => !view.unmatched || (t.unmatched && !t.matching))
      .filter(t => isAllowed(t))
      .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const discs = state.physical.items.length;
    const parts = [`${all.length} title${all.length === 1 ? '' : 's'} on ${discs} disc set${discs === 1 ? '' : 's'}`];
    if (!state.catalog.hasKey && !isMock) parts.push('add a TMDB key in Settings → Catalog for artwork and ratings');
    else if (state.physical.waiting) parts.push(`matching ${state.physical.waiting} with TMDB…`);
    status.textContent = parts.join(' · ');

    head.replaceChildren(
      h('h1', 'Physical media'),
      segmented([['all', 'All'], ['movie', 'Movies'], ['tv', 'Shows']], view.type, v => { view.type = v; paint(); }),
      segmented([['all', 'Any format'], ...state.physical.formats.map(f => [f, f])], view.format, v => { view.format = v; paint(); }),
      unmatched ? chip(`Not matched (${unmatched})`, view.unmatched, on => { view.unmatched = on; paint(); }) : null,
      h('span.spacer'),
      btn('Add disc', { cls: 'accent', icon: icon('plus'), onClick: () => openDiscEditor({ onDone: paint }) }));

    results.replaceChildren(shown.length
      ? grid(shown, { onSelect: item => router.go('details', { item }) })
      : h('div.empty', icon('disc'), h('h3', all.length ? 'Nothing matches' : 'No discs yet'), h('p', all.length ? 'Try another type or format.' : 'Add your DVDs, Blu-rays and 4K discs with Add disc.')));
  };

  el.append(head, status, results);
  paint();

  // Matching runs in the background; redraw as titles come in.
  let timer = null;
  const refresh = () => { clearTimeout(timer); timer = setTimeout(async () => { await refreshPhysical(); paint(); }, 400); };
  const offMain = api.physical.onChange ? api.physical.onChange(refresh) : () => {};
  document.addEventListener('physical-changed', paint);
  return () => { clearTimeout(timer); offMain(); document.removeEventListener('physical-changed', paint); };
}

// Adding and editing physical media entries (DVD, Blu-ray, 4K UHD), and
// choosing which TMDB title an entry is. Changes need the settings PIN.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { api } from '../core/bridge.js';
import { state, refreshPhysical } from '../core/state.js';
import { openOverlay, pinPrompt, toast, confirm } from '../core/ui.js';
import { segmented, chip } from './controls.js';

const FORMATS = ['4K UHD', 'Blu-ray', 'DVD'];

// Runs a change; if the settings are locked, asks for the PIN once and tries again.
export async function withAdmin(fn) {
  try { return await fn(); }
  catch (e) {
    if (e.code !== 'ADMIN_LOCKED') throw e;
    const ok = await pinPrompt({ title: 'Settings PIN', message: 'Enter the settings PIN to change physical media.', verify: async p => { try { await api.parental.unlock(p); return true; } catch { return false; } } });
    if (!ok) return undefined;
    return fn();
  }
}

const matchLine = m => m ? `${m.title}${m.year ? ` (${m.year})` : ''} · ${m.type === 'tv' ? 'Show' : 'Movie'}` : 'Not matched';

// entry: an existing entry to edit, or null for a new one.
// prefill: for a new entry, values to start from (label, typeHint, formats, match).
export function openDiscEditor({ entry = null, prefill = {}, onDone = () => {} } = {}) {
  const isNew = !entry;
  const form = {
    label: entry?.label ?? prefill.label ?? '',
    typeHint: entry?.typeHint ?? entry?.type ?? prefill.typeHint ?? 'movie',
    formats: [...(entry?.formats ?? prefill.formats ?? ['DVD'])],
    detail: entry?.detail ?? prefill.detail ?? '',
    note: entry?.note ?? ''
  };
  const current = entry && entry.tmdbId && /auto|user/.test(entry.match) ? { type: entry.type, tmdbId: entry.tmdbId, title: entry.title, year: entry.year } : prefill.match || null;
  let chosen = current;          // the match shown
  let matchChanged = false;

  const label = h('input.input', { value: form.label, placeholder: 'Title as on the case', 'data-nav': '', 'data-nav-autofocus': '', maxlength: 200 });
  const detail = h('input.input', { value: form.detail, placeholder: 'Season 1, Complete series, Volume 2… (optional)', 'data-nav': '', maxlength: 80 });
  const note = h('input.input', { value: form.note, placeholder: 'Note, e.g. disc 3 scratched (optional)', 'data-nav': '', maxlength: 200 });
  const matchText = h('strong', matchLine(chosen));
  const results = h('div.match-results', { 'data-nav-group': '' });

  const find = async () => {
    const q = label.value.trim();
    if (q.length < 2) return toast('Type the title first.');
    if (!state.catalog.hasKey && window.belvedere) return toast('Add a TMDB key in Settings → Catalog to look titles up.', { error: true });
    results.replaceChildren(h('div.spinner'));
    const found = (await api.catalog.search(q).catch(() => [])).slice(0, 8);
    const pickBtn = (m, text, sub) => h('button.match-option', { 'data-nav': '', type: 'button', on: { click: () => {
      chosen = m; matchChanged = true; matchText.textContent = matchLine(chosen); results.replaceChildren();
      if (m) segType.set(m.type);
    } } }, m?.poster ? h('img', { src: m.poster, alt: '' }) : h('span.match-blank', icon('library')), h('span', h('strong', text), sub ? h('small', sub) : null));
    results.replaceChildren(
      ...found.map(m => pickBtn({ type: m.type, tmdbId: m.tmdbId, title: m.title, year: m.year, poster: m.poster }, m.title, [m.year, m.type === 'tv' ? 'Show' : 'Movie'].filter(Boolean).join(' · '))),
      pickBtn(null, 'No match', 'Keep it as typed'));
    results.querySelector('[data-nav]')?.focus();
  };

  const typeBox = h('div');
  const segType = { set: v => { form.typeHint = v; typeBox.replaceChildren(segmented([['movie', 'Movie'], ['tv', 'Show']], v, x => { form.typeHint = x; })); } };
  segType.set(form.typeHint);

  const save = async () => {
    const payload = { label: label.value.trim(), typeHint: form.typeHint, formats: form.formats, detail: detail.value.trim() || null, note: note.value.trim() || null };
    if (!payload.label) return toast('Enter a title.', { error: true });
    if (!payload.formats.length) return toast('Choose at least one format.', { error: true });
    try {
      const done = await withAdmin(async () => {
        if (isNew) {
          return api.physical.add({ ...payload, ...(chosen ? { tmdbId: chosen.tmdbId, type: chosen.type } : {}) });
        }
        const saved = await api.physical.update(entry.id, payload);
        if (matchChanged) await api.physical.setMatch(entry.id, chosen ? { type: chosen.type, tmdbId: chosen.tmdbId } : {});
        return saved;
      });
      if (done === undefined) return;
    } catch { return toast('Could not save this disc.', { error: true }); }
    await refreshPhysical();
    document.dispatchEvent(new CustomEvent('physical-changed'));
    ov.close();
    toast(isNew ? `${payload.label} added to Physical media` : 'Saved');
    onDone();
  };

  const remove = async () => {
    if (!await confirm({ title: `Remove ${entry.label}?`, message: 'Removes this disc from Physical media.', okLabel: 'Remove', danger: true })) return;
    try { if (await withAdmin(() => api.physical.remove(entry.id)) === undefined) return; }
    catch { return toast('Could not remove this disc.', { error: true }); }
    await refreshPhysical();
    document.dispatchEvent(new CustomEvent('physical-changed'));
    ov.close();
    toast(`${entry.label} removed`);
    onDone({ removed: true });
  };

  const field = (name, control) => h('label.form-field', h('span', name), control);
  const ov = openOverlay(h('div.modal.disc-editor',
    h('h3', isNew ? 'Add a disc' : 'Edit disc'),
    field('Title', label),
    field('Type', typeBox),
    field('Format', h('div.chip-set', { 'data-nav-group': '' }, FORMATS.map(f => chip(f, form.formats.includes(f), on => { form.formats = on ? [...new Set([...form.formats, f])] : form.formats.filter(x => x !== f); })))),
    field('Discs', detail),
    field('Note', note),
    h('div.form-field', h('span', 'Title match'),
      h('div.match-row', matchText, btn(chosen ? 'Change' : 'Find', { cls: 'sm ghost', icon: icon('search'), onClick: find }))),
    results,
    h('div.btn-row',
      !isNew ? btn('Remove', { cls: 'ghost danger-text', icon: icon('trash'), onClick: remove }) : null,
      h('span.spacer'),
      btn('Cancel', { cls: 'ghost', onClick: () => ov.close() }),
      btn(isNew ? 'Add' : 'Save', { cls: 'accent', onClick: save }))));
  return ov;
}

// For a title with several discs (seasons, volumes), choose which to edit.
export function openDiscList(title, onDone = () => {}) {
  const ov = openOverlay(h('div.modal',
    h('h3', `${title.title} · discs`),
    h('div.list', { 'data-nav-group': '' }, title.entries.map(e => h('button.list-row.as-button', { 'data-nav': '', type: 'button', on: { click: () => { ov.close(); openDiscEditor({ entry: e, onDone }); } } },
      h('div.label', h('strong', e.detail || e.label), h('span', [e.formats.join(' · '), e.note].filter(Boolean).join(' · '))), icon('edit')))),
    h('div.btn-row',
      btn('Add another disc', { cls: 'ghost', icon: icon('plus'), onClick: () => { ov.close(); openDiscEditor({ prefill: { label: title.entries[0].label.replace(/:\s*[^:]*$/, ''), typeHint: title.type, match: title.tmdbId ? { type: title.type, tmdbId: title.tmdbId, title: title.title, year: title.year } : null }, onDone }); } }),
      h('span.spacer'),
      btn('Close', { cls: 'accent', onClick: () => ov.close() }))));
}

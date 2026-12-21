// Which service a title card names. TMDB's filtered lists say a title is on one
// of the chosen services, not which one, so every streaming card is checked
// against the title's own availability (the same data its page uses) and named
// after a service it is really on: the highest in the priority order (see
// SERVICE_PRIORITY) among the chosen services, then among the profile's others.
// A card whose title is on none of them shows no service at all. Recently
// watched keeps the service it was watched on.
import { api } from './bridge.js';
import { activeServices } from './state.js';
import { cardItem, card } from '../components/card.js';

export async function labelCards(root, chosen = []) {
  const cards = [...root.querySelectorAll('.card:not(.card-more)')]
    .map(el => ({ el, item: cardItem(el) }))
    .filter(x => x.item && x.item.tmdbId && x.item.source !== 'physical' && x.item.source !== 'local' && !x.item.checkedService && !x.item.serviceFixed);
  if (!cards.length) return;
  const unique = new Map(cards.map(x => [`${x.item.type}-${x.item.tmdbId}`, { type: x.item.type, tmdbId: x.item.tmdbId }]));
  const lists = [...unique.values()];
  const found = {};
  for (let i = 0; i < lists.length; i += 60) Object.assign(found, await api.catalog.providers(lists.slice(i, i + 60)).catch(() => ({})));
  const mine = activeServices().map(s => s.id);
  const order = [...mine.filter(id => chosen.includes(id)), ...mine.filter(id => !chosen.includes(id))];
  for (const { el, item } of cards) {
    const on = found[`${item.type}-${item.tmdbId}`];
    if (!on) continue; // lookup failed: leave the card as it is
    item.checkedService = true;
    const pick = order.find(id => on.includes(id)) || null;
    if (pick === (item.service || null)) continue;
    item.service = pick;
    if (el.isConnected) el.querySelector('.card-sub')?.replaceWith(card(item, { shelf: el.dataset.noShelf === undefined }).querySelector('.card-sub'));
  }
}

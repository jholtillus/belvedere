// Hide title: takes a title off Home, Discover and Search for this profile.
// The Hide title quick button (F9 / Y by default) works on the selected card,
// or on the title whose page is open. Settings → Hidden titles restores it.
// The Physical media and Library tabs still list everything you own.
import { state, hideFromFeed, isHidden } from './state.js';
import { toast } from './ui.js';
import * as router from './router.js';
import * as focus from './focus.js';
import { cardItem } from '../components/card.js';

export const hiddenMessage = item => `${item.title} is hidden from Home, Discover and Search. Restore it in Settings → Hidden titles.`;

// Takes the card out of its row or grid and moves the selection to its neighbour.
function removeCard(card) {
  const next = card.nextElementSibling && card.nextElementSibling.matches('.card') ? card.nextElementSibling
    : card.previousElementSibling && card.previousElementSibling.matches('.card') ? card.previousElementSibling : null;
  const section = card.closest('section.row');
  card.remove();
  // A row with only its "See more" tile left goes too.
  if (section && !section.querySelector('.card:not(.card-more)')) section.remove();
  if (next && next.isConnected) next.focus();
  else focus.focusFirst(document.querySelector('.view'));
}

let busy = false;
export async function hideSelected() {
  if (!state.profile || busy) return false;
  const route = router.currentRoute();
  if (!route || !['home', 'discover', 'search', 'physical', 'details', 'library'].includes(route.name)) return false;
  const el = focus.current();
  const card = el && el.closest ? el.closest('.card:not(.card-more)') : null;
  let item = card ? cardItem(card) : null;
  const onDetails = !item && route.name === 'details';
  if (onDetails) item = route.params && route.params.item;
  if (!item || !item.id) { toast('Select a title first, then press Hide title.'); return true; }
  if (isHidden(item) && !onDetails) { if (card) removeCard(card); return true; }
  busy = true;
  try { await hideFromFeed(item); }
  catch { toast('Could not hide this title.', { error: true }); return true; }
  finally { busy = false; }
  toast(hiddenMessage(item));
  if (onDetails) { if (!router.back()) router.go('home', {}, { root: true }); }
  else if (card && !['physical', 'library'].includes(route.name)) removeCard(card); // the disc and file lists keep everything you own
  return true;
}

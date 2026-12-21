// Quick buttons that act on a title: Save to My List (F6 / RB by default) and
// Hide title (F9 / Y). Each works on the selected card, or on the title whose
// page is open. Hidden titles leave Home, Discover and Search; Settings →
// Hidden titles restores them. The Physical media and Library tabs still list
// everything you own.
import { state, hideFromFeed, isHidden, toggleWatchlist } from './state.js';
import { h } from './dom.js';
import { icon } from './icons.js';
import { toast } from './ui.js';
import * as router from './router.js';
import * as focus from './focus.js';
import { cardItem, markListed } from '../components/card.js';

export const hiddenMessage = item => item.source === 'youtube'
  ? `${item.title} is hidden from the YouTube tab. Restore it in Settings → Hidden titles.`
  : `${item.title} is hidden from Home, Discover and Search. Restore it in Settings → Hidden titles.`;

const calm = () => document.documentElement.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const ACTS_ON = ['home', 'discover', 'search', 'physical', 'details', 'library', 'youtube'];

// The selected card's title, or the open title page's.
function target() {
  if (!state.profile) return null;
  const route = router.currentRoute();
  if (!route || !ACTS_ON.includes(route.name)) return null;
  const el = focus.current();
  const card = el && el.closest ? el.closest('.card:not(.card-more)') : null;
  if (card && cardItem(card)) return { route, card, item: cardItem(card) };
  if (route.name === 'details' && route.params && route.params.item) return { route, card: null, item: route.params.item };
  return { route, card: null, item: null };
}

// ---------- Removing a card ----------
// The card darkens, shrinks and pops away; the cards after it slide into the gap.
function slideOthers(container, change) {
  const others = [...container.children].filter(n => n.matches('.card'));
  const before = new Map(others.map(n => [n, n.getBoundingClientRect()]));
  change();
  for (const n of others) {
    if (!n.isConnected) continue;
    const a = before.get(n), b = n.getBoundingClientRect();
    const dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) continue;
    n.style.transition = 'none';
    n.style.translate = `${dx}px ${dy}px`;
    n.getBoundingClientRect(); // apply the start position before animating from it
    n.style.transition = 'translate 340ms cubic-bezier(.2,.8,.2,1)';
    n.style.translate = '';
    n.addEventListener('transitionend', () => { n.style.transition = ''; }, { once: true });
  }
}

function removeCard(card) {
  if (card.classList.contains('is-leaving')) return;
  const next = card.nextElementSibling && card.nextElementSibling.matches('.card') ? card.nextElementSibling
    : card.previousElementSibling && card.previousElementSibling.matches('.card') ? card.previousElementSibling : null;
  const section = card.closest('section.row');
  const container = card.parentElement;
  const finish = () => {
    const keep = next && next.isConnected && !next.classList.contains('is-leaving') ? next : null;
    slideOthers(container, () => card.remove());
    // A row with only its "See more" tile left goes too.
    if (section && !section.querySelector('.card:not(.card-more):not(.is-leaving)')) section.remove();
    if (keep) focus.focus(keep);
    else focus.focusFirst(document.querySelector('.view'));
  };
  if (calm()) { finish(); return; }
  card.classList.add('is-leaving');
  card.blur();
  if (next) next.focus({ preventScroll: true }); // the selection moves on while the card leaves
  card.addEventListener('animationend', finish, { once: true });
  setTimeout(() => card.isConnected && finish(), 900); // in case the animation never runs
}

let busy = false;
export async function hideSelected() {
  const t = target();
  if (!t) return false;
  const { route, card, item } = t;
  if (!item || !item.id) { toast('Select a title first, then press Hide title.'); return true; }
  const keepCard = ['physical', 'library'].includes(route.name); // the disc and file lists keep everything you own
  if (isHidden(item) && card) { if (!keepCard) removeCard(card); return true; }
  if (busy) return true;
  busy = true;
  try { await hideFromFeed(item); }
  catch { toast('Could not hide this title.', { error: true }); return true; }
  finally { busy = false; }
  toast(hiddenMessage(item));
  if (!card) { if (!router.back()) router.go('home', {}, { root: true }); }
  else if (!keepCard) removeCard(card);
  return true;
}

// ---------- Saving ----------
// A gold glow for a second and a "Saved" tag that fades after a few seconds.
const timers = new WeakMap();
export function flashSaved(art, on) {
  if (!art) return;
  clearTimeout(timers.get(art));
  art.querySelectorAll('.saved-tag').forEach(n => n.remove());
  art.classList.remove('is-saved', 'is-unsaved');
  void art.offsetWidth; // restart the animation on a second press
  const tag = h('span.saved-tag', icon(on ? 'check' : 'minus'), h('span', on ? 'Saved' : 'Removed'));
  art.append(tag);
  art.classList.add(on ? 'is-saved' : 'is-unsaved');
  timers.set(art, setTimeout(() => { tag.remove(); art.classList.remove('is-saved', 'is-unsaved'); }, 3600));
}

export async function saveSelected() {
  const t = target();
  if (!t) return false;
  const { card, item } = t;
  if (!item || !item.id) { toast(t.route.name === 'youtube' ? 'Select a video first, then press Save to add it to Watch later.' : 'Select a title first, then press Save to My List.'); return true; }
  if (!card) {
    // On a title's page: the page's own My List button does the work.
    const b = document.querySelector('.view [data-list-button]');
    if (b) { b.click(); return true; }
  }
  if (busy) return true;
  busy = true;
  let on;
  try { on = await toggleWatchlist(item); }
  catch { toast('Could not update My List.', { error: true }); return true; }
  finally { busy = false; }
  markListed(item, on);
  flashSaved(card && card.querySelector('.card-art'), on);
  if (item.source === 'youtube') document.dispatchEvent(new CustomEvent('yt-later-changed'));
  return true;
}

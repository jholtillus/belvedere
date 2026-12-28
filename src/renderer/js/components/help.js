// The "?" help: a dialog explaining the page that's open and how to use it.
import { h, btn } from '../core/dom.js';
import { icon } from '../core/icons.js';
import { openOverlay } from '../core/ui.js';
import * as router from '../core/router.js';

// Each page: a title, a line on what it's for, then short sections of how to use it.
const MOVE = ['Getting around', 'Arrows (or the D-pad and left stick) move between items; OK or A opens; Back or B returns to the previous page. A keyboard and mouse work too.'];

const PAGES = {
  profiles: {
    title: 'Profiles', intro: 'Choose who is watching. Each profile has its own rating limits, services, My List and watch progress.',
    sections: [
      ['Choosing', 'Pick your picture to start. A profile with a PIN asks for it first.'],
      ['Managing', 'Manage profiles opens Settings → Profiles, to add, edit or remove profiles. It asks for the settings PIN when one is set.'],
      ['Closing', 'Close Belvedere quits the app.'], MOVE]
  },
  setup: {
    title: 'Setup guide', intro: 'Walks through the first settings, a step at a time.',
    sections: [
      ['Moving through', 'Next goes on; Skip this step leaves a step for later; Back returns to the previous step. Skip setup leaves the guide altogether.'],
      ['Later', 'Everything here can be changed in Settings, and the guide run again from Settings → About.'], MOVE]
  },
  home: {
    title: 'Home', intro: 'What to watch next, gathered from your services, your media and your discs.',
    sections: [
      ['Rows', 'Continue watching picks up where you left off. My List holds titles you saved. Other rows show what’s new and popular on the services this profile uses.'],
      ['Opening a title', 'Choose a poster for its page: where to watch it, its age rating, the cast and more. Details on the featured title does the same.'],
      ['Quick buttons', 'Save to My List and Hide title work on any poster with the buttons set in Settings → Remote.'], MOVE]
  },
  discover: {
    title: 'Discover', intro: 'Browse the whole catalog of movies and shows, not only what’s on Home.',
    sections: [
      ['Filters', 'Filters narrows by type, genre, service, year and rating. Reset filters clears them.'],
      ['More', 'Load more adds the next set of titles at the end.'],
      ['Limits', 'Titles above this profile’s rating limit aren’t shown.'], MOVE]
  },
  library: {
    title: 'Media', intro: 'Movies and shows stored on this PC, an external drive or a network share.',
    sections: [
      ['Playing', 'Choose a title to open its page, then Play. Shows list their seasons and episodes.'],
      ['Folders', 'Manage folders adds or removes the folders Belvedere looks in. Rescan looks again for new files.'],
      ['Naming files', 'Name movies like “Arrival (2016).mp4” and episodes like “Show Name S01E02.mkv”, so posters and age ratings are found.'], MOVE]
  },
  physical: {
    title: 'Discs', intro: 'Your shelf of DVDs, Blu-rays and 4K discs.',
    sections: [
      ['Adding', 'Add disc records a disc: its title, its format and where it’s kept. Belvedere matches it to the catalog for artwork and details.'],
      ['Using the shelf', 'Choose a disc to see its page. Discs also show on a title’s page as “On your shelf”.'],
      ['Changing', 'Edit disc on a disc’s page corrects its title, format or location.'], MOVE]
  },
  youtube: {
    title: 'YouTube', intro: 'The latest videos from the channels you follow, each channel newest first.',
    sections: [
      ['Watching', 'Choose a video to play it on YouTube, full screen. Videos from the last 30 days are marked New.'],
      ['Watch later', 'Save a video to watch later; saved videos stay even if their channel is removed.'],
      ['Order', 'Your order is the order in Settings. Latest upload puts the channels with the newest videos first. Favorites puts the channels this profile watches most first. Random shuffles them; press it again for a new shuffle.'],
      ['Tags', 'Tags on a channel row gives it tags of your own (such as Science or Cooking); the settings PIN is asked when settings are locked. Choose tags at the top to show only channels with any of them; choose none to see every channel.'],
      ['Channels', 'Add channels opens Settings → YouTube channels. Kids profiles see only the channels marked for them. Refresh looks for new videos.'],
      ['If a video stops', 'Belvedere plays it again by itself, or reopens it where it stopped. If 4K videos keep stopping, set Settings → Streaming → YouTube quality to 1440p.'], MOVE]
  },
  games: {
    title: 'Games', intro: 'Your game systems and their games, played with each system’s emulator.',
    sections: [
      ['Playing', 'Choose a system, then a game, then Play. A game controller is needed; the page waits until one is connected.'],
      ['While playing', 'Hold View + Menu for the game menu: Resume, Save, Load, choose the save slot, or Quit. Holding View + Menu + both bumpers for a second quits straight away.'],
      ['Controllers', 'The bar at the top shows each connected controller and its battery. A warning appears every 10 minutes when one is nearly empty.'],
      ['Locked games', 'A locked game shows a lock; its page opens only with the settings PIN, on every profile.'],
      ['Buttons', 'Launch Steam opens Steam and closes Belvedere. Stop emulators closes any emulator that is still running, if one gets stuck or out of sight. Refresh looks again for new games.'], MOVE]
  },
  game: {
    title: 'Game', intro: 'A game’s details, from IGDB: box art, description, screenshots, genres and release year.',
    sections: [
      ['Playing', 'Play starts it in the system’s emulator. Hold View + Menu for the game menu (save, load, quit).'],
      ['Locking', 'Lock asks for the settings PIN and locks the game on every profile: its page then opens only with the PIN. Unlock removes the lock.'],
      ['Wrong details', 'Change source title picks the right game on IGDB, or uses the file name instead.'], MOVE]
  },
  services: {
    title: 'Services', intro: 'Your streaming services. Logins stay on this PC.',
    sections: [
      ['Opening', 'Open goes to the service, full screen. The controller drives a pointer there as well as the arrow keys; Back returns to Belvedere.'],
      ['Signing in', 'Sign in opens the service’s login. Already signed in confirms a service that doesn’t report it. Sign out removes the login.'],
      ['Ads', 'While an ad plays, Belvedere covers it in black with the time left (Settings → Streaming → Ad cover).'], MOVE]
  },
  search: {
    title: 'Search', intro: 'Finds movies, shows and people across the catalog, your media and your discs.',
    sections: [
      ['Typing', 'Type with the on-screen keyboard or a keyboard; results appear as you type.'],
      ['Results', 'Choose a result for its page. Titles above this profile’s limit aren’t shown.'], MOVE]
  },
  details: {
    title: 'Title page', intro: 'Everything about a movie or show, and where to watch it.',
    sections: [
      ['Watching', 'Choose a service to open it there, or Play for a file in Media. Start over plays from the beginning; shows offer Play first episode and their seasons.'],
      ['Your shelf', 'Add to shelf records a disc you own; Edit disc changes it.'],
      ['Limits', 'A title above this profile’s limit needs Unlock with PIN. Age rating explains why it has its rating.'],
      ['Tidying', 'Hide from feed keeps it off Home and Discover. Match title fixes a library file matched to the wrong title.'], MOVE]
  },
  player: {
    title: 'Player', intro: 'Plays a video from Media.',
    sections: [
      ['Controls', 'OK pauses and plays; left and right skip back and forward; up and down show the controls. Subtitles chooses a subtitle track.'],
      ['Leaving', 'Back returns to the title’s page; the place is saved for Continue watching.'],
      ['Up next', 'At the end of an episode the next one starts after a countdown; Play now starts it straight away, Cancel stays.']]
  }
};

const SETTINGS = {
  profiles: ['Profiles', 'Add, edit and remove profiles. Each has its own movie and TV rating limits, services and an optional PIN.'],
  parental: ['Parental controls', 'The settings PIN protects all settings, unlocks single titles above a profile’s limit, and locks games. Mature titles asks for the PIN on every profile.'],
  library: ['Media', 'The folders Belvedere looks in for your videos, and how files should be named.'],
  services: ['Services', 'Sign in and out of streaming services, and choose which ones each profile sees.'],
  catalog: ['Catalog', 'The TMDB key that supplies titles, artwork and “where to watch”, and your country.'],
  streaming: ['Streaming', 'The ad cover (black screen while ads play), music during ad breaks, opening titles straight into playback, YouTube quality, ad reduction, and watching services from another country.'],
  youtube: ['YouTube channels', 'Add channels by pasting a link, put them in order, choose which ones kids profiles see, or remove them.'],
  games: ['Games', 'The IGDB keys for box art and details, the games folder (one folder per system), and how each system’s games fill the screen.'],
  remote: ['Remote', 'Choose a remote or game controller, test its buttons, add buttons, and set the quick buttons (black screen, mute, save to My List, hide title).'],
  display: ['Display', 'Interface size, which screen Belvedere opens on, starting with Windows and in full screen, and blacking out the other screens.'],
  history: ['Watch history', 'Every title started on every profile. Only the Main profile sees it.'],
  hidden: ['Hidden titles', 'Titles hidden from Home and Discover; bring any of them back.'],
  updates: ['Updates', 'Check for a new version and install it, or install from a downloaded file.'],
  backup: ['Backup', 'Save everything to a file, or restore from one. Streaming logins aren’t included.'],
  about: ['About', 'Version and status to share when asking for help, Open logs, and Run the setup guide again.']
};

function settingsHelp(section) {
  const [name, text] = SETTINGS[section] || SETTINGS.profiles;
  return {
    title: `Settings: ${name}`, intro: text,
    sections: [
      ['Sections', 'Choose a section on the left. Most ask for the settings PIN, once, when one is set; Remote, Updates and About don’t.'],
      ['Changes', 'Changes save as soon as you make them.'], MOVE]
  };
}

export function helpFor(route) {
  if (!route) return PAGES.home;
  if (route.name === 'settings') return settingsHelp(route.params && route.params.section);
  return PAGES[route.name] || PAGES.home;
}

export function showHelp(route = router.currentRoute()) {
  const page = helpFor(route);
  const ov = openOverlay(h('div.modal.help-modal', { role: 'dialog', 'aria-label': `Help: ${page.title}` },
    h('div.help-head', icon('help'), h('h3', page.title)),
    h('p.help-intro', page.intro),
    h('div.help-sections', page.sections.map(([t, text]) => h('div.help-section', h('strong', t), h('p', text)))),
    h('div.btn-row', btn('Close', { cls: 'accent', onClick: () => ov.close(), attrs: { 'data-nav-autofocus': '' } }))));
  return ov;
}

export function helpButton(extraCls = '') {
  return h('button.btn.icon.ghost.help-btn', { class: extraCls, 'data-nav': '', type: 'button', 'aria-label': 'Help for this page', title: 'Help', on: { click: () => showHelp() } }, icon('help'));
}

# Code review: Belvedere 0.2.0

Scope: every file in `src/main` and `src/renderer`, reviewed for security, data safety, remote-control behaviour and parental-control gaps. Each finding below is fixed in 0.2.0.

## Security

| Finding | Risk | Fix |
| --- | --- | --- |
| `window.open` from the interface could open an external page with the preload bridge attached. | A web page could call `window.belvedere` (settings, PINs, file paths). | Main window denies all pop-ups and opens https links in the default browser; in-window navigation is blocked. |
| Streaming sites were granted every permission they asked for. | Camera, microphone, location and notifications silently allowed. | Only fullscreen, DRM, pointer lock, keyboard lock and clipboard write are allowed. |
| `app:openExternal` accepted any URL scheme. | `file:` or custom schemes could launch programs. | https only. |

## Remote control and windows

| Finding | Fix |
| --- | --- |
| Backspace closed a streaming window, so typing a password or search on the service exited it. | Backspace and printable keys are ignored; key repeats are ignored; Back goes back within the service before closing. |
| Global media-key shortcuts took Play/Pause away from every other app on the PC. | Removed; media keys are handled only while Belvedere has focus. |
| A second launch opened a second copy. | Single-instance lock; a second launch focuses the running window. |
| Several playback windows could stack up. | One playback window at a time. |
| The interface crashed to a blank screen if the renderer died. | The window reloads automatically and the event is logged. |

## Data safety

| Finding | Fix |
| --- | --- |
| Settings were written 150 ms after a change, so quitting immediately lost them. | The store is flushed before quit. |
| A library scan stopped at the first unreadable file. | Unreadable files are skipped and logged. |
| Unplugging a drive and rescanning deleted that drive's titles, progress and ratings. | Missing folders are reported and their titles are kept as offline. |
| Two scans could run at once and overwrite each other. | Scans are queued. |
| Deleting the active profile left a dangling profile id. | The active id and that profile's list are cleared. |
| `Range: bytes=-500` (suffix range) was parsed incorrectly; invalid ranges returned 200. | Suffix ranges supported; invalid ranges return 416. |

## Parental controls

| Finding | Fix |
| --- | --- |
| Search showed titles with no rating data to restricted profiles. | Restricted profiles see only titles whose certification is known and allowed. |
| Unlocking one blocked title with the admin PIN also unlocked Settings for 10 minutes, so a child could change limits straight afterwards. | Titles are allowed with a separate PIN check that leaves Settings locked. |
| A 4-digit admin PIN could be guessed by trying every code. | Five wrong attempts pause PIN entry for one minute. |
| Unused settings (`lockSettings`, `requirePinToSwitchProfile`) suggested protections that did not exist. | Removed. |

## Interface

| Finding | Fix |
| --- | --- |
| Switching views quickly could draw the old view into the new one. | Each view renders into a fresh container; stale renders are discarded; a failing view shows an error state. |
| Hovering the mouse moved focus out of a text box while typing. | Focus stays in an active text field. |
| Broken poster URLs showed an empty frame. | Falls back to the lettered placeholder. |
| `catalog.matchLocal` existed but was never used. | Now used for artwork and rating matching (below). |

## Features added

| Feature | Why it matters for a living-room app |
| --- | --- |
| First-run setup guide (8 steps) | Gets profiles, PIN, catalog, services, folders and remote working without hunting through Settings. |
| My List (per profile) | One place for titles across services and files. |
| TMDB matching for local files | Posters, backdrops, overviews, genres and age ratings for your own videos, so parental limits apply to them. Ratings you set are never overwritten. |
| Up next and watched tracking | Episodes continue automatically; finished titles leave Continue watching. |
| Keep display awake during playback | Windows no longer blanks the screen mid-film. |
| Power menu | Switch profile, minimize, sleep the PC or quit from the remote. |
| Start with Windows | Boots straight into Belvedere on a dedicated media PC. |
| Offline badge | Explains why catalog rows are empty when the network drops. |
| Backup and restore | Moves profiles, settings and progress to a new PC or reinstall. |
| Status panel and log file | Widevine, catalog, services and library state at a glance; logs in `%APPDATA%\Belvedere\logs`. |
| Catalog key test | Confirms a TMDB key works when it is saved. |

## Verified

- Main-process syntax check; renderer module check.
- Browser preview: all eight setup steps, profiles, details, My List, power menu and every Settings section, with no console errors. Fast view switching leaves no stale content.
- Electron (Linux, virtual display): setup guide on first run, skip to profiles, library scan, local playback with subtitles, progress saved, Back returns to details, log file written.

## Not verifiable in this environment

- Live TMDB requests and Widevine download (network blocked).
- Windows-only features: sleep, start with Windows, installer.
- Real streaming sign-in and Bluetooth hardware.

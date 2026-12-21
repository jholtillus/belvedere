# Belvedere

A ten-foot home entertainment hub for Windows: one remote-friendly interface for your streaming services and your own video files, with parental controls, JustWatch-style filtering and manual in-app updates.

![Discover](docs/screenshots/discover.png)

## Run it

Requires Node.js 20 or newer.

```bash
npm install        # also downloads the castlabs Electron build (includes Widevine DRM)
npm start          # launch the app
npm run dev        # windowed, with DevTools
npm run preview    # interface only, in a normal browser at http://localhost:5173, using sample data
npm run dist       # build the Windows installer into dist/
```

## Features

| Area | How it works |
| --- | --- |
| **Streaming services** | Netflix, Disney+, HBO Max, Prime Video, Hulu, Apple TV+, Peacock, Paramount+ and YouTube, plus the free services Tubi and Pluto TV, which need no account. Sign in once from **Services**; logins are kept in a persistent, sandboxed browser partition. Disney+, HBO Max, Peacock and Paramount+ don't expose a sign-in cookie, so when their window closes Belvedere opens their home page out of sight to see whether it stays signed in, and asks only if that is inconclusive (no settings PIN needed). Signed-in services feed Home ("Popular on …") and Discover. Titles open on the service full screen, on the title's own page: Pluto TV looks the title up directly, and the other services open their search for it and move on to the matching result once it appears (staying on the search if none matches); the remote's Back button closes them. |
| **Home** | No service algorithms. Rows: Continue watching, New to your services (this and last year's releases), Recently watched (this profile), My List, top-rated movie and show rows in three genres each (the genres rotate on every launch, 12 titles plus **See more**, which opens Discover with that row's filters), and recently added files. **Hide from feed** on a title's page removes it from Home for that profile; restore it in **Settings → Hidden titles**. |
| **Physical media** | The household's DVDs, Blu-rays and 4K discs, in their own tab. The first launch loads the list in `src/main/data/physical-seed.json` and matches each disc to its TMDB title in the background (TMDB key needed), so discs have artwork, ratings and genres like any other title; each season or volume of a show is grouped under the show. **Add disc** creates entries; a title's page has **Edit disc** / **Discs** and, for titles not yet owned, **Add to shelf**. Discs that can't be matched automatically show under **Not matched** with **Match title**. In Discover, **Physical media** is a filter (on by default); discs that pass the other filters are mixed into the results at their place in the chosen sort, and a title on the shelf is labelled with its format instead of a streaming service everywhere. Changes need the settings PIN. |
| **Catalog and filters** | Titles, artwork and "where to watch" come from TMDB, whose availability data is supplied by JustWatch. Filters: services, price type (subscription, free, free with ads; rent and buy sit behind their own menu and are off by default), genres, release years in 5-year steps, minimum score, runtime, age rating (movies up to PG-13 and shows up to TV-14 by default). Sort: highest or lowest rated, newest or oldest, or random (choose Random again to reshuffle). Add a free TMDB key under **Settings → Catalog**. |
| **Local files** | Add folders under **Settings → Library**. `Title (2016).mp4` is read as a movie, `Show S01E02.mkv` as an episode. Sidecar `.vtt`/`.srt` subtitles and `.jpg` posters are picked up. Playback resumes where you stopped. |
| **Controller** | Choose **Bluetooth remote** or **Xbox controller** in the setup guide or **Settings → Remote**. Remotes pair with Windows as a keyboard; arrow keys, Enter, Back/Escape and media keys work out of the box, and any extra button can be mapped. With the Xbox controller, streaming services get an on-screen pointer (left stick, A to click), scrolling (right stick), arrow keys (D-pad), X play/pause, Y full screen, B back and View to close. |
| **Parental controls** | Profiles with movie and TV rating limits, per-profile service access, an optional 6-digit profile PIN, and a 4-digit settings PIN that locks settings and can unlock a single title. **Mature titles:** anything rated R, NC-17 or TV-MA, or unrated, asks for the settings PIN before it plays, on every profile; one entry covers that title or show for 4 hours (switching profile or locking settings asks again). For local files this is also enforced by the main process, which will not stream them without it. Switch it off under **Settings → Parental controls**. |
| **Ad reduction** | **Settings → Streaming**: per-service blocking of ad and tracking requests with the Ghostery engine and the EasyList family of filter lists. On by default for Tubi, Pluto TV and YouTube. Ads built into the video stream cannot be removed. |
| **Watch history** | Every title started in Belvedere, on every profile, from the services and the library. **Settings → Watch history** is shown only to the Main profile; entries can be removed one by one, per profile or all at once (settings PIN). |
| **Quick buttons** | For ads that get through: **Black screen** (an always-on-top black window over the display; any other button brings the picture back) and **Mute** (every page Belvedere has open, with a small "Muted" tag in streaming windows). Both work over streaming services. Defaults: F7 / F8 on a keyboard or remote, LT / RT on an Xbox controller; assign any other button in **Settings → Remote → Quick buttons**. |
| **Region** | **Settings → Streaming**: mark only the services that should open from another country (for example Disney+ in Italy, for Italian audio). Recommended: **VPN for marked services only** — download a WireGuard file from your Surfshark account (VPN → Manual setup → WireGuard) and import it; Belvedere then sends only the marked services through it, using [wireproxy](https://github.com/pufferffish/wireproxy) (ISC licence, downloaded and checksum-verified by `scripts/fetch-wireproxy.js`), and every other service connects directly. While using Belvedere, keep the Surfshark app disconnected or add Belvedere to its Bypasser **Bypass VPN** list. Alternative: the Surfshark app with Bypasser's **Route via VPN** set to Belvedere, which sends all of Belvedere through the VPN. Before opening a marked service Belvedere checks the connection's country; before opening an unmarked one (Netflix, say) it warns if the connection is abroad, since services block VPNs or ask to verify the sign-in. |
| **Content reviews** | Every title page has **Check Plugged In**, **Check Kids-In-Mind** and **Check Common Sense Media**. The review opens in a panel inside Belvedere (with ad reduction and controller support); Belvedere looks for the title's own review page and falls back to that site's search results when it can't find an exact match. **Open in browser** hands the page to the default browser. |
| **Updates** | **Settings → Updates**: check, download and install happen only when you press the button. An installer `.exe` can also be installed from a file for offline machines. |
| **First-run guide** | An eight-step setup guide (profiles, admin PIN, TMDB key, services, folders, remote test) opens on first launch. Every step can be skipped; rerun it from **Settings → About**. |
| **My List and Up next** | Add any title to a per-profile My List. Episodes roll into the next one with a 10-second countdown; titles past 95% are marked watched. |
| **YouTube channels** | Add trusted channels by link in Settings → YouTube channels. The YouTube tab shows each channel as a row of its latest videos, newest first, with videos from the last 30 days marked New. Save (My List button) adds a video to the tab’s own Watch later list, separate from My List. Kids profiles see only channels marked for them. |
| **Auto-play** | A movie starts as soon as its page opens on the service, behind the loading screen; a show opens on its page to choose an episode. Only a plain Play / Watch button is pressed, never rent, buy or trailer; if the movie isn’t included or doesn’t start, the loading screen fades onto its page. |
| **Ad breaks** | Ads are muted and covered in black with the time left; a random piece from the music folder plays, fading in and out, with its name scrolling in the corner. The Start / Play button pauses and resumes in every service. |
| **Artwork and ratings for files** | With a TMDB key, local files are matched to TMDB for posters, backdrops, overviews and age ratings. Set or change the rating of any file, movie, show or season from **Settings → Library → Age ratings** (filter: All, Unrated, Needs settings PIN) or the title's **Age rating** button. A rating you set yourself is never overwritten. |
| **Living-room comforts** | The display stays awake during playback; the power menu switches profile, minimizes, sleeps the PC or quits; optional start with Windows; offline badge. |
| **Backup and diagnostics** | **Settings → Backup** saves and restores profiles, settings and progress. **Settings → About** shows Widevine, catalog, services and library status and opens the log folder. |

## Before you ship

1. **Update feed.** Releases are published to the public `jholtillus/belvedere` repository (`package.json → build.publish`), which the in-app updater reads without signing in. `npm run publish` (with `GH_TOKEN` set) builds the installer and publishes the release; see **Releasing an update** below.
2. **DRM signing.** Netflix limits picture quality (and may refuse playback) in a player that isn't VMP-signed. When running from source (`npm start`), sign the development Electron once with `npm run sign:dev` (needs the castlabs EVS setup below; run it again after `npm ci`). Belvedere's Services screen notes when the player isn't signed.
   **Installed app.** Netflix, Disney+, HBO Max and others require Widevine. The castlabs Electron build ships it, but for full-quality playback the packaged app must be VMP-signed with castlabs EVS (free account). Install it once and `npm run dist` signs automatically through `build/evs-sign.js`:
   ```bash
   py -m pip install --upgrade castlabs-evs
   py -m castlabs_evs.account signup
   ```
   Without signing, the build still completes with a warning, and some services cap resolution or refuse playback. Set `REQUIRE_EVS=1` to make a missing signature fail the build.
3. **Icon.** `build/icon.png` is a placeholder mark; replace it with your own 512×512 PNG.

## Releasing an update

Built on the Windows PC, from the repository folder:

1. `git pull`, then `npm ci` (installs the exact dependencies; run `npm run sign:dev` again afterwards if you also use `npm start`).
2. Make sure `package.json` has a new `version` (each release needs a higher one than the last).
3. With `GH_TOKEN` set to a GitHub token that can write to the repository's contents: `npm run publish`. This builds `dist\Belvedere Setup <version>.exe`, VMP-signs it, uploads it to a draft release, checks that the installer, its blockmap and `latest.yml` all arrived, then publishes the release (`scripts/publish-release.js`). If a run fails part-way, delete the draft (and any tag of that version) on GitHub before running it again.
4. In the installed app: **Settings → Updates → Check for updates**, then **Download** and **Restart to update**.

## Known limits

- Streaming services have no public APIs. Belvedere cannot read your personal watchlists or "continue watching" rows from them, and TMDB doesn't supply per-service deep links, so **Watch on …** opens that service's search for the title.
- Sign-in detection reads login cookies for Netflix, Prime Video, Hulu, Apple TV+ and YouTube. For the others, press **Already signed in** after logging in.
- Local playback uses Chromium's decoders: H.264, HEVC (with Windows hardware support), VP9 and AV1 video; AAC, MP3 and Opus audio. Files with AC-3/DTS audio need re-muxing.
- Discover starts at movies up to PG-13 and shows up to TV-14; choose **Any** under Filters → Age rating to lift it. A TV cap is checked against each show's US rating, and shows without one are left out while a cap is on.
- Inside a streaming service, that service's own profiles and parental settings still apply.

## Documentation

- `docs/CODE_REVIEW.md`: review findings, fixes and features added in 0.2.0.
- Installation and setup guide: shared separately as a document.

## Design

The interface takes its cue from the Giunti Odeon cinema in Florence, arranged so that cool recedes and warm advances: backgrounds and surfaces are a cool blue-slate, while everything in front (text, brass and gilt accents, focus and primary buttons) is warm. Type pairs a serif display face ([Fraunces](https://github.com/undercasetype/Fraunces)) with Deco small capitals ([Marcellus SC](https://fonts.google.com/specimen/Marcellus+SC)) alongside Inter for body text. All three fonts are bundled under the SIL Open Font License (see `src/renderer/fonts`).

## Project layout

```
src/main/           Electron main process
  main.js           window, IPC, single-instance lock, power, backup, Widevine start-up
  logger.js         rotating log file in %APPDATA%\Belvedere\logs
  services.js       streaming services, per-service sessions, sign-in and playback windows, controller bridge
  service-preload.js  Xbox controller support inside service windows (pointer, keys, scrolling)
  adblock.js        per-service ad reduction
  tunnel.js         region check and the optional built-in WireGuard connection (wireproxy)
  reviews.js        content-review lookup and the embedded review panel
  catalog.js        TMDB / JustWatch availability and filters
  library.js        folder scanning, file-name parsing, media:// streaming with seek support
  parental.js       PIN hashing (scrypt) and rating rules
  updater.js        manual electron-updater flow
  store.js          JSON settings in %APPDATA%\Belvedere
src/main/preload.js safe bridge exposed to the interface as window.belvedere
src/renderer/
  styles/           design tokens, base, components, views
  js/core/          focus engine (spatial navigation), input (keys, gamepad, remap), router, overlays
  js/components/    cards and rows, filter drawer, on-screen keyboard, controls
  js/views/         setup, profiles, home, discover, library, services, search, details, player, settings
```

This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming availability data is provided by JustWatch.

### Automatic releases

`.github/workflows/release.yml` builds, signs and publishes a release on GitHub's Windows machines whenever `package.json`'s version is raised on `main`. It needs the repository secrets `EVS_ACCOUNT` and `EVS_PASSWORD` (castlabs EVS). Installed copies check for updates at start and every six hours; **Settings → Updates → Update now** downloads the update and restarts into it.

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
| **Streaming services** | Netflix, Disney+, Max, Prime Video, Hulu, Apple TV+, Peacock, Paramount+ and YouTube, plus the free services Tubi and Pluto TV, which need no account. Sign in once from **Services**; logins are kept in a persistent, sandboxed browser partition. Signed-in services feed Home ("Popular on …") and Discover. Titles open on the service full screen; the remote's Back button closes them. |
| **Catalog and filters** | Titles, artwork and "where to watch" come from TMDB, whose availability data is supplied by JustWatch. Filters: services, price type (subscription, free, ads, rent, buy), genres, release years, minimum score, runtime, age rating and sort. Add a free TMDB key under **Settings → Catalog**. |
| **Local files** | Add folders under **Settings → Library**. `Title (2016).mp4` is read as a movie, `Show S01E02.mkv` as an episode. Sidecar `.vtt`/`.srt` subtitles and `.jpg` posters are picked up. Playback resumes where you stopped. |
| **Remote control** | Bluetooth remotes pair with Windows as a keyboard or gamepad. Arrow keys, Enter, Back/Escape and media keys work out of the box; **Settings → Remote** has a live input test and lets you add any extra button. Xbox-style controllers work automatically. |
| **Parental controls** | Profiles with movie and TV rating limits, per-profile service access, an optional 6-digit profile PIN, and a 4-digit admin PIN that locks settings and can unlock a single title. |
| **Updates** | **Settings → Updates**: check, download and install happen only when you press the button. An installer `.exe` can also be installed from a file for offline machines. |
| **First-run guide** | An eight-step setup guide (profiles, admin PIN, TMDB key, services, folders, remote test) opens on first launch. Every step can be skipped; rerun it from **Settings → About**. |
| **My List and Up next** | Add any title to a per-profile My List. Episodes roll into the next one with a 10-second countdown; titles past 95% are marked watched. |
| **Artwork and ratings for files** | With a TMDB key, local files are matched to TMDB for posters, backdrops, overviews and age ratings. A rating you set yourself is never overwritten. |
| **Living-room comforts** | The display stays awake during playback; the power menu switches profile, minimizes, sleeps the PC or quits; optional start with Windows; offline badge. |
| **Backup and diagnostics** | **Settings → Backup** saves and restores profiles, settings and progress. **Settings → About** shows Widevine, catalog, services and library status and opens the log folder. |

## Before you ship

1. **Update feed.** Releases are published to `jholtillus/belvedere` (`package.json → build.publish`). The in-app updater reads releases without signing in, so the repository must be public, or releases must go to a separate public repository. `npm run publish` (with `GH_TOKEN` set) uploads a draft release; publish it on GitHub to make it available.
2. **DRM signing.** Netflix, Disney+, Max and others require Widevine. The castlabs Electron build ships it, but for full-quality playback the packaged app must be VMP-signed with castlabs EVS (free account). Install it once and `npm run dist` signs automatically through `build/evs-sign.js`:
   ```bash
   pip install --upgrade castlabs-evs
   python -m castlabs_evs.account signup
   ```
   Without signing, the build still completes with a warning, and some services cap resolution or refuse playback. Set `REQUIRE_EVS=1` to make a missing signature fail the build.
3. **Icon.** `build/icon.png` is a placeholder mark; replace it with your own 512×512 PNG.

## Known limits

- Streaming services have no public APIs. Belvedere cannot read your personal watchlists or "continue watching" rows from them, and TMDB doesn't supply per-service deep links, so **Watch on …** opens that service's search for the title.
- Sign-in detection reads login cookies for Netflix, Prime Video, Hulu, Apple TV+ and YouTube. For the others, press **Already signed in** after logging in.
- Local playback uses Chromium's decoders: H.264, HEVC (with Windows hardware support), VP9 and AV1 video; AAC, MP3 and Opus audio. Files with AC-3/DTS audio need re-muxing.
- TV age ratings are not filterable in TMDB's search, so profiles with a restricted TV limit see Kids and Family genres in Discover; each title's exact rating is checked again on its details page.
- Inside a streaming service, that service's own profiles and parental settings still apply.

## Documentation

- `docs/CODE_REVIEW.md`: review findings, fixes and features added in 0.2.0.
- Installation and setup guide: shared separately as a document.

## Project layout

```
src/main/           Electron main process
  main.js           window, IPC, single-instance lock, power, backup, Widevine start-up
  logger.js         rotating log file in %APPDATA%\Belvedere\logs
  services.js       streaming services, sign-in windows, playback windows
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

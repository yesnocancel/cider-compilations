# Compilations for Cider

A [Cider](https://cider.sh) plugin that adds a **Compilations** page to the library sidebar. Apple Music files a various-artists album under the artist of its first track, so samplers and soundtracks get lost among regular albums. This page collects them in one place, shown like Cider's own Albums page.

![Grid of compilation albums, each labelled Various Artists](docs/screenshot.png)

## Features

- New **Compilations** entry in the sidebar's Library section, below Albums.
- Finds compilations automatically: any library album whose tracks are by at least three different artists, with no single artist on more than half of the tracks.
- Uses Cider's own album grid, so covers, hover play buttons, context menus and album pages work as on the Albums page.
- Albums are labelled "Various Artists" instead of the first track's artist.
- Shows each track's artist under its title when you open a compilation, on the album page and in the album grid's panel.
- Fixes covers Apple gets wrong for these albums: when an album's cover is not on any of its tracks, the tracks' most common cover is used (or none, if the tracks have none), on the Compilations page and on the album's own page.
- The same toolbar buttons as Cider's Albums page: view (Grid or List), sort (Name, Date Added, Release Date; Ascending or Descending), refresh and search.
- Add or remove any album by hand: right-click an album → Plugins → "Compilations: add or remove this album".

## Install

With Cider 4.1 running, paste this into your browser's address bar and confirm the prompt in Cider:

```
cider://install-plugin?url=https://github.com/yesnocancel/cider-compilations/archive/refs/heads/main.zip
```

Or open it from a terminal:

- Linux: `xdg-open 'cider://install-plugin?url=https://github.com/yesnocancel/cider-compilations/archive/refs/heads/main.zip'`
- macOS: `open 'cider://install-plugin?url=https://github.com/yesnocancel/cider-compilations/archive/refs/heads/main.zip'`

Then enable **Compilations** in Settings → Extensions → Plugins. Click **Compilations** in the sidebar.

To update, open the same link again.

### Manual install

Copy `plugin.js` and `plugin.yml` into a folder named `yesnocancel.compilations` inside Cider's `plugins` directory, then restart Cider and enable the plugin as above:

- macOS: `~/Library/Application Support/cider/plugins/`
- Linux: `~/.config/cider/plugins/`

Cider 4.0 used `sh.cider.genten` in place of `cider` in these paths.

## How the scan works

The first time you open the page, the plugin reads every song in your library once to count the track artists per album. On a library of about 5,000 songs this takes 15 to 20 seconds. The result is cached and refreshed in the background when it is more than 12 hours old; the refresh button forces it.

## Limits

- Developed on Cider 4.0.40 for Linux. Tested on 4.0.40 and 4.1 for Linux. Other platforms are untested.
- Detection is a heuristic. Soundtracks dominated by one composer, or albums with only two artists, are not picked up; add those by hand.
- Uploaded music often has no release year, so sorting by year falls back to title for those albums.
- The sidebar entry is inserted next to Cider's Albums entry and relies on the sidebar's structure, so a Cider update can break it. The page stays reachable from the main menu under Plugins → Compilations.

## How it works

Plain JavaScript, no build step and no bundled dependencies. It uses what Cider exposes to plugins: `CiderApp.v3` for Apple Music API requests, a plugin page route, Cider's `RichAlbumGrid` component for the grid, and `CiderApp.config` for its settings (stored under `plugins.yesnocancel.compilations`). Its only network traffic is those API requests, made through Cider. It collects nothing.

## License

MIT

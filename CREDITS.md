# Credits and licences

Roman Invasion (working title). This file lists every outside source used in the game, with
links and licences. The same credits appear in the game: **Menu → Credits** (the main menu and
the in-game menu).

## Map data

- **OS Terrain 50** tiles `SX47.asc` and `SX57.asc` (South West Devon, around Tavistock and Grenofen).
- Contains OS data © Crown copyright and database right 2026.
- Licence: Open Government Licence v3.0 (OGL). https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/
- Source: OS Data Hub, OS Terrain 50 open data. The tiles are kept in `data/terrain50/` (see `data/terrain50/README.txt`).

## 3D engine

- **Three.js r170** — MIT licence. https://threejs.org/ (kept in `vendor/three.module.min.js`).

## Sound and music

All sound files below are **CC0 1.0 Universal (public domain dedication)**.
Licence text: https://creativecommons.org/publicdomain/zero/1.0/
Every file was taken from OpenGameArt.org. The files in `assets/audio/` are trimmed and/or
re-encoded to MP3 (lower bitrate) from the original downloads; nothing else was changed.
No attribution is required by CC0, but the authors are credited here and in the game.

| File in `assets/audio/` | Original file | Source page | Author | Licence |
|---|---|---|---|---|
| `amb-wind.mp3` | `wind background noise 2_01.mp3` | “Mild wind background noise” — https://opengameart.org/content/mild-wind-background-noise | Bashar3A | CC0 1.0 |
| `amb-rain.mp3` | `amb_rain_loop_1.ogg` | “Amb rain loop 1” — https://opengameart.org/content/amb-rain-loop-1 | Kresiek The Furry | CC0 1.0 |
| `music-peace.mp3` | `celtic.mp3` | “Celtic loop” — https://opengameart.org/content/celtic-loop | stereoscopic | CC0 1.0 |
| `music-battle.mp3` | `battle_7.mp3` | “Medieval battle” — https://opengameart.org/content/medieval-battle | RandomMind | CC0 1.0 |
| `horn.mp3` | `theircoming.ogg` | “Their coming (generic horn sound)” — https://opengameart.org/content/their-coming-generic-horn-sound | StumpyStrust | CC0 1.0 |
| `order-1.mp3`, `order-2.mp3` | `click1.wav`, `click2.wav` | “UI sound effects (buttons, switches and clicks)” — https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks | Kenney (kenney.nl) | CC0 1.0 |
| `select-1.mp3` | `mouseclick1.wav` | “UI sound effects (buttons, switches and clicks)” — https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks | Kenney (kenney.nl) | CC0 1.0 |
| `alert-1.mp3` | `item_gem_02.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `build-start.mp3` | `item_wood_01.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `build-done.mp3` | `item_gem_01.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `work-1.mp3` | `chop.ogg` | “50 RPG sound effects” — https://opengameart.org/content/50-rpg-sound-effects | Kenney (kenney.nl) | CC0 1.0 |
| `work-2.mp3`, `work-3.mp3`, `work-5.mp3` | `wood_01.ogg`, `wood_02.ogg`, `wood_03.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `work-4.mp3` | `stones_01.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `fight-1.mp3`, `fight-2.mp3`, `fight-3.mp3` | `blade_01.ogg`, `blade_02.ogg`, `blade_03.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |
| `clash-1.mp3`, `clash-2.mp3`, `clash-3.mp3` | `metal_01.ogg`, `metal_02.ogg`, `metal_03.ogg` | “80 CC0 RPG SFX” — https://opengameart.org/content/80-cc0-rpg-sfx | rubberduck | CC0 1.0 |

Notes:

- `horn.mp3` is the first 6.5 seconds of the original with a fade-out.
- Music and ambience loops are the full recordings, re-encoded at a lower bitrate.
- Short effect files are re-encoded to MP3 so browsers can play them from any page.

## Where the sounds are used

All sound file names and levels are set in `src/settings.js` in the `audio` block.

| Game event | Sound key | Files |
|---|---|---|
| Wind ambience (scales with weather) | `amb-wind` | `amb-wind.mp3` |
| Rain ambience (rain, flood, storm) | `amb-rain` | `amb-rain.mp3` |
| Calm music in peace | `music-peace` | `music-peace.mp3` |
| Battle music when fighting | `music-battle` | `music-battle.mp3` |
| War horn before and at an attack | `horn` | `horn.mp3` |
| Move, attack, follow and job orders | `order` | `order-1.mp3`, `order-2.mp3` |
| Selecting a unit | `select` | `select-1.mp3` |
| Error or alert notice | `alert` | `alert-1.mp3` |
| Placing a building site | `build-start` | `build-start.mp3` |
| Building finished | `build-done` | `build-done.mp3` |
| Work noise while building | `work` | `work-1.mp3` … `work-5.mp3` |
| Sword blows in a fight | `fight` | `fight-1.mp3` … `fight-3.mp3` |
| Blows on buildings and metal clashes | `clash` | `clash-1.mp3` … `clash-3.mp3` |

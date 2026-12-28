# Roman Invasion

A low-poly real-time strategy survival game set in South West Devon in the Roman conquest. Build a
town, gather wood, food, water and stone, explore with scouts, and hold off the Roman camps that grow
at the edges of the map.

Plain HTML, CSS and JavaScript modules with Three.js. No build step. Serve the folder over http or
https (for example GitHub Pages, or `python3 -m http.server` in this folder) and open `index.html`.

## The map: Tavistock and Dartmoor

New games are played on real land around Tavistock, including Grenofen. The playable square is
8 km by 8 km, centred on Tavistock, at 40 m per world unit with the height raised three times so
hills, valleys and tors read clearly. All of these numbers are in `src/settings.js` (`maps.dartmoor`).

- Heights: OS Terrain 50 ASCII grid tiles `SX47.asc` and `SX57.asc` in `data/terrain50/`.
- Rivers, woods, open moor, downland, tors, camp sites and flood meadows are placed to roughly
  match the real area (River Tavy, River Walkham and River Lumburn, the valley woods, Whitchurch
  Down, Shorts Down, Plaster Down and the moor and tors in the north east).
- A flat, buildable start terrace is levelled into the hillside east of Tavistock and blended back
  into the real land around it.
- Old saves keep the old test map. Each save records which map its game uses.

Contains OS data © Crown copyright and database right 2026

## Graphics

- Simple low-poly art with a moody Dartmoor look: vertex-coloured ground for grass, woods, open
  down, heath, high moor and bare rock, a light haze for depth, and low-poly granite tors.
- Every unit type has its own shape and colour: the King's crown and tall pennant, civilians with
  straw hats, the scout's pointed hood and cloak, and distinct shields, weapons, helmets and tunics
  for each town soldier and Roman troop type.
- Fuller weather: slanted rain streaks, drifting snow, thick fog with mist sheets, dusty drought,
  draped flood water with ripples, and wildfire flames with smoke and embers.
- Low graphics switch in the main menu: lower pixel ratio, no sun shadows, no haze and fewer
  weather particles. It is kept in this browser.

## Credits

- Terrain: OS Terrain 50, © Crown copyright and database right 2026. Contains OS data © Crown
  copyright and database right 2026. Downloaded from the Ordnance Survey Data Hub.
- Rivers, woods, open land and place positions were checked against OpenStreetMap data
  (© OpenStreetMap contributors, ODbL) and used only as a guide for placing features.
- 3D engine: Three.js (MIT licence), pinned in `vendor/`.

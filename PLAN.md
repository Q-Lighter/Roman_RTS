# Roman Invasion Survival Game: Planning Document
Working title. Version 3, updated 26 December 2026. Planning only, no coding yet. The build order is in
the separate build roadmap.
All costs, timers and numbers are starting values to adjust after testing. “Days” and “seasons” mean game
time.

## 1. The idea

- Endless wave survival real-time strategy game, inspired by Diplomacy is Not an Option, with its own
style and mechanics.
- Set during the Roman conquest: build a town against constant Roman attacks. You cannot survive for
ever; the aim is to last as long as possible and keep the village going.
- Weather and morale are key features.
- A web game played on a computer, coded on GitHub. Suggested tools: Three.js and GitHub Pages.

## 2. Map, time and terrain

- First map: Dartmoor around modern Tavistock, including the Grenofen area, named “South West
Devon”. Reasonably large, with room to expand and for Roman camps.
- A day and night cycle is 5 minutes. A season is 6 days (30 minutes). The game starts in spring. Pause
and speed up are available.
- Both sides can build roads to move goods faster and change the terrain to their advantage.
- You can fell trees, dig ditches and build mounds. Digging ditches gives dirt, which mounds need.
- Trees slowly regrow and mines run low. You can always gather a little wood by hand.

## 3. Weather and seasons

Weather affects both sides. A sign comes before big weather, such as darkening skies or a townsperson’s
remark.

| Weather | When | Effect | Response |
|---|---|---|---|
| Clear | Any time | Normal sight and speed | Build, scout, gather |
| Rain | Mostly spring and autumn | Helps crops and water; mud slows carts and cavalry; bows and slings weaken; fires struggle | Use roads and high ground |
| Fog | Autumn and mornings | Much shorter sight, watchtowers too; scouts harder to catch | Sneak raids, post close lookouts |
| Snow | Winter | Slower movement, more firewood used, tracks show where troops went | Stock up, follow tracks |
| Drought | Summer | Crops shrink, wells and rivers run low, fire risk rises | Dams, clear trees near town |
| Flood | Heavy or long rain | Low ground and crossings blocked; wooden bridges may wash away | Build high, use dams |
| Wildfire | Dry, windy spells | Spreads with wind, burns wood and crops | Firebreaks, water carriers |

- No major wildfires in the first year. Rivers and cleared ground stop fire.
- Crops grow from spring to autumn. Winter relies on stores and hunting.
- Romans are quieter in winter and more aggressive in summer.

## 4. Sight and scouting

- Unexplored land is hidden. Explored land out of sight goes dull grey: nature changes show, Roman
troops do not.
- Night shortens sight and light sources matter. At night, buildings need to be in light range to stay visible.
- Foot scouts come from the scout’s lodge (tier 1); mounted scouts at tier 4. Scouts can spy on army size
but can be caught.
- Scouting: select a scout and click where to look, “careful” (slow, harder to spot) or “quick”.
- Raiding: pick a group and a target (attack, steal supplies or burn). A retreat button calls them home.
- Tall defences and light sources let Romans see your town from further away.
- Romans only react to what their scouts and soldiers have seen.

## 5. Controls

- Drag to select, right-click to move or attack, keyboard or screen edges to move the camera.

## 6. Tribe and townsfolk

- Start with 11 people, including the King, with limited tools and resources for a town hall, then houses or
gathering stations.
- A house holds 4 people, upgradable to 8. People only move into unassigned space. Newcomers arrive
gradually, from the morning after a house is finished, if there is spare housing and food.
- People whose house is destroyed get first call on new or rebuilt housing, ahead of newcomers.
- The screen shows total and free civilians, and food and water use per day. You assign free civilians to
buildings and do not control them while they work.
- Before the first town hall is finished, you control the King and all free civilians directly. After it is finished, you control only the King. With the King selected, press F or click Follow me to ask nearby civilians to follow him, before or after the hall is built. Only followers move with your orders, and press G or click Dismiss to send them back to their old work. If the town hall is destroyed later, direct control of civilians stays off.
- Idle civilians wander near their home, or near the town hall if they have no home yet.
- Each building has a job list in priority order, which you can reorder. Civilians take the top job that needs
doing.
- While controlling the King, you can ask townsfolk to follow.
- A training camp turns civilians into soldiers. Before that, the town hall can call them up to fight with work
tools.
- Soldiers can return to civilian work at the training camp (takes a day), keeping name, stats and
experience.
- In attacks, some civilians flee, some fight with tools, some hide.
- People have names (renameable), not fixed jobs.
- Chance of a wounded person dying: 50% with no care, 30% with a basic doctor, 10% with a hospital. A
few are secretly lucky and can only die in battle.
- Fighting carries a risk of injury, but life-changing injuries (a limp, a weak arm) are uncommon. Better
care lowers the chance.

## 7. Morale

Two layers. Town spirit covers food, water, shelter and big events, and affects work speed. Group
courage covers each soldier group in battle.

| Raises morale | Lowers morale |
|---|---|
| Winning a battle, destroying a camp | Deaths, especially well-known soldiers |
| Plenty of food and water | Hunger, thirst, no firewood |
| A house for everyone | Crowding or sleeping outside |
| King or Champion nearby | Losing the King |
| War horn, strong walls | Burning buildings, broken walls |
| Surviving a winter | Long fighting, bad weather |

- Group courage starts from town spirit, then changes with losses, flanking, the group leader, nearby
Champions and war horns.
- A shaken group fights worse. A broken group runs home and can rally near the King or a horn. Veterans
lose courage more slowly.
- Roman groups have courage too: killing a standard bearer or centurion can break them.
- Food and water work never drops below a minimum speed, and spirit slowly recovers once needs are
met.

## 8. The King, the town hall, saving and game over

- You control the King like a unit, with extra weapons through research and a horse once unlocked.
- Soldier groups on both sides have leaders. Killing them hurts morale and strategy.
- Losing the King or a Roman general causes chaos and a short morale dip. Romans take days to pick a
general; your people elect a new King from candidates who earned renown.
- With no King, battle orders and town play work as normal, but there is no leader unit and townsfolk
cannot be asked to follow.
- Only one town hall at a time. When it falls you keep all research and can still use and build what you
have unlocked.
- A new hall can go straight to your old tier if you have the resources. If not, start lower and upgrade back
up.
- Game over when both the King and the town hall have fallen, or if no new hall is started within 5 days of
losing it.
- Several saved games from the main menu, each autosaving (including after major events) with a hidden
backup. No rewinding.
- Saves are kept in the browser, with export and import of a save file as protection.

## 9. Resources and shortages


| Resource | Use | Hall tier |
|---|---|---|
| Wood | Early buildings, spears, fuel | 1 |
| Food | People and horses, winter | 1 |
| Water | Drinking for people and horses | 1 |
| Stone | Stronger buildings | 2 |
| Hides | Shields, light armour, saddles | 2 |
| Dirt (from ditches) | Mounds | 2 |
| Copper and tin | Bronze weapons and tools | 3 |
| Iron (the best material) | Best weapons and armour | 5 |

- Resources appear only when needed and are tied to progress.
- One shared town store. Carts carry goods from distant sites, so roads matter and Romans can ambush
them.

| Shortage | First | If it carries on | Way back |
|---|---|---|---|
| Food | Morale drops | Work slows after 2 days, deaths after 4 | Ration, forage, raid |
| Water | Work slows | Health drops after 1 day, deaths after 2 | River, well, lake |
| Winter firewood | Cold, lower morale | Illness, slower healing | Stockpile, fewer lit buildings |
| Wood, stone, metal | Related jobs stop | No repairs or new gear | New sites, raids, salvage |
| Housing | No newcomers | Crowding lowers morale | Build or repair |
| People | Jobs unfilled | Town cannot defend itself | Newcomers, with spare housing and food |

Show a clear warning before each shortage. Shortage timers must be easy to adjust.

## Water features


| Tier | Feature | What it does |
|---|---|---|
| 1 | Water gathering and wells | Collect from rivers, or more safely from a well |
| 2 | Wooden bridge | Crosses rivers, can be burnt |
| 3 | Earth and timber dam with sluice | Makes a safer lake, controls floods; open it to flood the Romans’ path |
| 5 | Stone dam and stone bridge | Stronger, harder to destroy |

Romans can use your bridges or break your dam. After a release the lake takes a season to refill, and the
flood also damages your low ground.

## 10. Buildings

Tier is the town hall level needed. Each building has 3 upgrade tiers; the town hall has 7.

| Tier | Building | Job | Upgrades improve |
|---|---|---|---|
| 1 | Town hall | Centre of town, call to arms | Unlocks each tier |
| 1 | House | Homes 4, up to 8 | Space, warmth |
| 1 | Woodcutter’s hut | Wood | Speed, replanting |
| 1 | Forager and hunter’s hut | Early food | Range, yield |
| 1 | Farm | Steady food | Yield, drought resistance |
| 1 | Water carriers’ post and well | Water | Speed, supply |
| 1 | Storehouse and granary | Stores goods and food | Capacity, less spoiling |
| 1 | Workshop | Tools and simple weapons | Speed, quality |
| 1 | Builders’ lodge | Building and repairs | More builders |
| 1 | Healer’s hut | Basic doctor | Beds, recovery |
| 1 | Scout’s lodge | Foot scouts | Sight, stealth |
| 2 | Training camp | Trains soldiers | Speed, capacity |
| 2 | Quarry | Stone | Speed |
| 2 | Herd pens and tannery | Food and hides | Yield |
| 2 | Meeting hall | Morale | Bigger boost |
| 3 | Copper and tin mine | Metals | Yield |
| 3 | Bronze smith and armoury | Metal weapons, gear storage | Quality, capacity |
| 4 | Hospital | Best care | Beds, fewer lasting injuries |
| 4 | Stable and bowyer | Horses and bows | Numbers, quality |
| 5 | Iron mine and forge | Iron gear | Speed, quality |

### Building grid
- All buildings sit on one map grid. The starting cell size is 2 world units. Each building's footprint is set in grid cells in the settings file.
- The grid is shown only while placing a building. Its lines are drawn over the terrain, so they rise and fall with the hills.
- Buildings snap to whole grid cells. The preview turns green when the cells are allowed and red when they are not.
- A cell is blocked for a footprint when it is off the map, too steep for that building, or already overlaps another building. The planner also checks the store has the wood to pay for it and that the town hall is placed first.
- Units do not use the building grid. They still move freely over the land and path around buildings and very steep ground.
- Press R while placing a building to turn it in 90 degree steps. Its grid footprint and entrance turn with it, so long buildings need the matching cells in the new direction.


## 11. Research and hall upgrades

- The hall tier opens its research; research unlocks the building, unit or defence. Basics, including wells,
are free at the start.
- One research at a time. Upgrading the hall needs resources plus 2 of the current tier’s 4 research items.

| Tier | Farming | Building | Warfare | Knowledge |
|---|---|---|---|---|
| 1 | Crop plots | Fences and gates | Sharpened spears | Herbal care |
| 2 | Herding and hides | Stonework, wooden bridge | Slings, basic soldiers | Scouting skills |
| 3 | Food preserving | Earth dam, watchtower | Spears and javelins | Bronze working |
| 4 | Horse breeding | Timber gatehouse | Archery, mounted scouts | Hospital medicine |
| 5 | Better ploughs | Stone dam and bridge | Swords, light cavalry | Iron working |
| 6 | Winter stores | Stone watchtower | War horns, boulder drop | Signal beacons |
| 7 | Great harvest | Great stone wall | Noble horsemen | Oral histories (morale) |


## 12. Defences

- Three new defences per tier. Place anywhere.
- Walls and towers hold unmanned until broken. Wood can be burnt or knocked down. Stone needs siege
weapons to break, and cannot be pulled down by hand, but Roman troops can climb it with ladders.
- Builders repair: 2 can be assigned from the town hall; more need the builders’ lodge.

| Tier | Defences |
|---|---|
| 1 | Wooden fence, wooden gate, sharpened stakes |
| 2 | Ditch and bank, spike pits, dry stone wall |
| 3 | Watchtower, timber palisade, warning horn post |
| 4 | Wall walkway, timber gatehouse, rolling log trap |
| 5 | Stone rampart, iron-banded gate, iron foot spikes |
| 6 | Stone watchtower, boulder drop, signal beacon |
| 7 | Great stone wall, stone gatehouse, hillfort ring |


## 13. Your troops, weapons and horses


| Tier | Unit | Job |
|---|---|---|
| 1 | Peasants with tools | Emergency defence |
| 1 | Peasants with weapons | Holding gates |
| 2 | Basic soldier | Front line |
| 2 | Slinger | Cheap ranged attack |
| 3 | Spear warrior | Stopping cavalry |
| 3 | Javelin thrower | Spoiling Roman shields |
| 4 | Archer | Long-range fire |
| 4 | Mounted scout | Spying, chasing scouts |
| 5 | Swordsman | Fighting legionaries |
| 5 | Light cavalry | Raids and flanking |
| 6 | War horn blower | Morale |
| 7 | Noble horsemen | Breaking lines |
| Special | Champion | Hand-picked by you; elite |

- Items are picked up at places such as an armoury or stable, not permanently assigned.
- Horses can bolt back to camp, or be sent home.
- Dropped weapons can be collected by either side. Looting can strengthen the Romans and bring waves
sooner.
- Every weapon has a history linked to its users and can be named.

## 14. The Romans

- Main enemy: Legion II Augusta, with historically accurate troops and tactics such as the testudo.
- Troops: auxiliaries, legionaries, archers, slingers, cavalry, engineers and artillery. Leaders: centurions,
standard bearers and a general.
- Goals: destroy key resources (mines, logging camps, farms), kill the King and destroy the town hall.
Their final aim is to end your people’s line and take the land.
- The first attack comes after 3 days. After that, waves are irregular, leaving time to build.
- Each wave grows in number and strength. To keep the game smooth there is a unit limit (test 300 on
screen), after which strength rises through armour, tactics and new troop types.
- Battle length depends on army size.
- They learn from what they have seen of your defences: more shields against archers, counters to
cavalry.
- Camps must be big enough to house the army. No single fort. Possible sites vary from game to game.
- Large camps and military encampments form only at the map edges, on ground you cannot build on.
- Destroyed camps can be rebuilt after a delay, starting as a scout camp. Stop this by garrisoning the site,
or building on it where allowed.
- If every camp is destroyed, new forces march in from the map edge.
- Left alone, they build roads and houses with better supply lines.
- You can attack camps and raid supplies. Survivors or warnings can provoke an early, under-strength
attack. An anger meter cools over time.
- A heavy Roman defeat gives a longer rest, up to about one season. Scouts may report them
regrouping; the next army may come better prepared.

| Camp stage | Adds | Your option |
|---|---|---|
| Scout camp | Watchers | Wipe out before they report |
| Marching camp | Troops, ditch and bank | Raid supplies |
| Large camp | Engineers, cavalry, roads | Ambush carts |
| Military encampment | General, siege weapons | Risky assault |


## 15. Stats, records and milestones

- Soldiers gain experience, strength and health over time. Each has a stats page.
- Top 20 soldiers, ranked by the average of seven stats: kills, battles, experience, strength, health,
leaders slain and damage blocked (each scored out of 100 against your best).
- Champions have a separate page and leave the top 20, which refills.
- Fallen soldiers memorial, also shown in end-of-game stats. Stats tab for Romans killed and so on.
- Losing deletes that game’s saves. Its stats remain in the Chronicles.
- Milestones, recorded in the Chronicles with no bonus: first winter survived, first camp destroyed, each
town hall tier, a Roman general defeated.

## 16. Art, sound and tutorial

- Simple low-poly 3D with moody Dartmoor weather, readable when zoomed out.
- Wind, rain and work noises; war horns warn of attack; music builds in battle.
- Optional tutorial: the first few days teach one thing at a time.

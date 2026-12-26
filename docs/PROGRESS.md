# Progress on the world upgrade

Status against [the world upgrade specification](WORLD_UPGRADE.md), one phase at a time.
Read this before a task and update it after. Section numbers refer to it.

## Done
- Phase 0: drones removed, `CLAUDE.md`, `src/game/world/scale.ts`, `docs/PERF_BASELINE.md`.
- Phase 1: real-metre scale (some targets are still `todo` in `tests/scale-bounds.test.mjs`).

## Township loop
- [x] Delivery runs: load planks in Town Ops, drive them to one of four drop-offs (port, hospital,
      airport, island) and stop in the beacon (`data/deliveryRuns.ts`, `economy/DeliveryManager.ts`).

## Phase 2: islands without a bridge (in progress)
- [x] Footbridge gone; districts laid out; Contributor Island offshore.
- [x] Passenger ferry that carries the player both ways (`transport/RideManager.ts`).
- [x] Boarding through a cabin door; seat, cabin and outside ride cameras (C or the Cam button).
- [x] Double-ended ferry model with hinged gangways (`blender/scripts/build_ferry.py`, `transport/Ferry.ts`);
      the passenger walks up the gangway and down the aisle to a bench.
- [x] Map routes returned as legs (`walk -> ferry -> walk`) with waiting time (none: the boat
      is always at the pier). World menu island entries and Community start guidance to the pier;
      only the debug `travelToIsland` still teleports.
- [x] Irregular coastline: walkable capes and coves with shallows round both islands
      (`src/data/worldPlan.ts`, `game/world/land.ts`). The harbour quay and the pier side of
      the island stay straight.
- [x] Keyboard walking with physics stops at the coast.
- [ ] Sea floor and height changes (hill, dunes, river or canal). Done: four walkable beach dunes and a 4 m viewpoint hill with a
      pavilion in the west park (`game/world/terrain.ts`); the explorer and partner follow their
      height, the camera stays above it and cars stop at them.
      Each mound has a trimesh collider, so ragdolls rest on it and foot IK works there; the
      player's capsule ignores it and keeps following `terrainHeight`.
      Remaining: the 25 m temple hill (needs the section 4 world size), river or canal, sea floor.
      NPCs, cars and map-click picking assume flat ground.
- [ ] Chunk streaming (`world/WorldStreamer.ts`) and per-chunk colliders. Done for the outer
      districts: 128 m chunks load within 260 m and unload beyond 340 m, with their colliders and
      plain building silhouettes beyond; the ground stays. Town View keeps all detail on screen.
      Remaining: the city, Coastal Quarter and island models are not streamed, and navigation
      still reads every district box.
- [x] Navigation in 64 m chunks of 0.5 m cells, made the first time a walk comes to them
      (`navigation/NavigationManager.ts`). Chunks are kept until the buildings change; there are few.
- [ ] World sizes from section 4 (Central 900 x 640 m, island 520 x 360 m at x = 1260).

## Delivery runs: known limits
- Bridge corners: the arcs in `BRIDGE_ROUTE` (radius 8 m) cut across the inside of two bends,
  over ground that `world/land.ts` counts as sea: near (348, 84) and (336, -37). Traffic ignores
  land, but the player's car is stopped there, so on the island run you drive on to about z = 90
  before turning east. A fix would widen those inside corners in `BRIDGE` (with the deck drawing)
  or tighten the arcs.
- Balance: the four runs pay 45, 50, 57 and 70 coins per plank (port, hospital, airport, island)
  and can be repeated. Planks are the only limit: Harbour Pier makes one wood each 11 s at level 1
  (faster when upgraded), collecting it pays 15 coins, and the sawmill turns it into one plank at
  once. Rewards are unchanged.

## Placeholders
- The park viewpoint pavilion: four posts and a roof built in code.
- `PLACEHOLDER_Ferry`: boxes shown only until `vehicles/ferry.glb` loads (or if it fails).

## Later phases
3 roads and vehicles (started: a school bus and a police car drive port - town - airport on
`TOWN_ROUTE`, both can be driven), airport widened to a 500 m runway with taxiway, gates, tower, hangars
and a scheduled aircraft flying its round (`data/airportPlan.ts`, `transport/AirportOps.ts`), a walk-in
terminal (check-in, security, gate C, passengers) and a flight to an airstrip on Contributor Island and back, four-lane main road with signalled junctions (`traffic/`),
a road bridge to the island, a village district and licensed props, 4A-4C buildings, 5 transport, 6 greenery, 7 crowds, 8 beach,
9 characters, 10 polish, 11 Mathikettan Solai. Not audited against the code yet.

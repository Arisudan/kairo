import { COASTLINE, type ShorePlan, type ShoreSide } from '../../data/worldPlan.ts';

/**
 * Where there is ground, in metres. Walking, driving, physics and the map all read this;
 * everything outside these rectangles and the shore around them is sea.
 */
import { ISLAND_APRON, ISLAND_STRIP } from '../../data/airportPlan.ts';

export type Land = { minX: number; maxX: number; minZ: number; maxZ: number };

/** How far Contributor Island was moved out to sea from where it first stood. */
export const ISLAND_OFFSET = { x: 300, z: 90 };

/** KAIRO Central: the original city and the Coastal Quarter. */
export const CITY_LAND: Land = { minX: -18, maxX: 55.8, minZ: -17, maxZ: 22.2 };
export const QUARTER_LAND: Land = { minX: -18, maxX: 78, minZ: -70, maxZ: -17 };

export const HOSPITAL_LAND: Land = { minX: -115, maxX: -18, minZ: -70, maxZ: 22.2 };
export const BEACH_LAND: Land = { minX: -115, maxX: 55.8, minZ: 22.2, maxZ: 62 };
export const RAILWAY_LAND: Land = { minX: -115, maxX: 170, minZ: -135, maxZ: -70 };
export const AIRPORT_LAND: Land = { minX: -300, maxX: 250, minZ: -340, maxZ: -135 };
/** The west park, beyond the hospital. */
export const WEST_PARK_LAND: Land = { minX: -227, maxX: -115, minZ: -126, maxZ: -14 };
export const PORT_LAND: Land = { minX: 78, maxX: 170, minZ: -70, maxZ: -12 };

/** Timber and stone piers reaching south from the port; the first is the ferry's. */
export const HARBOUR_PIERS: Land[] = [
  { minX: 84, maxX: 90, minZ: -12, maxZ: 22 },
  { minX: 102, maxX: 106, minZ: -12, maxZ: 16 },
  { minX: 116, maxX: 120, minZ: -12, maxZ: 16 },
];

export const ISLAND_LAND: Land = {
  minX: 73.2 + ISLAND_OFFSET.x,
  maxX: 111.6 + ISLAND_OFFSET.x,
  minZ: -8.4 + ISLAND_OFFSET.z,
  maxZ: 21 + ISLAND_OFFSET.z,
};
export const ISLAND_JETTY: Land = {
  minX: 62 + ISLAND_OFFSET.x,
  maxX: ISLAND_LAND.minX,
  minZ: 10.6 + ISLAND_OFFSET.z,
  maxZ: 15.2 + ISLAND_OFFSET.z,
};

export const MAINLAND: Land[] = [
  CITY_LAND, QUARTER_LAND, HOSPITAL_LAND, BEACH_LAND, RAILWAY_LAND, AIRPORT_LAND, PORT_LAND, WEST_PARK_LAND, ...HARBOUR_PIERS,
];
export const ISLAND: Land[] = [ISLAND_LAND, ISLAND_JETTY, ISLAND_STRIP, ISLAND_APRON];
/**
 * The road bridge from the port to Contributor Island: out east, south, then in to the west
 * shore. It is walked and driven on like land but takes no part in the coastline.
 */
export const BRIDGE: Land[] = [
  { minX: 170, maxX: 347.4, minZ: -48.25, maxZ: -38.05 },
  { minX: 337.2, maxX: 347.4, minZ: -38.05, maxZ: 95.4 },
  { minX: 347.4, maxX: 373.2, minZ: 85.2, maxZ: 95.4 },
];
/**
 * Deck filled in on the inside of the two bends out at sea, where the outer lanes' arcs
 * (`BRIDGE_ROUTE`) cut the corner. The first is west of the long south leg, the second
 * north of the leg in to the island.
 */
const CORNER = 6;
export const BRIDGE_CORNERS: Land[] = [
  { minX: BRIDGE[1].minX - CORNER, maxX: BRIDGE[1].minX, minZ: BRIDGE[1].minZ, maxZ: BRIDGE[1].minZ + CORNER },
  { minX: BRIDGE[1].maxX, maxX: BRIDGE[1].maxX + CORNER, minZ: BRIDGE[2].minZ - CORNER, maxZ: BRIDGE[2].minZ },
];
export const ALL_LAND: Land[] = [...MAINLAND, ...ISLAND, ...BRIDGE, ...BRIDGE_CORNERS];

/** A stretch of irregular coast: the straight edge it grows from and its profile. */
export type Shore = ShorePlan & { base: number };

const edgeOf = (l: Land, side: ShoreSide): number =>
  side === 'west' ? l.minX : side === 'east' ? l.maxX : side === 'north' ? l.minZ : l.maxZ;

/** Every shore with the coordinate of the outermost land edge it starts at. */
export const SHORES: Shore[] = COASTLINE.map((plan) => {
  const lands = plan.island === 'main_city' ? MAINLAND : [ISLAND_LAND];
  const edges = lands.map((l) => edgeOf(l, plan.side));
  const outer = plan.base ?? (plan.side === 'west' || plan.side === 'north' ? Math.min(...edges) : Math.max(...edges));
  return { ...plan, base: outer };
});

/** The map point `along` a shore and `out` to sea from its base edge. */
export const shorePoint = (shore: Shore, along: number, out: number): [number, number] => {
  const sign = shore.side === 'west' || shore.side === 'north' ? -1 : 1;
  const across = shore.base + sign * out;
  return shore.side === 'west' || shore.side === 'east' ? [across, along] : [along, across];
};

/** How far the shore reaches out at `along`, or -1 beyond its ends. */
const reachAt = ({ points }: Shore, along: number): number => {
  for (let i = 1; i < points.length; i++) {
    const [a, from] = points[i - 1];
    const [b, to] = points[i];
    if (along >= a && along <= b) return from + ((to - from) * (along - a)) / (b - a);
  }
  return -1;
};

/** The box round each shore, so that open sea is rejected without reading its profile. */
const SHORE_BOXES = SHORES.map((shore) => {
  const reach = Math.max(...shore.points.map(([, out]) => out));
  const [ax, az] = shorePoint(shore, shore.points[0][0], 0);
  const [bx, bz] = shorePoint(shore, shore.points[shore.points.length - 1][0], reach);
  return { shore, minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) };
});

const onShore = (shore: Shore, x: number, z: number): boolean => {
  const sideways = shore.side === 'west' || shore.side === 'east';
  const sign = shore.side === 'west' || shore.side === 'north' ? -1 : 1;
  const out = ((sideways ? x : z) - shore.base) * sign;
  return out >= 0 && out <= reachAt(shore, sideways ? z : x);
};

/** A box round each stretch of shore, for the ground colliders and the world bounds. */
export const SHORE_SLABS: Land[] = SHORES.flatMap((shore) => shore.points.slice(1).map(([along, reach], i) => {
  const [from, fromReach] = shore.points[i];
  const [ax, az] = shorePoint(shore, from, 0);
  const [bx, bz] = shorePoint(shore, along, Math.max(reach, fromReach));
  return { minX: Math.min(ax, bx), maxX: Math.max(ax, bx), minZ: Math.min(az, bz), maxZ: Math.max(az, bz) };
}));

/** The rectangle holding every piece of land. */
export const WORLD_BOUNDS: Land = {
  minX: Math.min(...[...ALL_LAND, ...SHORE_SLABS].map((l) => l.minX)),
  maxX: Math.max(...[...ALL_LAND, ...SHORE_SLABS].map((l) => l.maxX)),
  minZ: Math.min(...[...ALL_LAND, ...SHORE_SLABS].map((l) => l.minZ)),
  maxZ: Math.max(...[...ALL_LAND, ...SHORE_SLABS].map((l) => l.maxZ)),
};

const covered = (x: number, z: number): boolean => {
  for (const l of ALL_LAND) {
    if (x >= l.minX && x <= l.maxX && z >= l.minZ && z <= l.maxZ) return true;
  }
  // Indexed: this runs for every navigation cell.
  for (let i = 0; i < SHORE_BOXES.length; i++) {
    const b = SHORE_BOXES[i];
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && onShore(b.shore, x, z)) return true;
  }
  return false;
};

/** True when a circle of radius `pad` (checked at its four extremes) is on dry land. */
export const isOnLand = (x: number, z: number, pad = 0): boolean =>
  covered(x - pad, z) && covered(x + pad, z) && covered(x, z - pad) && covered(x, z + pad);

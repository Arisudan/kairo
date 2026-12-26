import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  BufferGeometry,
  type Object3D,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  AIRPORT_LAND,
  BEACH_LAND,
  HARBOUR_PIERS,
  HOSPITAL_LAND,
  PORT_LAND,
  RAILWAY_LAND,
  SHORES,
  shorePoint,
  type Land,
} from './land.ts';
import { chunkKey, type Chunk } from './WorldStreamer.ts';
import {
  APRON, BENCHES, CAROUSEL, CONNECTORS, DESK, HANGARS, ISLAND_APRON, ISLAND_BOARD, ISLAND_STAND, ISLAND_STRIP, RUNWAY, SECURITY,
  STANDS, STAND_Z, TAXIWAY, TERMINAL, TOWER,
} from '../../data/airportPlan.ts';
import { BRIDGE, BRIDGE_CORNERS, WEST_PARK_LAND } from './land.ts';
import { PARKED_BIKES, TREES } from '../../data/sceneryPlan.ts';
import { FERRY_DOOR, FERRY_GANGWAY, FERRY_SEAT } from '../transport/TransportManager.ts';

/**
 * The outer districts: hospital, railway station, airport, beach, port and harbour.
 * Everything is built in code, directly in metres. Placeholder art: flat colours.
 */

/** Where each place is on the map; the point is open ground beside it. */
export const LANDMARKS = [
  { id: 'hospital', x: -72, z: -37 },
  { id: 'station', x: 14, z: -101 },
  { id: 'airport', x: 18, z: -146 },
  { id: 'beach', x: 10, z: 40 },
  { id: 'harbourfront', x: 87, z: 8 },
  { id: 'port', x: 122, z: -37 },
];

import { BEACH_DUNES, PARK_HILL, moundSurface, terrainHeight, type Mound } from './terrain.ts';

/** Roads, as the areas they cover. */
export const DISTRICT_ROADS: Land[] = [
  { minX: -119, maxX: -16, minZ: -48.25, maxZ: -38.05 }, // west, past the hospital to the west park
  { minX: 72, maxX: 170, minZ: -48.25, maxZ: -38.05 }, // east, through the port to the bridge
  { minX: -42.25, maxX: -32.05, minZ: -148.25, maxZ: -48.25 }, // north, over the level crossing
  { minX: -32.05, maxX: 44, minZ: -148.25, maxZ: -138.05 }, // airport forecourt
];

/** Plain asphalt without markings: turning areas, junction mouths and widened inner corners. */
export const ROAD_PADS: Land[] = [
  { minX: 97.5, maxX: 118, minZ: -38.05, maxZ: -26 }, // port
  { minX: 44, maxX: 63.5, minZ: -151, maxZ: -130.5 }, // airport
  { minX: -42.25, maxX: -32.05, minZ: -38.05, maxZ: -33 }, // the hospital car park's way in
  { minX: -32.05, maxX: -27.25, minZ: -53.05, maxZ: -48.25 },
  { minX: -32.05, maxX: -27.25, minZ: -138.05, maxZ: -133.25 },
];

/** Solid things, as footprints with a height. The walker, cars and camera stay outside them. */
export type Solid = { name: string; minX: number; maxX: number; minZ: number; maxZ: number; height: number; color?: number };

/** Largest side of one collision box; navigation and physics skip anything bigger. */
const HULL = 28;
const GROUND = 0.155;
/** Parts no higher than this are ground, which stays when its chunk is far away. */
const GROUND_TOP = 0.35;

type District = {
  name: string;
  build: (kit: Kit) => void;
};

/** Collects coloured parts and merges them into one mesh per colour. */
class Kit {
  readonly parts = new Map<number, BufferGeometry[]>();
  readonly solids: Solid[] = [];

  add(color: number, geometry: BufferGeometry) {
    const list = this.parts.get(color) ?? [];
    if (geometry.index) {
      list.push(geometry.toNonIndexed());
      geometry.dispose();
    } else list.push(geometry);
    this.parts.set(color, list);
  }

  /** A box from its footprint and the heights of its underside and top. */
  box(color: number, minX: number, maxX: number, y0: number, y1: number, minZ: number, maxZ: number) {
    this.add(color, new BoxGeometry(maxX - minX, y1 - y0, maxZ - minZ).translate((minX + maxX) / 2, (y0 + y1) / 2, (minZ + maxZ) / 2));
  }

  flat(color: number, a: Land, top: number) {
    this.box(color, a.minX, a.maxX, top - 0.02, top, a.minZ, a.maxZ);
  }

  post(color: number, x: number, z: number, y0: number, y1: number, radius: number, sides = 8) {
    this.add(color, new CylinderGeometry(radius, radius, y1 - y0, sides).translate(x, (y0 + y1) / 2, z));
  }

  solid(name: string, minX: number, maxX: number, minZ: number, maxZ: number, height: number, color?: number) {
    this.solids.push({ name, minX, maxX, minZ, maxZ, height, color });
  }

  /** A walled building: body, roof edge and rows of windows on all four sides. */
  building(name: string, color: number, roof: number, minX: number, maxX: number, minZ: number, maxZ: number, storeys: number) {
    const top = GROUND + storeys * 3.3;
    this.box(color, minX, maxX, GROUND, top, minZ, maxZ);
    this.box(roof, minX - 0.3, maxX + 0.3, top, top + 0.4, minZ - 0.3, maxZ + 0.3);
    for (let s = 0; s < storeys; s++) {
      const y = GROUND + 1 + s * 3.3;
      for (let x = minX + 1.4; x + 1.4 <= maxX - 1; x += 3) {
        this.box(0x35586b, x, x + 1.4, y, y + 1.5, minZ - 0.06, minZ);
        this.box(0x35586b, x, x + 1.4, y, y + 1.5, maxZ, maxZ + 0.06);
      }
      for (let z = minZ + 1.4; z + 1.4 <= maxZ - 1; z += 3) {
        this.box(0x35586b, minX - 0.06, minX, y, y + 1.5, z, z + 1.4);
        this.box(0x35586b, maxX, maxX + 0.06, y, y + 1.5, z, z + 1.4);
      }
    }
    this.solid(name, minX, maxX, minZ, maxZ, top, color);
  }

  door(x: number, z: number, facing: 1 | -1, width = 2.4) {
    this.box(0x2b2f33, x - width / 2, x + width / 2, GROUND, GROUND + 2.4, z + (facing < 0 ? -0.12 : 0), z + (facing < 0 ? 0 : 0.12));
  }

  palm(x: number, z: number) {
    this.post(0x7a5533, x, z, GROUND, 4.2, 0.16);
    for (let i = 0; i < 7; i++) {
      this.add(0x3f7d3a, new ConeGeometry(0.22, 2.1, 4).scale(1, 1, 0.3).rotateZ(-Math.PI / 2 - 0.3)
        .translate(1, -0.2, 0).rotateY((i * Math.PI * 2) / 7).translate(x, 4.3, z));
    }
    this.solid('PROP_Palm', x - 0.3, x + 0.3, z - 0.3, z + 0.3, 3);
  }

  car(x: number, z: number, body: number, stripe?: number) {
    this.box(body, x - 2.2, x + 2.2, 0.6, 1.5, z - 1, z + 1);
    this.box(0x35586b, x - 1.1, x + 1.3, 1.5, 2.1, z - 0.95, z + 0.95);
    this.box(body, x - 1.1, x + 1.3, 2.1, 2.2, z - 0.98, z + 0.98);
    if (stripe !== undefined) this.box(stripe, x - 2.22, x + 2.22, 0.95, 1.2, z - 1.02, z + 1.02);
    for (const dx of [-1.4, 1.4]) for (const dz of [-1, 1]) {
      this.add(0x1f2124, new CylinderGeometry(0.4, 0.4, 0.25, 10).rotateX(Math.PI / 2).translate(x + dx, 0.56, z + dz));
    }
    this.solid('PROP_Car', x - 2.3, x + 2.3, z - 1.1, z + 1.1, 2.2);
  }

  boat(x: number, z: number, hull: number, length: number, sail: boolean) {
    this.box(hull, x - 1.2, x + 1.2, -0.45, 0.45, z - length / 2, z + length / 2);
    this.add(hull, new ConeGeometry(1.7, 2.4, 4).rotateY(Math.PI / 4).rotateX(Math.PI / 2).scale(1, 0.4, 1).translate(x, 0, z + length / 2 + 1.1));
    this.box(0xf0e9d6, x - 0.8, x + 0.8, 0.45, 1.2, z - length / 4, z);
    if (sail) {
      this.post(0x7a5533, x, z + 0.8, 0.45, 7, 0.08);
      this.add(0xf5f1e6, new ConeGeometry(1.5, 4.8, 3).scale(0.08, 1, 1).translate(x, 4, z + 0.8));
    } else {
      this.box(0x35586b, x - 0.82, x + 0.82, 0.8, 1.05, z - length / 4 - 0.02, z + 0.02);
    }
  }

  meshes(): Mesh[] {
    const materials: Mesh[] = [];
    for (const [color, geometries] of this.parts) {
      const mesh = new Mesh(mergeGeometries(geometries), new MeshStandardMaterial({ color, roughness: 0.85 }));
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      geometries.forEach((g) => g.dispose());
      materials.push(mesh);
    }
    return materials;
  }
}

/** The raised ground of a district: a stone base with its surface colour on top. */
function ground(kit: Kit, land: Land, surface: number) {
  kit.box(0x8a8378, land.minX, land.maxX, -0.8, 0.1, land.minZ, land.maxZ);
  kit.box(surface, land.minX, land.maxX, 0.1, GROUND, land.minZ, land.maxZ);
}

/** A road; wide ones have two lanes each way, with a double line down the middle. */
function road(kit: Kit, a: Land) {
  kit.flat(0x4a4d52, a, 0.185);
  const along = a.maxX - a.minX > a.maxZ - a.minZ;
  const from = along ? a.minX : a.minZ;
  const to = along ? a.maxX : a.maxZ;
  const mid = along ? (a.minZ + a.maxZ) / 2 : (a.minX + a.maxX) / 2;
  const line = (color: number, offset: number, start: number, end: number, width: number) => {
    const c = mid + offset;
    if (along) kit.box(color, start, end, 0.185, 0.195, c - width / 2, c + width / 2);
    else kit.box(color, c - width / 2, c + width / 2, 0.185, 0.195, start, end);
  };
  for (const offset of [-0.22, 0.22]) line(0xe6b832, offset, from, to, 0.14);
  for (let at = from + 2; at + 2.4 < to; at += 6) {
    for (const offset of [-2.55, 2.55]) line(0xf0e9d6, offset, at, at + 2.4, 0.14);
  }
}

function hospital(kit: Kit) {
  ground(kit, HOSPITAL_LAND, 0xd8cfc0);
  kit.flat(0x739c58, { minX: -112, maxX: -22, minZ: -8, maxZ: 19 }, 0.165);
  kit.building('BLD_Hospital', 0xf2f1ec, 0xb9c3c8, -92, -52, -30, -12, 4);
  kit.building('BLD_HospitalWing', 0xe4ecee, 0xb9c3c8, -104, -92, -28, -16, 2);
  kit.door(-72, -30, -1, 4);
  // Entrance canopy and the red cross over it.
  kit.box(0xc4452f, -76, -68, 3.2, 3.5, -33, -30);
  for (const x of [-75.6, -68.4]) kit.post(0xb9c3c8, x, -32.6, GROUND, 3.2, 0.12);
  kit.box(0xc4452f, -73, -71, 7.6, 12.8, -30.2, -30);
  kit.box(0xc4452f, -74.6, -69.4, 9.2, 11.2, -30.22, -30);
  // A second cross on the roof, seen from the town view.
  kit.box(0xc4452f, -74, -70, 13.75, 13.8, -27, -15);
  kit.box(0xc4452f, -78, -66, 13.75, 13.81, -23, -19);
  // Ambulances and visitors' cars.
  kit.car(-60, -35, 0xf5f5f0, 0xc4452f);
  kit.car(-48, -35, 0xf5f5f0, 0xc4452f);
  kit.flat(0x6b6f74, { minX: -45, maxX: -22, minZ: -32, maxZ: -12 }, 0.175);
  [0x2c6e7a, 0xd99b26, 0x7a8699].forEach((c, i) => kit.car(-38, -28 + i * 6, c));
  // Recovery garden with a fountain.
  kit.flat(0x739c58, { minX: -110, maxX: -90, minZ: -66, maxZ: -50 }, 0.175);
  kit.post(0xb9c3c8, -100, -58, GROUND, 0.7, 2.6, 20);
  kit.post(0x78c3c6, -100, -58, 0.7, 0.75, 2.3, 20);
  kit.post(0xf2f1ec, -100, -58, 0.7, 2, 0.25);
  kit.solid('PROP_Fountain', -102.6, -97.4, -60.6, -55.4, 1);
  for (const [x, z] of [[-107, -63], [-93, -63], [-107, -53], [-93, -53]]) kit.palm(x, z);
  viewpoint(kit);
  kit.building('BLD_Pharmacy', 0xcfe3d4, 0x3f7d3a, -70, -56, -62, -52, 1);
  kit.door(-63, -52, 1);
  for (const x of [-100, -86, -56, -46, -28]) kit.palm(x, -35.5);
}

/** The park hill with an open stone pavilion on its crest. */
function viewpoint(kit: Kit) {
  const { x, z } = PARK_HILL;
  mound(kit, PARK_HILL, 0x6f9554);
  const eaves = GROUND + PARK_HILL.height + 2.6;
  for (const dx of [-1.6, 1.6]) {
    for (const dz of [-1.6, 1.6]) {
      const foot = GROUND + terrainHeight(x + dx, z + dz) - 0.1;
      kit.post(0xd9d4c8, x + dx, z + dz, foot, eaves, 0.18);
      kit.solid('PROP_PavilionPost', x + dx - 0.25, x + dx + 0.25, z + dz - 0.25, z + dz + 0.25, eaves);
    }
  }
  kit.box(0xd9d4c8, x - 2, x + 2, eaves, eaves + 0.25, z - 2, z + 2);
  kit.add(0x8a3b2a, new ConeGeometry(2.9, 1.4, 4).rotateY(Math.PI / 4).translate(x, eaves + 0.95, z));
}

function railway(kit: Kit) {
  ground(kit, RAILWAY_LAND, 0xbfb8a8);
  // Track bed, sleepers and rails run the width of the mainland.
  kit.flat(0x6f6a61, { minX: -113, maxX: 168, minZ: -115, maxZ: -109 }, 0.17);
  for (let x = -112; x < 168; x += 1.2) {
    if (x > -43 && x < -31) continue; // the level crossing is flush
    kit.box(0x5a4330, x, x + 0.35, 0.17, 0.21, -113.6, -110.4);
  }
  for (const z of [-112.9, -111.1]) kit.box(0x55595e, -113, 168, 0.19, 0.27, z - 0.06, z + 0.06);
  // Platform with its safety line and canopy.
  kit.flat(0xd8cfc0, { minX: -16, maxX: 56, minZ: -108.4, maxZ: -101 }, 0.19);
  kit.box(0xe6b832, -16, 56, 0.19, 0.2, -108.2, -107.8);
  for (let x = -6; x <= 40; x += 9.2) {
    kit.post(0x33373d, x, -103.5, GROUND, 3.8, 0.12);
    kit.solid('PROP_CanopyPost', x - 0.2, x + 0.2, -103.7, -103.3, 3);
  }
  kit.box(0x2c6e7a, -8, 42, 3.8, 4.05, -107, -101);
  kit.building('BLD_RailwayStation', 0xd9a066, 0x8a3b2a, -4, 32, -96, -84, 2);
  kit.door(14, -96, -1, 4);
  kit.door(14, -84, 1, 4);
  // Clock tower.
  kit.building('BLD_StationClock', 0xc98d54, 0x8a3b2a, 32, 37, -92, -87, 4);
  kit.add(0xf5f1e6, new CylinderGeometry(1.4, 1.4, 0.15, 20).rotateX(Math.PI / 2).translate(34.5, 11.6, -87));
  // Train: a locomotive and three carriages standing at the platform.
  for (let i = 0; i < 4; i++) {
    const x = -6 + i * 13;
    const body = i === 3 ? 0xc4452f : 0x2c6e7a;
    kit.box(0x2b2f33, x, x + 12, 0.35, 0.8, -113.3, -110.7);
    kit.box(body, x, x + 12, 0.8, 3.4, -113.4, -110.6);
    kit.box(0xf0e9d6, x + 0.2, x + 11.8, 3.4, 3.65, -113.2, -110.8);
    for (let w = 1; w < 11; w += 2.4) kit.box(0x35586b, x + w, x + w + 1.4, 1.9, 2.8, -113.46, -110.54);
    kit.solid('PROP_Train', x, x + 12, -113.4, -110.6, 3.6);
  }
  // Level crossing barriers, raised.
  for (const x of [-43.1, -31.2]) {
    for (const z of [-116.5, -107.5]) {
      kit.post(0x33373d, x, z, GROUND, 1.3, 0.14);
      kit.box(0xc4452f, x - 0.08, x + 0.08, 1.3, 4.6, z - 0.08, z + 0.08);
    }
  }
}

function airfield(kit: Kit) {
  const white = 0xf0e9d6, yellow = 0xe6b832, tar = 0x3c3f44, concrete = 0x9a9ca0;
  kit.flat(tar, RUNWAY, 0.18);
  kit.flat(concrete, TAXIWAY, 0.17);
  for (const link of CONNECTORS) kit.flat(concrete, link, 0.172);
  kit.flat(concrete, APRON, 0.168);
  const mid = (RUNWAY.minZ + RUNWAY.maxZ) / 2;
  // Centre line, edge lines, the bars at each threshold and the touchdown zones.
  for (let x = RUNWAY.minX + 45; x < RUNWAY.maxX - 45; x += 24) kit.box(white, x, x + 12, 0.18, 0.19, mid - 0.45, mid + 0.45);
  for (const z of [RUNWAY.minZ + 1, RUNWAY.maxZ - 1.6]) kit.box(white, RUNWAY.minX + 2, RUNWAY.maxX - 2, 0.18, 0.19, z, z + 0.6);
  for (let z = RUNWAY.minZ + 3; z < RUNWAY.maxZ - 3; z += 3) {
    kit.box(white, RUNWAY.minX + 5, RUNWAY.minX + 25, 0.18, 0.19, z, z + 1.5);
    kit.box(white, RUNWAY.maxX - 25, RUNWAY.maxX - 5, 0.18, 0.19, z, z + 1.5);
  }
  for (const x of [RUNWAY.minX + 70, RUNWAY.maxX - 90]) {
    for (const side of [-7, 4]) kit.box(white, x, x + 20, 0.18, 0.19, mid + side, mid + side + 3);
  }
  // Lights down both edges, with coloured ones at the ends.
  for (let x = RUNWAY.minX; x <= RUNWAY.maxX; x += 25) {
    const color = x === RUNWAY.minX ? 0xc4452f : x + 25 > RUNWAY.maxX ? 0x4fbf6a : 0xffe6a8;
    for (const z of [RUNWAY.minZ - 1.2, RUNWAY.maxZ + 1.2]) kit.post(color, x, z, GROUND, 0.5, 0.18, 6);
  }
  // Yellow guide lines: along the taxiway, up each link and into each stand.
  const lane = (TAXIWAY.minZ + TAXIWAY.maxZ) / 2;
  kit.box(yellow, TAXIWAY.minX + 2, TAXIWAY.maxX - 2, 0.17, 0.182, lane - 0.2, lane + 0.2);
  for (const link of CONNECTORS) {
    const x = (link.minX + link.maxX) / 2;
    kit.box(yellow, x - 0.2, x + 0.2, 0.17, 0.184, mid, lane);
  }
  for (const x of STANDS) {
    kit.box(yellow, x - 0.2, x + 0.2, 0.168, 0.182, lane, STAND_Z + 14);
    kit.box(yellow, x - 3, x + 3, 0.168, 0.182, STAND_Z + 14, STAND_Z + 14.6);
  }
}

/** A boarding bridge from the terminal wall to the side of a parked aircraft's nose. */
function jetBridge(kit: Kit, stand: number, wall: number) {
  const x = stand + 3;
  const end = STAND_Z + 9;
  kit.box(0xd5d9dc, x, x + 2.6, 3.4, 6, end, wall);
  kit.box(0x35586b, x + 2.55, x + 2.65, 4.3, 5.3, end + 2, wall - 1);
  kit.box(0x2b2f33, x - 0.9, x, 3.4, 5.7, end, end + 2.4);
  for (const z of [end + 3, end + 16]) {
    kit.post(0x55606a, x + 1.3, z, GROUND, 3.4, 0.25);
    kit.box(0x2b2f33, x + 0.3, x + 2.3, GROUND, 0.8, z - 0.5, z + 0.5);
    kit.solid('PROP_JetBridge', x + 0.3, x + 2.3, z - 0.6, z + 0.6, 3.4);
  }
}

/** The terminal, open inside: check-in to the south, security, then the departure lounge. */
function terminal(kit: Kit) {
  const wall = 0xe9e4da, glass = 0x35586b, dark = 0x33373d, seat = 0x2c6e7a;
  const { minX, maxX, minZ, maxZ } = TERMINAL;
  // Walls are built to window-sill height here; `Airfield` adds the rest, which lifts away.
  const top = 2.2;
  const stretch = (x0: number, x1: number, z0: number, z1: number) => {
    kit.box(wall, x0, x1, GROUND, top, z0, z1);
    kit.solid('BLD_TerminalWall', x0, x1, z0, z1, top);
  };
  kit.flat(0xd8d2c4, TERMINAL, 0.19);
  // South wall with its two entrances.
  let from = minX;
  for (const [x, width] of [[8, 6], [30, 4]]) {
    stretch(from, x - width / 2, maxZ - 0.5, maxZ);
    from = x + width / 2;
  }
  stretch(from, maxX, maxZ - 0.5, maxZ);
  stretch(minX, maxX, minZ, minZ + 0.5);
  stretch(minX, minX + 0.5, minZ + 0.5, maxZ - 0.5);
  stretch(maxX - 0.5, maxX, minZ + 0.5, maxZ - 0.5);
  for (let x = minX + 2; x < maxX - 3; x += 4) {
    kit.box(glass, x, x + 2, 1, 1.9, minZ - 0.06, minZ + 0.56);
    if (Math.abs(x + 1 - 8) > 5 && Math.abs(x + 1 - 30) > 4) kit.box(glass, x, x + 2, 1, 1.9, maxZ - 0.56, maxZ + 0.06);
  }
  // The gate doors.
  for (const x of STANDS.slice(1)) kit.box(dark, x + 3.1, x + 5.5, GROUND, 2.15, minZ + 0.5, minZ + 0.6);
  // Security: a glass screen with one way through, under an arch.
  const { z, gap } = SECURITY;
  for (const [x0, x1] of [[minX + 0.5, gap.minX], [gap.maxX, maxX - 0.5]]) {
    kit.box(0x8fb7c4, x0, x1, GROUND, 2, z - 0.1, z + 0.1);
    kit.box(dark, x0, x1, 2, 2.1, z - 0.12, z + 0.12);
    kit.solid('PROP_SecurityScreen', x0, x1, z - 0.2, z + 0.2, 2);
  }
  for (const x of [gap.minX, gap.maxX - 0.3]) kit.box(dark, x, x + 0.3, GROUND, 2.7, z - 0.4, z + 0.4);
  kit.box(0x4fbf6a, gap.minX, gap.maxX, 2.7, 3, z - 0.4, z + 0.4);
  // Check-in counter, with a screen at each position and the baggage belt behind.
  kit.box(seat, DESK.minX, DESK.maxX, GROUND, 1.2, DESK.minZ, DESK.maxZ);
  kit.box(wall, DESK.minX - 0.1, DESK.maxX + 0.1, 1.2, 1.3, DESK.minZ - 0.1, DESK.maxZ + 0.1);
  for (let x = DESK.minX + 1.2; x < DESK.maxX; x += 3) kit.box(dark, x, x + 0.8, 1.3, 1.9, DESK.minZ + 0.2, DESK.minZ + 0.35);
  kit.box(dark, DESK.minX, DESK.maxX, GROUND, 0.6, DESK.minZ - 2.2, DESK.minZ - 1.4);
  kit.solid('PROP_CheckIn', DESK.minX, DESK.maxX, DESK.minZ, DESK.maxZ, 1.3);
  kit.solid('PROP_BaggageBelt', DESK.minX, DESK.maxX, DESK.minZ - 2.2, DESK.minZ - 1.4, 0.6);
  // Frame of the departures board over the desk; `AirportDressing` letters it.
  kit.box(dark, DESK.minX + 0.4, DESK.maxX - 0.4, 2.5, 5.3, DESK.minZ - 2.6, DESK.minZ - 2.45);
  for (const x of [DESK.minX + 0.6, DESK.maxX - 0.6]) kit.post(dark, x, DESK.minZ - 2.52, GROUND, 2.6, 0.08);
  // Baggage carousel in the arrivals corner.
  kit.box(0x55606a, CAROUSEL.x - 3.8, CAROUSEL.x + 3.8, GROUND, 0.7, CAROUSEL.z - 2.2, CAROUSEL.z + 2.2);
  kit.box(dark, CAROUSEL.x - 2.2, CAROUSEL.x + 2.2, 0.7, 1.2, CAROUSEL.z - 0.7, CAROUSEL.z + 0.7);
  kit.solid('PROP_Carousel', CAROUSEL.x - 3.8, CAROUSEL.x + 3.8, CAROUSEL.z - 2.2, CAROUSEL.z + 2.2, 0.7);
  for (const b of BENCHES) {
    kit.box(dark, b.x - 2.4, b.x + 2.4, GROUND, 0.55, b.z - 0.15, b.z + 0.15);
    for (let x = b.x - 2.4; x < b.x + 2; x += 1) {
      kit.box(seat, x + 0.1, x + 0.9, 0.55, 0.68, b.z - 0.45, b.z + 0.4);
      kit.box(seat, x + 0.1, x + 0.9, 0.68, 1.35, b.z - 0.55, b.z - 0.42);
    }
    kit.solid('PROP_Bench', b.x - 2.5, b.x + 2.5, b.z - 0.6, b.z + 0.5, 1.2);
  }
  for (const [x, at] of [[-24, -155], [14, -163], [52, -155], [28, -176]]) {
    kit.post(0x55606a, x, at, GROUND, 1.1, 0.35, 10);
    kit.solid('PROP_Bin', x - 0.4, x + 0.4, at - 0.4, at + 0.4, 1.1);
  }
}

/** Contributor Island's strip: a short runway, an apron and a shelter. */
function airstrip(kit: Kit) {
  const white = 0xf0e9d6, yellow = 0xe6b832, concrete = 0x9a9ca0;
  ground(kit, ISLAND_STRIP, 0x8fa872);
  ground(kit, ISLAND_APRON, 0x8fa872);
  kit.flat(0x3c3f44, { minX: 354, maxX: 498, minZ: 22, maxZ: 38 }, 0.18);
  kit.flat(concrete, { minX: 372, maxX: 412, minZ: 38, maxZ: 80 }, 0.17);
  for (let x = 368; x < 484; x += 16) kit.box(white, x, x + 8, 0.18, 0.19, 29.6, 30.4);
  for (let x = 354; x <= 498; x += 18) for (const z of [21, 39.5]) kit.post(0xffe6a8, x, z, GROUND, 0.5, 0.16, 6);
  kit.box(yellow, ISLAND_STAND.x - 0.2, ISLAND_STAND.x + 0.2, 0.17, 0.182, 42, ISLAND_STAND.z + 14);
  // Waiting shelter and windsock.
  const { x, z } = ISLAND_BOARD;
  for (const dx of [-8, -4]) for (const dz of [-2, 2]) kit.post(0x7a5533, x + dx, z + dz, GROUND, 2.9, 0.14);
  kit.box(0xc4452f, x - 8.6, x - 3.4, 2.9, 3.1, z - 2.6, z + 2.6);
  kit.box(0x2c6e7a, x - 7.6, x - 4.4, 0.55, 0.7, z - 0.4, z + 0.4);
  kit.solid('PROP_Shelter', x - 7.6, x - 4.4, z - 0.5, z + 0.5, 0.7);
  kit.post(0x33373d, 440, 48, GROUND, 6, 0.1);
  kit.add(0xe07b2a, new ConeGeometry(0.5, 2.6, 8).rotateZ(-Math.PI / 2).translate(441.4, 5.8, 48));
}

/** The road bridge to Contributor Island: deck, piers, rails and two cable towers. */
function bridge(kit: Kit) {
  const deck = 0x4a4d52, concrete = 0xc9c6bd, rail = 0x2c6e7a, tower = 0xc4452f;
  BRIDGE.forEach((span) => {
    kit.box(concrete, span.minX, span.maxX, -0.5, 0.17, span.minZ, span.maxZ);
    kit.flat(deck, span, 0.185);
    const along = span.maxX - span.minX > span.maxZ - span.minZ;
    const [from, to] = along ? [span.minX, span.maxX] : [span.minZ, span.maxZ];
    const [low, high] = along ? [span.minZ, span.maxZ] : [span.minX, span.maxX];
    // Piers down into the sea.
    for (let at = from + 10; at < to - 4; at += 18) {
      if (along) kit.box(concrete, at - 0.9, at + 0.9, -4, -0.5, low + 1.5, high - 1.5);
      else kit.box(concrete, low + 1.5, high - 1.5, -4, -0.5, at - 0.9, at + 0.9);
    }
  });
  for (const corner of BRIDGE_CORNERS) {
    kit.box(concrete, corner.minX, corner.maxX, -0.5, 0.17, corner.minZ, corner.maxZ);
    kit.flat(deck, corner, 0.185);
  }
  const railing = (x0: number, z0: number, x1: number, z1: number) => {
    kit.box(rail, Math.min(x0, x1) - 0.08, Math.max(x0, x1) + 0.08, 1, 1.12, Math.min(z0, z1) - 0.08, Math.max(z0, z1) + 0.08);
    const length = Math.hypot(x1 - x0, z1 - z0);
    for (let at = 0; at <= length; at += 3) {
      kit.post(rail, x0 + ((x1 - x0) * at) / length, z0 + ((z1 - z0) * at) / length, GROUND, 1.06, 0.07, 5);
    }
  };
  // Rails down both sides of the road, and round the outside of the filled corners.
  const [out, south, inward] = BRIDGE;
  const [first, second] = BRIDGE_CORNERS;
  railing(out.minX, out.minZ, out.maxX - 0.2, out.minZ);
  railing(out.minX, out.maxZ, first.minX, out.maxZ);
  railing(first.minX, first.minZ, first.minX, first.maxZ);
  railing(first.minX, first.maxZ, first.maxX, first.maxZ);
  railing(south.minX, first.maxZ, south.minX, south.maxZ);
  railing(south.maxX, south.minZ, south.maxX, second.minZ);
  railing(second.maxX, second.minZ, second.minX, second.minZ);
  railing(second.maxX, second.maxZ, second.maxX, second.minZ);
  railing(second.maxX, inward.minZ, inward.maxX, inward.minZ);
  railing(south.minX, inward.maxZ, inward.maxX, inward.maxZ);
  // Cable towers over the long span, outside the roadway.
  const long = BRIDGE[0];
  const top = 26;
  for (const x of [215, 300]) {
    for (const z of [long.minZ - 0.8, long.maxZ + 0.8]) {
      kit.box(tower, x - 0.6, x + 0.6, -4, top, z - 0.5, z + 0.5);
      for (let reach = 7; reach <= 42; reach += 7) {
        for (const dir of [-1, 1]) {
          const length = Math.hypot(reach, top - 2);
          kit.add(0xd5d9dc, new BoxGeometry(length, 0.12, 0.12).rotateZ(-dir * Math.atan2(top - 2, reach))
            .translate(x + (dir * reach) / 2, (top + 2) / 2 - 0.5, z));
        }
      }
    }
    kit.box(tower, x - 0.6, x + 0.6, top - 1.5, top, long.minZ - 0.8, long.maxZ + 0.8);
  }
}

/** Ground and collision for the licensed props; `Scenery.ts` draws them once they load. */
function scenery(kit: Kit) {
  ground(kit, WEST_PARK_LAND, 0x6f9a52);
  for (const [x, z] of Object.values(TREES).flat()) kit.solid('PROP_Tree', x - 0.3, x + 0.3, z - 0.3, z + 0.3, 3);
  for (const [x, z] of PARKED_BIKES) kit.solid('PROP_Bike', x - 0.5, x + 0.5, z - 0.5, z + 0.5, 1.2);
}

function airport(kit: Kit) {
  ground(kit, AIRPORT_LAND, 0x8fa872);
  airfield(kit);
  // Forecourt, where passengers arrive.
  kit.flat(0xc4beb2, { minX: -45, maxX: 70, minZ: -172, maxZ: -135 }, 0.165);
  terminal(kit);
  // A low gate pier reaches along to the outer stand.
  kit.building('BLD_GatePier', 0xe9e4da, 0x2c6e7a, STANDS[0], TERMINAL.minX - 0.5, TERMINAL.minZ, -168, 1);
  for (const x of STANDS) {
    jetBridge(kit, x, TERMINAL.minZ);
  }
  // The aircraft that stays parked at gate A.
  kit.solid('PROP_Plane', STANDS[0] - 2, STANDS[0] + 2, STAND_Z - 16, STAND_Z + 16, 3.5);
  // Control tower.
  const { x, z } = TOWER;
  kit.post(0xd9d4c8, x, z, GROUND, 24, 2.4, 14);
  kit.add(0x35586b, new CylinderGeometry(4.4, 3.2, 3.6, 14).translate(x, 25.8, z));
  kit.add(0xc4452f, new ConeGeometry(4.8, 1.8, 14).translate(x, 28.5, z));
  kit.post(0x33373d, x, z, 29, 33, 0.12);
  kit.solid('BLD_ControlTower', x - 2.4, x + 2.4, z - 2.4, z + 2.4, 24);
  // Hangars, open to the apron.
  for (const at of HANGARS) {
    for (const side of [at, at + 39]) {
      kit.box(0x8e9aa3, side, side + 1, GROUND, 11, -190, -160);
      kit.solid('BLD_Hangar', side, side + 1, -190, -160, 11);
    }
    kit.box(0x8e9aa3, at, at + 40, GROUND, 11, -161, -160);
    kit.solid('BLD_HangarBack', at, at + 40, -161, -160, 11);
    kit.box(0x55606a, at - 0.5, at + 40.5, 11, 12, -190.5, -159.5);
  }
  // Fire station with its two tenders, and the fuel farm.
  kit.building('BLD_FireStation', 0xc4452f, 0x55606a, 114, 138, -184, -168, 2);
  for (const bay of [120, 128]) kit.door(bay, -184, -1, 4);
  for (const at of [118, 127]) {
    kit.box(0xc4452f, at, at + 3, 0.9, 3, -196, -188);
    kit.box(0x35586b, at + 0.1, at + 2.9, 2, 2.8, -196.1, -194);
    for (const wz of [-194.5, -189.5]) kit.box(0x1f2124, at - 0.1, at + 3.1, GROUND, 1.1, wz - 0.6, wz + 0.6);
    kit.solid('PROP_FireTender', at, at + 3, -196, -188, 3);
  }
  for (const at of [158, 172, 186]) {
    kit.post(0xd9d4c8, at, -180, GROUND, 7, 5, 16);
    kit.post(0xe07b2a, at, -180, 7, 7.4, 5.1, 16);
    kit.solid('PROP_FuelTank', at - 5, at + 5, -185, -175, 7);
  }
  // Perimeter fence between the roadside and the airfield.
  for (const [from, to] of [[-298, -172], [204, 248]]) {
    for (let fx = from; fx <= to; fx += 4) kit.post(0x55606a, fx, -150, GROUND, 2.2, 0.08, 5);
    for (const y of [1.1, 1.9]) kit.box(0x8e9aa3, from, to, y, y + 0.08, -150.04, -149.96);
    kit.solid('PROP_Fence', from, to, -150.2, -149.8, 2.2);
  }
  // Windsock.
  kit.post(0x33373d, 150, -282, GROUND, 6, 0.1);
  kit.add(0xe07b2a, new ConeGeometry(0.5, 2.6, 8).rotateZ(-Math.PI / 2).translate(151.4, 5.8, -282));
}

/** The surface of one mound: a flat sheet lifted to the height walking uses. */
function mound(kit: Kit, m: Mound, color: number) {
  kit.add(color, moundSurface(m, GROUND));
}

function beach(kit: Kit) {
  ground(kit, BEACH_LAND, 0xead9a8);
  for (const dune of BEACH_DUNES) mound(kit, dune, 0xe2cf98);
  // Sand under the town's south edge, where the city models stop short of the beach.
  kit.box(0xead9a8, -18, 55.8, -0.8, 0.12, 14, BEACH_LAND.minZ);
  // Boardwalk along the town edge; the coastline carries the sand down to the water.
  kit.flat(0xb88b5a, { minX: -112, maxX: 55.8, minZ: 22.4, maxZ: 26.4 }, 0.18);
  const colors = [0xc4452f, 0x2c6e7a, 0xd99b26, 0x6b8f4e];
  let n = 0;
  for (let x = -100; x <= 44; x += 16) {
    const z = 44 + (n % 3) * 4;
    const color = colors[n % colors.length];
    kit.post(0xf0e9d6, x, z, GROUND, 2.6, 0.07);
    kit.add(color, new ConeGeometry(2, 0.8, 10).translate(x, 2.9, z));
    for (const dx of [-1.5, 0.6]) {
      kit.box(0xf0e9d6, x + dx, x + dx + 0.9, 0.35, 0.5, z - 0.3, z + 1.8);
      kit.box(color, x + dx, x + dx + 0.9, 0.5, 0.56, z - 0.25, z + 1.75);
    }
    n++;
  }
  // Huts, lifeguard tower and volleyball net.
  for (let i = 0; i < 5; i++) {
    const x = -104 + i * 6;
    kit.building('BLD_BeachHut', colors[i % colors.length], 0xf0e9d6, x, x + 4, 29, 33, 1);
    kit.door(x + 2, 33, 1, 1.2);
  }
  for (const [dx, dz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) kit.post(0x7a5533, 26 + dx, 54 + dz, GROUND, 2.8, 0.14);
  kit.box(0xf0e9d6, 24, 28, 2.8, 3.1, 52, 56);
  kit.box(0xc4452f, 24.5, 27.5, 3.1, 4.9, 52.5, 54.5);
  kit.box(0xf0e9d6, 23.6, 28.4, 4.9, 5.15, 52, 56);
  kit.solid('PROP_LifeguardTower', 24.3, 27.7, 52.3, 55.7, 3);
  for (const x of [-52, -40]) kit.post(0x33373d, x, 50, GROUND, 2.5, 0.08);
  kit.box(0xf5f5f0, -52, -40, 1.6, 2.4, 49.98, 50.02);
  for (let x = -108; x <= 48; x += 13) kit.palm(x, 27.8);
}

function port(kit: Kit) {
  ground(kit, PORT_LAND, 0xa9a59c);
  kit.building('BLD_PortWarehouse', 0xb9745a, 0x55606a, 136, 164, -68, -52, 2);
  kit.door(150, -52, 1, 6);
  kit.building('BLD_HarbourOffice', 0xe9e4da, 0x2c6e7a, 82, 96, -34, -24, 2);
  kit.door(89, -24, 1);
  // Container stacks.
  const colors = [0xc4452f, 0x2c6e7a, 0xd99b26, 0x6b8f4e, 0x7a8699];
  for (let row = 0; row < 2; row++) {
    for (let i = 0; i < 5; i++) {
      const x = 98 + i * 7.4;
      const z = -66 + row * 8;
      const tall = 1 + ((i + row) % 3);
      for (let h = 0; h < tall; h++) kit.box(colors[(i + h + row * 2) % colors.length], x, x + 6, GROUND + h * 2.6, GROUND + h * 2.6 + 2.55, z, z + 2.5);
      kit.solid('PROP_Containers', x, x + 6, z, z + 2.5, tall * 2.6);
    }
  }
  // Two gantry cranes on the quay.
  for (const x of [128, 148]) {
    for (const dx of [-4, 4]) for (const z of [-22, -14]) {
      kit.box(0xe6b832, x + dx - 0.35, x + dx + 0.35, GROUND, 13, z - 0.35, z + 0.35);
      kit.solid('PROP_CraneLeg', x + dx - 0.4, x + dx + 0.4, z - 0.4, z + 0.4, 3);
    }
    kit.box(0xe6b832, x - 4.5, x + 4.5, 13, 14, -23, -13);
    kit.box(0xe6b832, x - 0.6, x + 0.6, 14, 15, -28, 4);
    kit.box(0x33373d, x - 0.05, x + 0.05, 7, 14, -0.05, 0.05);
    kit.box(0x2c6e7a, x - 2.5, x + 2.5, 5, 7, -1.2, 1.2);
  }
  // Cargo ship alongside.
  kit.box(0x33373d, 126, 166, -0.6, 2.4, -7, 5);
  kit.box(0xc4452f, 126, 166, -0.6, 0.4, -7.05, 5.05);
  kit.box(0xf0e9d6, 157, 164, 2.4, 8, -5, 3);
  for (let i = 0; i < 4; i++) kit.box(colors[i], 128 + i * 7, 134 + i * 7, 2.4, 5, -5.5, 3.5);
  // Lighthouse.
  for (let i = 0; i < 5; i++) kit.post(i % 2 ? 0xc4452f : 0xf5f5f0, 166, -34, GROUND + i * 3, GROUND + (i + 1) * 3, 2.4 - i * 0.25, 16);
  kit.post(0xffe6a8, 166, -34, 15.2, 16.8, 1, 12);
  kit.add(0x33373d, new ConeGeometry(1.5, 1.4, 12).translate(166, 17.5, -34));
  kit.solid('BLD_Lighthouse', 163.6, 168.4, -36.4, -31.6, 15);
}

/** The piers of the harbour, the ferry and the boats moored between them. */
function harbour(kit: Kit) {
  for (const pier of HARBOUR_PIERS) {
    kit.box(0xb88b5a, pier.minX, pier.maxX, -0.05, GROUND, pier.minZ, pier.maxZ);
    for (let z = pier.minZ + 2; z < pier.maxZ; z += 5) {
      for (const x of [pier.minX + 0.3, pier.maxX - 0.3]) kit.post(0x6d4b2f, x, z, -1, 0.75, 0.2);
    }
  }
  kit.boat(99.5, 4, 0xc4452f, 6, true);
  kit.boat(109, 8, 0x2c6e7a, 6, true);
  kit.boat(113, 2, 0xd99b26, 5, false);
  kit.boat(123, 9, 0x6b8f4e, 5, true);
}

/** Width of the pale shallows off the coast. */
const SHALLOWS = 6;
const SEA_BED = -0.8;

type Corner = [number, number, number];

/** A four-cornered face, wound so that it is seen from the side `facing` points to. */
function face(a: Corner, b: Corner, c: Corner, d: Corner, facing: Corner): BufferGeometry {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const dot = (uy * vz - uz * vy) * facing[0] + (uz * vx - ux * vz) * facing[1] + (ux * vy - uy * vx) * facing[2];
  const [q, s] = dot >= 0 ? [b, d] : [d, b];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([a, q, c, a, c, s].flat(), 3));
  geometry.computeVertexNormals();
  geometry.setAttribute('uv', new Float32BufferAttribute(new Array(12).fill(0), 2));
  return geometry;
}

/** The irregular coast around both islands: sand, the bank down to the sea bed and shallows. */
function coastline(kit: Kit) {
  for (const shore of SHORES) {
    const [ox, oz] = shorePoint(shore, 0, 1);
    const [bx, bz] = shorePoint(shore, 0, 0);
    const seaward: Corner = [ox - bx, 0, oz - bz];
    const at = (along: number, out: number, y: number): Corner => {
      const [x, z] = shorePoint(shore, along, out);
      return [x, y, z];
    };
    for (let i = 1; i < shore.points.length; i++) {
      const [a, ra] = shore.points[i - 1];
      const [b, rb] = shore.points[i];
      kit.add(0xead9a8, face(at(a, 0, GROUND), at(b, 0, GROUND), at(b, rb, GROUND), at(a, ra, GROUND), [0, 1, 0]));
      kit.add(0x8a8378, face(at(a, ra, SEA_BED), at(b, rb, SEA_BED), at(b, rb, GROUND), at(a, ra, GROUND), seaward));
      kit.add(0x78c3c6, face(at(a, ra, -0.27), at(b, rb, -0.27), at(b, rb + SHALLOWS, -0.27), at(a, ra + SHALLOWS, -0.27), [0, 1, 0]));
    }
  }
}

const DISTRICTS: District[] = [
  { name: 'Coastline', build: coastline },
  { name: 'HospitalDistrict', build: hospital },
  { name: 'RailwayDistrict', build: railway },
  { name: 'AirportDistrict', build: airport },
  { name: 'IslandAirstrip', build: airstrip },
  { name: 'Bridge', build: bridge },
  { name: 'Scenery', build: scenery },
  { name: 'BeachDistrict', build: beach },
  { name: 'PortDistrict', build: port },
  { name: 'Harbour', build: harbour },
];

/** One material for all district parts: each vertex carries its own colour. */
const painted = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
/** Colour of a silhouette whose building did not name one. */
const FAR_GREY = 0xb9b6ae;

function paint(geometry: BufferGeometry, color: number): BufferGeometry {
  // Parts merge across colours, so all must carry the same attributes; the material has no map.
  geometry.deleteAttribute('uv');
  const { r, g, b } = new Color(color);
  const count = geometry.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colors.set([r, g, b], i * 3);
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}

function merged(name: string, geometries: BufferGeometry[], shadows: boolean): Mesh {
  const mesh = new Mesh(mergeGeometries(geometries), painted);
  geometries.forEach((g) => g.dispose());
  mesh.name = name;
  mesh.receiveShadow = shadows;
  mesh.castShadow = shadows;
  return mesh;
}

/**
 * Builds the outer districts. Returns what blocks movement and what the camera stays out of,
 * and the chunks a `WorldStreamer` shows and hides: everything raised above the ground.
 */
export function buildDistricts(scene: Object3D): {
  group: Group;
  solids: Solid[];
  collisionRoots: Object3D[];
  cameraRoots: Object3D[];
  chunks: Chunk<Mesh>[];
} {
  const group = new Group();
  group.name = 'OuterDistricts';
  const collision = new Group();
  collision.name = 'DistrictCollision';
  const solids: Solid[] = [];
  const hidden = new MeshStandardMaterial();
  const raised = new Map<string, BufferGeometry[]>();
  for (const district of DISTRICTS) {
    const kit = new Kit();
    district.build(kit);
    for (const r of [...DISTRICT_ROADS, ...ROAD_PADS]) {
      // Each road is drawn by the district its middle lies in.
      const x = (r.minX + r.maxX) / 2;
      const z = (r.minZ + r.maxZ) / 2;
      const owner = z < RAILWAY_LAND.minZ ? 'AirportDistrict' : z < -70 ? 'RailwayDistrict' : x > 0 ? 'PortDistrict' : 'HospitalDistrict';
      if (owner !== district.name) continue;
      if (ROAD_PADS.includes(r)) kit.flat(0x4a4d52, r, 0.185);
      else road(kit, r);
    }
    const flat: BufferGeometry[] = [];
    for (const [color, geometries] of kit.parts) {
      for (const geometry of geometries) {
        paint(geometry, color);
        geometry.computeBoundingBox();
        const { min, max } = geometry.boundingBox!;
        if (max.y <= GROUND_TOP) {
          flat.push(geometry);
          continue;
        }
        const key = chunkKey((min.x + max.x) / 2, (min.z + max.z) / 2);
        const list = raised.get(key) ?? [];
        list.push(geometry);
        raised.set(key, list);
      }
    }
    if (flat.length) group.add(merged(district.name, flat, true));
    solids.push(...kit.solids);
  }

  const chunks = new Map<string, Chunk<Mesh>>();
  const chunkAt = (key: string): Chunk<Mesh> => {
    let chunk = chunks.get(key);
    if (!chunk) {
      const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
      chunk = { key, bounds, detail: null, silhouette: null, solids: [] };
      chunks.set(key, chunk);
    }
    return chunk;
  };
  const cover = ({ bounds }: Chunk, minX: number, maxX: number, minZ: number, maxZ: number) => {
    bounds.minX = Math.min(bounds.minX, minX);
    bounds.maxX = Math.max(bounds.maxX, maxX);
    bounds.minZ = Math.min(bounds.minZ, minZ);
    bounds.maxZ = Math.max(bounds.maxZ, maxZ);
  };
  for (const [key, geometries] of raised) {
    const mesh = merged(`Chunk_${key}`, geometries, true);
    mesh.geometry.computeBoundingBox();
    const { min, max } = mesh.geometry.boundingBox!;
    const chunk = chunkAt(key);
    cover(chunk, min.x, max.x, min.z, max.z);
    chunk.detail = mesh;
    group.add(mesh);
  }

  const far = new Map<string, BufferGeometry[]>();
  for (const s of solids) {
    // Split large footprints into boxes that navigation and physics will take.
    const nx = Math.ceil((s.maxX - s.minX) / HULL);
    const nz = Math.ceil((s.maxZ - s.minZ) / HULL);
    const w = (s.maxX - s.minX) / nx;
    const d = (s.maxZ - s.minZ) / nz;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const hull = new Mesh(new BoxGeometry(w, s.height - GROUND, d), hidden);
        hull.position.set(s.minX + w * (i + 0.5), (s.height + GROUND) / 2, s.minZ + d * (j + 0.5));
        hull.name = s.name;
        hull.visible = false;
        collision.add(hull);
        const chunk = chunkAt(chunkKey(hull.position.x, hull.position.z));
        cover(chunk, s.minX + w * i, s.minX + w * (i + 1), s.minZ + d * j, s.minZ + d * (j + 1));
        chunk.solids.push(hull);
      }
    }
    if (s.name.startsWith('BLD_')) {
      const key = chunkKey((s.minX + s.maxX) / 2, (s.minZ + s.maxZ) / 2);
      const box = new BoxGeometry(s.maxX - s.minX, s.height - GROUND, s.maxZ - s.minZ)
        .translate((s.minX + s.maxX) / 2, (s.height + GROUND) / 2, (s.minZ + s.maxZ) / 2)
        .toNonIndexed();
      const list = far.get(key) ?? [];
      list.push(paint(box, s.color ?? FAR_GREY));
      far.set(key, list);
    }
  }
  for (const [key, geometries] of far) {
    const mesh = merged(`Silhouette_${key}`, geometries, false);
    mesh.visible = false;
    chunkAt(key).silhouette = mesh;
    group.add(mesh);
  }
  group.add(collision);
  scene.add(group);
  const cameraRoots = collision.children.filter((h) => h.name.startsWith('BLD_'));
  return { group, solids, collisionRoots: [collision], cameraRoots, chunks: [...chunks.values()] };
}

/** Boxes standing in for the ferry until its model loads; its length runs along z. */
export function buildFerry(): Group {
  const kit = new Kit();
  kit.box(0xf5f5f0, -3.5, 3.5, -0.4, 1.4, -9, 9);
  kit.box(0x2c6e7a, -3.55, 3.55, 0.4, 0.8, -9.05, 9.05);
  // The cabin is hollow, so that it can be seen into and out of.
  const doorMin = FERRY_DOOR.z - FERRY_DOOR.width / 2;
  const doorMax = FERRY_DOOR.z + FERRY_DOOR.width / 2;
  for (const [minX, maxX] of [[-2.5, -2.35], [2.35, 2.5]]) {
    kit.box(0xf5f5f0, minX, maxX, 1.4, 2.3, -5, doorMin);
    kit.box(0xf5f5f0, minX, maxX, 1.4, 2.3, doorMax, 5);
    for (const z of [-5, -3, -1, 1, 3.3, 4.8]) kit.box(0xf5f5f0, minX, maxX, 2.3, 3.5, z, z + 0.2);
    kit.box(0x2c6e7a, minX, maxX, 3.5, 3.8, -5, 5);
  }
  for (const [minZ, maxZ] of [[-5, -4.85], [4.85, 5]]) {
    kit.box(0xf5f5f0, -2.35, 2.35, 1.4, 2.3, minZ, maxZ);
    for (const x of [-1.6, 0, 1.6]) kit.box(0xf5f5f0, x - 0.1, x + 0.1, 2.3, 3.5, minZ, maxZ);
    kit.box(0x2c6e7a, -2.35, 2.35, 3.5, 3.8, minZ, maxZ);
  }
  kit.box(0xf5f5f0, -2.6, 2.6, 3.8, 3.95, -5.1, 5.1);
  // Benches: the passenger's and one like it.
  for (const z of [FERRY_SEAT.z, -FERRY_SEAT.z]) kit.box(0x35586b, -1.3, 1.3, 1.4, 1.85, z - 0.25, z + 0.25);
  kit.post(0xc4452f, 0, -3, 3.95, 5.9, 0.6, 10);
  const group = new Group();
  group.name = 'PLACEHOLDER_Ferry';
  group.add(...kit.meshes());
  const { hinge, foot } = FERRY_GANGWAY;
  const length = Math.hypot(foot.x - hinge.x, hinge.y - foot.y);
  for (const [name, side] of [['Left', -1], ['Right', 1]] as const) {
    const ramp = new Kit();
    ramp.box(0xb88b5a, side < 0 ? -length : 0, side < 0 ? 0 : length, -0.08, 0, -0.6, 0.6);
    const gangway = new Group();
    gangway.name = `Ferry_Gangway_${name}`;
    gangway.position.set(side * hinge.x, hinge.y, hinge.z);
    gangway.add(...ramp.meshes());
    group.add(gangway);
  }
  return group;
}

import { VEHICLE_MODEL_SCALE } from '../world/scale.ts';
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Vector3, type Object3D } from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AABB2D } from '../navigation/NavigationManager';
import type { VehicleSample } from '../npcs/NPCBehaviourManager';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { overlap, reach, type Footprint } from './footprint';
import { planRightOfWay, TURN_RATE, type LaneSize, type Plan } from './rightOfWay';
import { BRIDGE_ROUTE, CITY_ROAD_LANES, TOWN_ROUTE, type RoadLane } from './RoadNetwork';
import { JUNCTIONS } from '../traffic/junctions';
import {
  EW, HARD_BRAKE, laneLengths, linkLane, MODE, MODES, mustStop, SIGNAL, speedFor, STRIDE, type LaneLink,
} from '../traffic/signals';

export type VehicleKind = 'sedan' | 'hatchback' | 'van' | 'taxi' | 'schoolbus' | 'police' | 'sports' | 'coupe';

type VehicleSpec = {
  name: string;
  /** Half width, height and length of the collision box, in metres; its length runs along z. */
  halfExtents: [number, number, number];
  wheelRadius: number;
};

const CAR: [number, number, number] = [1.1, 0.8, 2.2];

export const VEHICLES: Readonly<Record<VehicleKind, VehicleSpec>> = {
  sedan: { name: 'sedan', halfExtents: CAR, wheelRadius: 0.39 },
  hatchback: { name: 'hatchback', halfExtents: CAR, wheelRadius: 0.39 },
  taxi: { name: 'taxi', halfExtents: CAR, wheelRadius: 0.43 },
  van: { name: 'van', halfExtents: CAR, wheelRadius: 0.39 },
  schoolbus: { name: 'school bus', halfExtents: [1.2, 1.35, 3.75], wheelRadius: 0.42 },
  police: { name: 'police car', halfExtents: CAR, wheelRadius: 0.33 },
  sports: { name: 'sports car', halfExtents: CAR, wheelRadius: 0.34 },
  coupe: { name: 'coupé', halfExtents: CAR, wheelRadius: 0.35 },
};

/** How much further a vehicle's nose is from its middle than a car's. */
const extraLength = (kind: VehicleKind) => VEHICLES[kind].halfExtents[2] - CAR[2];

/** Clear road a driver keeps in front of the bumper. */
const GAP = 3;

/** Further than this from the player, drivers do not stop for signals. */
const SIGNAL_RADIUS = 150;
const PICK_UP = 3.5;
/** A car left in the road this long, with someone waiting, drives off once the player is this far away. */
const ABANDONED_AFTER = 20;
const OUT_OF_SIGHT = 40;
/** How far ahead a driver asks for the way through a zone: more than they need to stop in. */
const ASK_AHEAD = 20;
/** How far along the lane a driver looks for a car left in the way, and how closely. */
const LOOK_AHEAD = 25;
const LOOK_STEP = 0.5;
/** A car in the road is at most this far from a lane; further off, it stays where it was left. */
const MAX_REJOIN = 10;

export function footprintOf(c: Pick<TrafficCar, 'kind' | 'position' | 'yaw'>): Footprint {
  const [halfWidth, , halfLength] = VEHICLES[c.kind].halfExtents;
  return { x: c.position.x, z: c.position.z, yaw: c.yaw, halfWidth, halfLength };
}

/** Each lane's lengths and its stop lines, worked out once. */
const plans = new Map<RoadLane, { lengths: number[]; links: LaneLink[] }>();
function plan(lane: RoadLane) {
  let found = plans.get(lane);
  if (!found) plans.set(lane, (found = { lengths: laneLengths(lane.waypoints), links: linkLane(lane.waypoints, JUNCTIONS) }));
  return found;
}

/** Whether `s` metres along a lane is in the stretch. */
const isWithin = (r: { from: number; to: number }, s: number) =>
  (r.from <= r.to ? s >= r.from && s <= r.to : s >= r.from || s <= r.to);

/** True on the lane itself, under a driver: not left behind, taken, or still on the way back to it. */
const following = (c: TrafficCar) => !c.occupiedByPlayer && !c.parked && !c.join;

/** Metres along its lane to where `c` is. */
function alongLane(c: TrafficCar): number {
  const { lengths } = plan(c.lane);
  const target = c.lane.waypoints[c.wpIdx];
  return lengths[c.wpIdx || c.lane.waypoints.length] - Math.hypot(target.x - c.position.x, target.z - c.position.z);
}

/** Moves a vehicle's collision box to where the vehicle is. */
export function syncVehicleBody(phys: PhysicsWorld, c: Pick<TrafficCar, 'id' | 'kind' | 'position' | 'yaw'>) {
  const { halfExtents } = VEHICLES[c.kind];
  phys.syncKinematicVehicle(c.id, c.position.x, c.position.y + halfExtents[1] + 0.1, c.position.z, c.yaw, halfExtents);
}

export type TrafficCar = {
  id: string;
  kind: VehicleKind;
  group: Group;
  wheels: Object3D[];
  lane: RoadLane;
  wpIdx: number;
  position: Vector3;
  yaw: number;
  speed: number;
  /** The speed it is doing now; `speed` is the most it will do. */
  pace?: number;
  /** Seconds waited at a signal that has failed. */
  waited?: number;
  vx: number;
  vz: number;
  occupiedByPlayer: boolean;
  /** Left by the player: stays where it is instead of driving cross-country back to its lane. */
  parked?: boolean;
  /** Where an abandoned car steers to get back onto a lane, before it carries on to `wpIdx`. */
  join?: Vector3;
  /** Set while a driver is held up behind this parked car, and how long that has gone on. */
  blocking?: boolean;
  blockedFor?: number;
  /** The flashing halves of a light bar. */
  beacons?: MeshStandardMaterial[];
};

export function createStylizedCarMesh(colorHex: number, kind: TrafficCar['kind']): { group: Group; wheels: Mesh[] } {
  const g = new Group();
  const bodyMat = new MeshStandardMaterial({ color: colorHex, roughness: 0.38, metalness: 0.15 });
  const glassMat = new MeshStandardMaterial({ color: '#2b3e4f', roughness: 0.15, metalness: 0.3 });
  const wheelMat = new MeshStandardMaterial({ color: '#202226', roughness: 0.85 });

  if (kind === 'schoolbus' || kind === 'police') {
    // These are modelled in metres, so their boxes are too.
    const { halfExtents: [w, , l], wheelRadius } = VEHICLES[kind];
    const top = kind === 'schoolbus' ? 2.6 : 1.45;
    const body = new Mesh(new BoxGeometry(w * 1.9, top * 0.45, l * 1.95), bodyMat);
    body.position.y = wheelRadius + top * 0.2;
    const cabin = new Mesh(new BoxGeometry(w * 1.75, top * 0.42, l * (kind === 'schoolbus' ? 1.9 : 1)), glassMat);
    cabin.position.y = top * 0.79;
    g.add(body, cabin);
    const round = new CylinderGeometry(wheelRadius, wheelRadius, 0.25, 12).rotateZ(Math.PI / 2);
    const wheels = [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([sx, sz]) => {
      const wheel = new Mesh(round, wheelMat);
      wheel.position.set(sx * w * 0.85, wheelRadius, sz * l * 0.62);
      return wheel;
    });
    g.add(...wheels);
    g.traverse((o) => { o.castShadow = true; });
    return { group: g, wheels };
  }

  const len = kind === 'van' ? 1.55 : kind === 'sedan' ? 1.38 : 1.24;
  const chassis = new Mesh(new BoxGeometry(0.68, 0.28, len), bodyMat);
  chassis.position.y = 0.24;
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  g.add(chassis);

  const cabinLen = kind === 'van' ? len * 0.78 : len * 0.54;
  const cabin = new Mesh(new BoxGeometry(0.58, 0.24, cabinLen), glassMat);
  cabin.position.set(0, 0.46, kind === 'van' ? -0.06 : -0.04);
  cabin.castShadow = true;
  g.add(cabin);

  const wheelGeo = new CylinderGeometry(0.12, 0.12, 0.08, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheels: Mesh[] = [];
  for (const [wx, wz] of [[-0.33, len * 0.32], [0.33, len * 0.32], [-0.33, -len * 0.32], [0.33, -len * 0.32]]) {
    const w = new Mesh(wheelGeo, wheelMat);
    w.position.set(wx, 0.12, wz);
    w.castShadow = true;
    g.add(w);
    wheels.push(w);
  }
  return { group: g, wheels };
}

/** Replace a car's placeholder boxes with its authored model; `wheels` keeps the FL, FR, RL, RR order. */
export function applyCarModel(car: Pick<TrafficCar, 'group' | 'wheels' | 'beacons'>, model: Object3D) {
  const wheels = ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR'].map((name) => model.getObjectByName(name));
  if (wheels.some((w) => !w)) throw new Error('vehicle model is missing a wheel');
  const beacons: MeshStandardMaterial[] = [];
  model.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const material = o.material as MeshStandardMaterial;
    o.castShadow = o.receiveShadow = !material.transparent;
    if (material.name.startsWith('Beacon_')) beacons.push(material);
  });
  if (beacons.length) car.beacons = beacons;
  car.group.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.geometry.dispose();
    (o.material as MeshStandardMaterial).dispose();
  });
  car.group.clear();
  car.group.add(model);
  car.wheels = wheels as Object3D[];
}

export class TrafficManager {
  readonly group = new Group();
  readonly cars: TrafficCar[] = [];
  private time = 0;
  /** Where lanes can meet, worked out from the lanes in use when traffic first moves. */
  private rightOfWay?: Plan;
  /** Who has the way through each zone, and who is waiting for it, first come first. */
  private readonly holds = new Map<number, Set<TrafficCar>>();
  private readonly queues = new Map<number, TrafficCar[]>();
  /** The signal bytes; without them nobody stops. */
  signals: Uint8Array | null = null;
  /** True where a car of this half width cannot drive: buildings, raised ground, water. */
  solid: (x: number, z: number, halfWidth: number) => boolean = () => false;

  init(phys: PhysicsWorld) {
    const specs: { id: string; color: number; kind: TrafficCar['kind']; lane: RoadLane; wpIdx: number }[] = [
      { id: 'car_taxi', color: 0xe6b832, kind: 'taxi', lane: CITY_ROAD_LANES[0], wpIdx: 0 },
      { id: 'car_sedan', color: 0x3b729c, kind: 'sedan', lane: CITY_ROAD_LANES[0], wpIdx: 2 },
      { id: 'car_van', color: 0xd96b43, kind: 'van', lane: CITY_ROAD_LANES[1], wpIdx: 0 },
      // Half the route apart: one starts by the port, the other by the airport.
      { id: 'car_schoolbus', color: 0xf0b429, kind: 'schoolbus', lane: TOWN_ROUTE, wpIdx: TOWN_ROUTE.waypoints.length - 1 },
      { id: 'car_police', color: 0xf5f5f0, kind: 'police', lane: TOWN_ROUTE, wpIdx: Math.floor(TOWN_ROUTE.waypoints.length / 2) },
      // A quarter of the way apart round the outer lanes and the bridge.
      ...(['sports', 'coupe', 'sedan', 'van'] as const).map((kind, i) => ({
        id: `car_bridge_${kind}`, color: [0xc4452f, 0x2c6e7a, 0x7a8699, 0xf0e9d6][i], kind, lane: BRIDGE_ROUTE,
        wpIdx: Math.floor((BRIDGE_ROUTE.waypoints.length * i) / 4),
      })),
    ];

    for (const s of specs) {
      const { lane } = s;
      const start = lane.waypoints[s.wpIdx].clone();
      const wpIdx = (s.wpIdx + 1) % lane.waypoints.length;
      const next = lane.waypoints[wpIdx];
      const yaw = Math.atan2(next.x - start.x, next.z - start.z);
      const { group, wheels } = createStylizedCarMesh(s.color, s.kind);
      group.position.copy(start);
      group.rotation.y = yaw;
      group.scale.setScalar(VEHICLE_MODEL_SCALE[s.kind]);
      this.group.add(group);
      const car: TrafficCar = {
        id: s.id,
        kind: s.kind,
        group,
        wheels,
        lane,
        wpIdx,
        position: start,
        yaw,
        speed: lane.speed,
        vx: 0,
        vz: 0,
        occupiedByPlayer: false,
      };
      this.cars.push(car);
      syncVehicleBody(phys, car);
    }
    this.startRightOfWay(); // while the game is still loading
  }

  private startRightOfWay() {
    this.rightOfWay = this.planZones();
    // Whoever starts inside a zone has it.
    for (const c of this.cars) this.giveWay(c, { room: 0 }, Infinity);
  }

  /** Load the authored models; a car whose model fails keeps its placeholder. */
  async loadModels(loader: Pick<GLTFLoader, 'loadAsync'>, base: string) {
    await Promise.all(this.cars.map(async (car) => {
      try {
        applyCarModel(car, (await loader.loadAsync(`${base}/models/vehicles/${car.kind}.glb`)).scene);
      } catch (error) {
        console.warn(`KAIRO: keeping the placeholder ${car.kind}`, error);
      }
    }));
  }

  getNearestAvailable(pos: Vector3, maxDist = 4.5): TrafficCar | null {
    let best: TrafficCar | null = null;
    let bestD = maxDist;
    for (const c of this.cars) {
      if (c.occupiedByPlayer) continue;
      const d = Math.hypot(pos.x - c.position.x, pos.z - c.position.z) - extraLength(c.kind);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  /** Ground footprint of every car nobody is driving, as walkers have to get round it. */
  boxes(): AABB2D[] {
    return this.cars.filter((c) => !c.occupiedByPlayer).map((c) => {
      const [halfWidth, , halfLength] = VEHICLES[c.kind].halfExtents;
      const cos = Math.abs(Math.cos(c.yaw));
      const sin = Math.abs(Math.sin(c.yaw));
      const x = cos * halfWidth + sin * halfLength;
      const z = sin * halfWidth + cos * halfLength;
      return { minX: c.position.x - x, maxX: c.position.x + x, minZ: c.position.z - z, maxZ: c.position.z + z };
    });
  }

  /** True when `car`, standing as `pose`, would drive further into another vehicle. */
  collides(car: TrafficCar, pose: Footprint): boolean {
    const now = footprintOf(car);
    return this.cars.some((other) => {
      if (other === car) return false;
      const theirs = footprintOf(other);
      const depth = overlap(pose, theirs);
      // Cars already touching may still pull apart.
      return depth > 0 && depth > overlap(now, theirs) + 1e-6;
    });
  }

  /** True when nothing stands on the straight line from `car` to `to`. */
  private clearTo(car: TrafficCar, to: Vector3): boolean {
    const { x, z } = car.position;
    const yaw = Math.atan2(to.x - x, to.z - z);
    const steps = Math.ceil(Math.hypot(to.x - x, to.z - z));
    for (let i = 1; i <= steps; i++) {
      const pose = { ...footprintOf(car), x: x + ((to.x - x) * i) / steps, z: z + ((to.z - z) * i) / steps, yaw };
      if (this.solid(pose.x, pose.z, pose.halfWidth) || this.collides(car, pose)) return false;
    }
    return true;
  }

  /**
   * Onto the nearest lane it can safely reach, which need not be the one it was taken from.
   * With none in reach it stays parked. Long vehicles only go back to their own lane.
   */
  private rejoin(c: TrafficCar) {
    const lanes = extraLength(c.kind) > 0 ? [c.lane] : [...new Set(this.cars.map((o) => o.lane))];
    const found: { lane: RoadLane; wpIdx: number; point: Vector3; distance: number }[] = [];
    for (const lane of lanes) {
      lane.waypoints.forEach((to, wpIdx) => {
        const from = lane.waypoints.at(wpIdx - 1)!;
        const dx = to.x - from.x;
        const dz = to.z - from.z;
        const t = Math.max(0, Math.min(1, ((c.position.x - from.x) * dx + (c.position.z - from.z) * dz) / (dx * dx + dz * dz || 1)));
        const point = from.clone().lerp(to, t);
        const distance = Math.hypot(point.x - c.position.x, point.z - c.position.z);
        if (distance <= MAX_REJOIN) found.push({ lane, wpIdx, point, distance });
      });
    }
    /** The zones a car at `f` would be in. */
    const zonesAt = (f: { lane: RoadLane; wpIdx: number; point: Vector3 }) => {
      const s = alongLane({ ...c, lane: f.lane, wpIdx: f.wpIdx, position: f.point });
      return (this.rightOfWay?.get(f.lane) ?? []).filter((r) => isWithin(r, s)).map((r) => r.zone);
    };
    // Not in front of anyone on their way through, unless it is this car they are waiting for.
    const free = (f: { lane: RoadLane; wpIdx: number; point: Vector3 }) => zonesAt(f).every((zone) =>
      [...(this.holds.get(zone) ?? [])].every((o) => o === c || o.lane === f.lane || !this.isInZone(o, zone)
        || ((o.pace ?? 0) < 0.5 && this.roomAlongLane(o, footprintOf(c)) < ASK_AHEAD)));
    const best = found.sort((a, b) => a.distance - b.distance).find((f) => free(f) && this.clearTo(c, f.point));
    c.blockedFor = 0; // with no way back, look again after as long
    if (!best) return;
    c.lane = best.lane;
    c.wpIdx = best.wpIdx;
    c.join = best.point;
    c.speed = best.lane.speed;
    c.parked = false;
    c.pace = 0;
    for (const zone of zonesAt(best)) {
      const holders = this.holds.get(zone) ?? new Set<TrafficCar>();
      // Drivers who have yet to reach it wait their turn again.
      for (const o of holders) if (o.lane !== c.lane && !this.isInZone(o, zone)) holders.delete(o);
      this.holds.set(zone, holders.add(c));
    }
  }

  /**
   * Metres a driver can go before closing up to a vehicle in front. Along a lane that is the
   * next car on it, however the road turns; other traffic is kept apart by right of way.
   */
  private roomBehindLead(c: TrafficCar): { room: number; parked?: TrafficCar } {
    const dirX = Math.sin(c.yaw);
    const dirZ = Math.cos(c.yaw);
    let room = Infinity;
    let parked: TrafficCar | undefined;
    const [halfWidth, , halfLength] = VEHICLES[c.kind].halfExtents;
    for (const o of this.cars) {
      if (o === c) continue;
      let gap: number;
      // A car the player drives or left, or one pulling back in, is in the way however it stands.
      const obstacle = o.occupiedByPlayer || o.parked || o.join;
      if (following(c) && obstacle) {
        gap = this.roomAlongLane(c, footprintOf(o)) - GAP;
        if (o.parked && gap < 1) o.blocking = true;
      } else if (following(c) && following(o)) {
        if (o.lane !== c.lane) continue;
        const { lengths } = plan(c.lane);
        const total = lengths[c.lane.waypoints.length];
        const ds = (alongLane(o) - alongLane(c) + total) % total;
        if (ds === 0) continue;
        gap = ds - halfLength - VEHICLES[o.kind].halfExtents[2] - GAP;
      } else {
        if (!obstacle && Math.cos(o.yaw - c.yaw) < 0.5) continue;
        const dx = o.position.x - c.position.x;
        const dz = o.position.z - c.position.z;
        const ahead = dx * dirX + dz * dirZ;
        const aside = Math.abs(dx * dirZ - dz * dirX);
        const theirs = footprintOf(o);
        if (ahead <= 0 || aside >= (obstacle ? halfWidth + reach(theirs, dirZ, -dirX) : 1.8)) continue;
        gap = ahead - halfLength - (obstacle ? reach(theirs, dirX, dirZ) : VEHICLES[o.kind].halfExtents[2]) - GAP;
        if (o.parked && gap < 1) o.blocking = true;
      }
      if (gap >= room) continue;
      room = gap;
      parked = o.parked ? o : undefined;
    }
    return { room, parked };
  }

  /** Metres `c` can follow its lane, round any corners, before it would touch `theirs`. */
  private roomAlongLane(c: TrafficCar, theirs: Footprint): number {
    const pose = footprintOf(c);
    const ahead = (theirs.x - pose.x) * Math.sin(c.yaw) + (theirs.z - pose.z) * Math.cos(c.yaw);
    if (Math.hypot(theirs.x - pose.x, theirs.z - pose.z) > LOOK_AHEAD + pose.halfLength + theirs.halfLength) return Infinity;
    let next = c.wpIdx;
    for (let travelled = 0; travelled <= LOOK_AHEAD; travelled += LOOK_STEP) {
      // Already touching something behind: drive away from it.
      if (overlap(pose, theirs) > 0 && (travelled > 0 || ahead > 0)) return Math.max(0, travelled - LOOK_STEP);
      for (let go = LOOK_STEP, skipped = 0; go > 0 && skipped < c.lane.waypoints.length;) {
        const to = c.lane.waypoints[next];
        const d = Math.hypot(to.x - pose.x, to.z - pose.z);
        if (d > 0) pose.yaw = Math.atan2(to.x - pose.x, to.z - pose.z);
        if (d > go) {
          pose.x += ((to.x - pose.x) / d) * go;
          pose.z += ((to.z - pose.z) / d) * go;
          go = 0;
        } else {
          pose.x = to.x;
          pose.z = to.z;
          go -= d;
          skipped++;
          next = (next + 1) % c.lane.waypoints.length;
        }
      }
    }
    return Infinity;
  }

  private planZones(): Plan {
    const sizes = new Map<RoadLane, LaneSize>();
    for (const c of this.cars) {
      const [halfWidth, , halfLength] = VEHICLES[c.kind].halfExtents;
      const size = sizes.get(c.lane);
      sizes.set(c.lane, {
        halfWidth: Math.max(halfWidth, size?.halfWidth ?? 0),
        halfLength: Math.max(halfLength, size?.halfLength ?? 0),
      });
    }
    return planRightOfWay(sizes);
  }

  /**
   * Metres `c` may go before it has to give way, asking for the zones it is coming to. A driver
   * takes a zone only when there is room to get out of the far side, and never waits for one
   * while keeping another from being used, so the waiting cannot go round in a circle.
   * `lead` is the room to the vehicle in front, `stop` to a red signal.
   */
  private giveWay(c: TrafficCar, lead: { room: number; parked?: TrafficCar }, stop: number): number {
    const { lengths } = plan(c.lane);
    const total = lengths[c.lane.waypoints.length];
    const s = alongLane(c);
    const coming = (this.rightOfWay!.get(c.lane) ?? [])
      .map((r) => {
        const inside = isWithin(r, s);
        const entry = inside ? 0 : (r.from - s + total) % total;
        return { zone: r.zone, inside, entry, exit: (r.to - s + total) % total };
      })
      .filter((r) => r.inside || r.entry < ASK_AHEAD)
      .sort((a, b) => a.entry - b.entry);
    let room = Infinity;
    const kept = new Set<number>();
    for (const r of coming) {
      let holders = this.holds.get(r.zone);
      if (!holders) this.holds.set(r.zone, (holders = new Set()));
      let queue = this.queues.get(r.zone);
      if (!queue) this.queues.set(r.zone, (queue = []));
      // Already in it, however it got there: keep it.
      let mine = r.inside;
      if (!mine && room === Infinity && stop >= r.entry) {
        if (lead.room >= r.exit) {
          if (!holders.has(c) && !queue.includes(c)) queue.push(c);
          mine = holders.has(c) || (holders.size === 0 && queue[0] === c);
        } else if (lead.parked && lead.room >= r.entry && (c.pace ?? 0) < 0.1) {
          lead.parked.blocking = true; // waiting short of the zone for a car left beyond it
        }
      }
      if (mine) {
        holders.add(c);
        kept.add(r.zone);
      } else {
        room = Math.min(room, Math.max(0, r.entry - 0.05));
      }
      if (mine || lead.room < r.exit || stop < r.entry) {
        const at = queue.indexOf(c);
        if (at >= 0) queue.splice(at, 1);
      }
    }
    this.release(c, kept);
    return room;
  }

  private isInZone(c: TrafficCar, zone: number): boolean {
    const s = alongLane(c);
    return (this.rightOfWay?.get(c.lane) ?? []).some((r) => r.zone === zone && isWithin(r, s));
  }

  /** Gives up every zone but `kept`. */
  private release(c: TrafficCar, kept?: Set<number>) {
    for (const [zone, holders] of this.holds) if (!kept?.has(zone)) holders.delete(c);
  }

  /** Metres to the nearest stop line the driver has to stop at. */
  private roomToSignal(c: TrafficCar, dt: number): number {
    const state = this.signals;
    if (!state) return Infinity;
    const { lengths, links } = plan(c.lane);
    const total = lengths[c.lane.waypoints.length];
    const along = alongLane(c);
    const nose = VEHICLES[c.kind].halfExtents[2];
    let room = Infinity;
    for (const link of links) {
      let gap = (link.stopAt - along - nose + total * 2) % total;
      if (gap > total - 8) gap -= total; // just past the line
      if (gap > 40) continue;
      const base = link.junction * STRIDE;
      if (state[base + MODE] === MODES.FAULT) {
        // A failed signal is a stop sign: wait a second at the line, then go.
        if (gap < -0.3 || (c.waited ?? 0) > 1) continue;
        if (gap < 0.6 && (c.pace ?? 0) < 0.1) c.waited = (c.waited ?? 0) + dt;
      } else {
        c.waited = 0;
        if (!mustStop(state[base + EW + link.group] ?? SIGNAL.RED, gap, c.pace ?? 0)) continue;
      }
      room = Math.min(room, gap);
    }
    return room;
  }

  update(dt: number, phys: PhysicsWorld, playerPos: Vector3): VehicleSample[] {
    const samples: VehicleSample[] = [];
    this.time += dt;
    if (!this.rightOfWay) this.startRightOfWay(); // cars added without `init`
    for (const c of this.cars) {
      c.beacons?.forEach((m, i) => { m.emissiveIntensity = Math.floor(this.time * 3) % 2 === i % 2 ? 2.5 : 0.15; });
      if (c.parked && !c.occupiedByPlayer) {
        c.blockedFor = c.blocking ? (c.blockedFor ?? 0) + dt : 0;
        c.blocking = false;
        if (c.blockedFor > ABANDONED_AFTER
          && Math.hypot(playerPos.x - c.position.x, playerPos.z - c.position.z) > OUT_OF_SIGHT) this.rejoin(c);
      }
      if (c.occupiedByPlayer || c.parked) {
        this.release(c);
        for (const queue of this.queues.values()) if (queue.includes(c)) queue.splice(queue.indexOf(c), 1);
        samples.push({ id: c.id, x: c.position.x, z: c.position.z, vx: c.vx, vz: c.vz });
        continue;
      }
      const target = c.join ?? c.lane.waypoints[c.wpIdx];
      let dx = target.x - c.position.x;
      let dz = target.z - c.position.z;
      let dist = Math.hypot(dx, dz);

      if (dist < 1e-6) {
        if (c.join) c.join = undefined;
        else c.wpIdx = (c.wpIdx + 1) % c.lane.waypoints.length;
      } else {
        let dirX = dx / dist;
        let dirZ = dz / dist;
        // Slow/stop if player is directly ahead on the road
        const pdx = playerPos.x - c.position.x;
        const pdz = playerPos.z - c.position.z;
        const pDist = Math.hypot(pdx, pdz);
        const ahead = pDist < 5.5 + extraLength(c.kind) && (pdx * dirX + pdz * dirZ) > 1;
        const near = pDist < SIGNAL_RADIUS;
        const lead = this.roomBehindLead(c);
        const stop = near ? this.roomToSignal(c, dt) : Infinity;
        const yieldAt = c.join ? Infinity : this.giveWay(c, lead, stop);
        const room = Math.min(lead.room, stop, yieldAt);
        const wanted = ahead ? 0 : speedFor(room, c.speed);
        // Pulls away gently and brakes as hard as it has to; it stops dead for someone in the road.
        const pace = c.pace ?? c.speed;
        const spd = ahead ? 0 : wanted > pace ? Math.min(wanted, pace + PICK_UP * dt) : Math.max(wanted, pace - HARD_BRAKE * dt);
        c.pace = spd;

        // Follows the lane exactly, corners and all, so it is where right of way expects it.
        let go = Math.min(spd * dt, yieldAt);
        const moved = go;
        while (go > 0) {
          const to = c.join ?? c.lane.waypoints[c.wpIdx];
          dx = to.x - c.position.x;
          dz = to.z - c.position.z;
          dist = Math.hypot(dx, dz);
          if (dist > 0) {
            dirX = dx / dist;
            dirZ = dz / dist;
          }
          if (dist > go) {
            c.position.x += dirX * go;
            c.position.z += dirZ * go;
            break;
          }
          c.position.x = to.x;
          c.position.z = to.z;
          go -= dist;
          if (c.join) c.join = undefined;
          else c.wpIdx = (c.wpIdx + 1) % c.lane.waypoints.length;
        }
        c.vx = dirX * spd;
        c.vz = dirZ * spd;

        const desiredYaw = Math.atan2(dirX, dirZ);
        const diff = Math.atan2(Math.sin(desiredYaw - c.yaw), Math.cos(desiredYaw - c.yaw));
        c.yaw += diff * (1 - Math.exp(-TURN_RATE * dt));
        for (const w of c.wheels) w.rotation.x += moved / VEHICLES[c.kind].wheelRadius;
      }

      c.group.position.copy(c.position);
      c.group.rotation.y = c.yaw;
      syncVehicleBody(phys, c);
      samples.push({ id: c.id, x: c.position.x, z: c.position.z, vx: c.vx, vz: c.vz });
    }
    return samples;
  }
}

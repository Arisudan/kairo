/**
 * Right of way where lanes cross, merge or double back. Each lane is driven once on paper to find
 * the stretches where a vehicle on it could touch another; stretches that could meet share a zone,
 * and traffic lets one vehicle at a time into a zone. Following along one lane is not handled here.
 */
import { overlap, type Footprint } from './footprint';
import type { RoadLane } from './RoadNetwork';
import { laneLengths } from '../traffic/signals';

export type LaneSize = { halfWidth: number; halfLength: number };
/** A stretch of one lane, in metres from its first waypoint; `from > to` when it runs over the end. */
export type Stretch = { zone: number; from: number; to: number };
export type Plan = Map<RoadLane, Stretch[]>;

/** Drivers ease their heading round at this rate, a second. */
export const TURN_RATE = 8;
const SPACING = 0.4;
const CELL = 10;
const MARGIN = 1;
const PAD = 0.03;
const CRAWL = 1.5;

type Pose = Footprint & { s: number; lane: number };

/** The poses a vehicle takes on one lap, as `TrafficManager` steers it. */
function drive(lane: RoadLane, index: number, size: LaneSize, speed: number): Pose[] {
  const points = lane.waypoints;
  const lengths = laneLengths(points);
  const total = lengths[points.length];
  const poses: Pose[] = [];
  const dt = SPACING / speed / 4;
  let { x, z } = points[0];
  let yaw = Math.atan2(points[1].x - x, points[1].z - z);
  let next = 1;
  // One lap to settle the heading, one to record.
  for (let travelled = 0; travelled < total * 2; travelled += speed * dt) {
    let go = speed * dt;
    let heading = yaw;
    while (go > 0) {
      const to = points[next];
      const d = Math.hypot(to.x - x, to.z - z);
      if (d > 0) heading = Math.atan2(to.x - x, to.z - z);
      if (d > go) {
        x += ((to.x - x) / d) * go;
        z += ((to.z - z) / d) * go;
        go = 0;
      } else {
        ({ x, z } = to);
        go -= d;
        next = (next + 1) % points.length;
      }
    }
    yaw += Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw)) * (1 - Math.exp(-TURN_RATE * dt));
    if (travelled < total || travelled < total + poses.length * SPACING) continue;
    const to = points[next];
    const s = (lengths[next || points.length] - Math.hypot(to.x - x, to.z - z) + total) % total;
    poses.push({ s, lane: index, x, z, yaw, halfWidth: size.halfWidth + PAD, halfLength: size.halfLength + PAD });
  }
  return poses;
}

export function planRightOfWay(lanes: ReadonlyMap<RoadLane, LaneSize>): Plan {
  const entries = [...lanes];
  const totals = entries.map(([lane]) => laneLengths(lane.waypoints)[lane.waypoints.length]);
  const cells = new Map<string, Pose[]>();
  const hits: [Pose, Pose][] = [];
  entries.forEach(([lane, size], index) => {
    // Fast and crawling drivers turn their noses at slightly different places.
    for (const pose of [...drive(lane, index, size, lane.speed), ...drive(lane, index, size, CRAWL)]) {
      const cx = Math.floor(pose.x / CELL);
      const cz = Math.floor(pose.z / CELL);
      for (let i = cx - 1; i <= cx + 1; i++) {
        for (let k = cz - 1; k <= cz + 1; k++) {
          for (const other of cells.get(`${i},${k}`) ?? []) {
            if (other.lane === index) {
              // Cars this close along one lane are following each other.
              const apart = Math.abs(pose.s - other.s);
              if (Math.min(apart, totals[index] - apart) < size.halfLength * 2 + 4) continue;
            }
            // Too far apart to meet at any heading: skip the costlier test.
            const reach = Math.hypot(pose.halfWidth, pose.halfLength) + Math.hypot(other.halfWidth, other.halfLength);
            if ((pose.x - other.x) ** 2 + (pose.z - other.z) ** 2 > reach * reach) continue;
            if (overlap(pose, other) > 0) hits.push([pose, other]);
          }
        }
      }
      const key = `${cx},${cz}`;
      const cell = cells.get(key);
      if (cell) cell.push(pose);
      else cells.set(key, [pose]);
    }
  });

  // Join touching positions on a lane into stretches. A car must fit, clear of both, between two.
  const stretches = entries.map(([, size], index) => {
    const found: { from: number; to: number; id: number }[] = [];
    const at = hits.flatMap((pair) => pair.filter((p) => p.lane === index).map((p) => p.s)).sort((a, b) => a - b);
    const room = size.halfLength * 2 + 2;
    for (const s of at) {
      const last = found.at(-1);
      if (last && s - last.to <= room) last.to = s;
      else found.push({ from: s, to: s, id: 0 });
    }
    const first = found[0];
    const last = found.at(-1);
    if (first && last && first !== last && first.from + totals[index] - last.to <= room) {
      last.to = first.to;
      found.shift();
    }
    return found;
  });
  let count = 0;
  for (const lane of stretches) for (const stretch of lane) stretch.id = count++;

  const parent = Array.from({ length: count }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const stretchOf = (p: Pose) => stretches[p.lane].find((r) =>
    (r.from <= r.to ? p.s >= r.from && p.s <= r.to : p.s >= r.from || p.s <= r.to))!;
  for (const [a, b] of hits) parent[root(stretchOf(a).id)] = root(stretchOf(b).id);

  return new Map(entries.map(([lane], index) => [lane, stretches[index].map((r) => ({
    zone: root(r.id),
    from: (r.from - MARGIN + totals[index]) % totals[index],
    to: (r.to + MARGIN) % totals[index],
  }))]));
}

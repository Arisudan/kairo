/**
 * The signal posts and crossings. Every lamp is one instance of a single mesh, recoloured
 * only when its byte changes; there are no real lights.
 */
import {
  BoxGeometry, CylinderGeometry, Color, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Quaternion, SphereGeometry, Vector3,
} from 'three';
import { JUNCTIONS } from './junctions.ts';
import { crosswalk, groupOf, MODE, MODES, SIGNAL, STRIDE, WALK, type Heading, type Rect } from './signals.ts';

export type Post = { junction: number; heading: Heading; x: number; z: number; down: boolean };

/** Every crossing, with the junction it belongs to. */
export const CROSSINGS: (Rect & { junction: number })[] = JUNCTIONS.flatMap((j, junction) =>
  j.approaches.map((heading) => ({ ...crosswalk(j, heading), junction })));

/** A post on the near kerb, to the driver's left, at each stop line. */
/** Posts whose usual corner is paved: a turning area or a side stub. */
const OFF_THE_PAVING: Record<string, [number, number]> = {
  'hospital_corner south': [-31.6, -53.5],
  'port north': [97.1, -34.85],
};

export const POSTS: Post[] = JUNCTIONS.flatMap(({ box }, junction) => JUNCTIONS[junction].approaches.map((heading) => {
  const back = 3.2;
  const kerb = 0.45;
  const [x, z] = heading === 'west' ? [box.maxX + back, box.maxZ + kerb]
    : heading === 'east' ? [box.minX - back, box.minZ - kerb]
      : heading === 'south' ? [box.maxX + kerb, box.minZ - back]
        : [box.minX - kerb, box.maxZ + back];
  const [px, pz] = OFF_THE_PAVING[`${JUNCTIONS[junction].id} ${heading}`] ?? [x, z];
  return { junction, heading, x: px, z: pz, down: false };
}));

/** Towards the drivers who must read it. */
const FACING: Record<Heading, number> = { west: Math.PI / 2, east: -Math.PI / 2, south: Math.PI, north: 0 };
const LAMPS = [SIGNAL.RED, SIGNAL.YELLOW, SIGNAL.GREEN] as const;
const LIT = [new Color(0xff3b30), new Color(0xffc53d), new Color(0x34e05c)];
const DARK = [new Color(0x40110e), new Color(0x403110), new Color(0x0e3a18)];
const WALK_ON = new Color(0xffffff);

export class SignalLights {
  readonly group = new Group();
  /** This world's posts, with the ones that have been knocked over. */
  readonly posts = POSTS.map((p) => ({ ...p }));
  private readonly poles: InstancedMesh;
  private readonly heads: InstancedMesh;
  private readonly lamps: InstancedMesh;
  private readonly shown = new Uint8Array(JUNCTIONS.length * STRIDE).fill(255);

  constructor() {
    this.group.name = 'TrafficSignals';
    const dark = new MeshStandardMaterial({ color: 0x2b2f33, roughness: 0.7 });
    const n = this.posts.length;
    this.poles = new InstancedMesh(new CylinderGeometry(0.09, 0.12, 4, 8).translate(0, 2, 0), dark, n);
    this.heads = new InstancedMesh(new BoxGeometry(0.42, 1.2, 0.3).translate(0, 4.4, 0), dark, n);
    // Three vehicle lamps and one walk lamp on each post.
    this.lamps = new InstancedMesh(new SphereGeometry(0.13, 8, 6), new MeshBasicMaterial({ toneMapped: false }), n * 4);
    this.posts.forEach((_, i) => this.place(i));
    this.poles.castShadow = true;
    for (const mesh of [this.poles, this.heads, this.lamps]) {
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    // Zebra stripes and stop lines.
    const paint = new MeshStandardMaterial({ color: 0xf0e9d6, roughness: 0.7 });
    const stripes: Matrix4[] = [];
    const strip = (minX: number, maxX: number, minZ: number, maxZ: number) => stripes.push(new Matrix4().compose(
      new Vector3((minX + maxX) / 2, 0.198, (minZ + maxZ) / 2), new Quaternion(), new Vector3(maxX - minX, 1, maxZ - minZ)));
    for (const { junction, heading } of this.posts) {
      const c = crosswalk(JUNCTIONS[junction], heading);
      const along = heading === 'east' || heading === 'west';
      for (let at = 0.3; at + 0.45 <= (along ? c.maxZ - c.minZ : c.maxX - c.minX); at += 0.9) {
        if (along) strip(c.minX, c.maxX, c.minZ + at, c.minZ + at + 0.45);
        else strip(c.minX + at, c.minX + at + 0.45, c.minZ, c.maxZ);
      }
      // The stop line covers only the side of the road that drivers arrive on.
      const midX = (c.minX + c.maxX) / 2;
      const midZ = (c.minZ + c.maxZ) / 2;
      if (heading === 'west') strip(c.maxX + 0.6, c.maxX + 0.9, midZ, c.maxZ);
      if (heading === 'east') strip(c.minX - 0.9, c.minX - 0.6, c.minZ, midZ);
      if (heading === 'south') strip(midX, c.maxX, c.minZ - 0.9, c.minZ - 0.6);
      if (heading === 'north') strip(c.minX, midX, c.maxZ + 0.6, c.maxZ + 0.9);
    }
    const marks = new InstancedMesh(new BoxGeometry(1, 0.008, 1), paint, stripes.length);
    stripes.forEach((m, i) => marks.setMatrixAt(i, m));
    marks.receiveShadow = true;
    marks.frustumCulled = false;
    this.group.add(marks);
  }

  private place(i: number) {
    const post = this.posts[i];
    const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), FACING[post.heading]);
    // A post that has been hit leans right over.
    if (post.down) turn.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -1.35));
    const stand = new Matrix4().compose(new Vector3(post.x, 0.16, post.z), turn, new Vector3(1, 1, 1));
    this.poles.setMatrixAt(i, stand);
    this.heads.setMatrixAt(i, stand);
    [[0, 4.78, 0.17], [0, 4.4, 0.17], [0, 4.02, 0.17], [0, 2.6, 0.14]].forEach(([x, y, z], lamp) => {
      this.lamps.setMatrixAt(i * 4 + lamp, new Matrix4().makeTranslation(x, y, z).premultiply(stand));
    });
    this.poles.instanceMatrix.needsUpdate = this.heads.instanceMatrix.needsUpdate = this.lamps.instanceMatrix.needsUpdate = true;
  }

  update(state: Uint8Array) {
    let changed = false;
    for (let j = 0; j < JUNCTIONS.length; j++) {
      const base = j * STRIDE;
      if (this.shown[base] === state[base] && this.shown[base + 1] === state[base + 1] && this.shown[base + 2] === state[base + 2]) continue;
      for (let i = 0; i < this.posts.length; i++) {
        const post = this.posts[i];
        if (post.junction !== j) continue;
        const signal = state[base + groupOf(post.heading)];
        for (let k = 0; k < 3; k++) this.lamps.setColorAt(i * 4 + k, signal === LAMPS[k] ? LIT[k] : DARK[k]);
        this.lamps.setColorAt(i * 4 + 3, state[base + WALK] === SIGNAL.WALK ? WALK_ON : DARK[0]);
      }
      this.shown.set(state.subarray(base, base + STRIDE), base);
      changed = true;
    }
    if (changed && this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }

  /** Knocks over a post the vehicle has hit, and returns its junction. */
  hit(x: number, z: number): number | null {
    for (let i = 0; i < this.posts.length; i++) {
      const post = this.posts[i];
      if (post.down || Math.hypot(x - post.x, z - post.z) > 1.4) continue;
      post.down = true;
      this.place(i);
      return post.junction;
    }
    return null;
  }

  /** True when one of a junction's posts has been knocked over. */
  broken(junction: number) {
    return this.posts.some((p) => p.junction === junction && p.down);
  }

  /** True when a post's junction is running a fault. */
  static faulted(state: Uint8Array, junction: number) {
    return state[junction * STRIDE + MODE] === MODES.FAULT;
  }
}

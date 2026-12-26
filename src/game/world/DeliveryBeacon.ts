import { CylinderGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { DROP_RADIUS } from '../economy/DeliveryManager';

/** A column of light over the drop-off, tall enough to be seen over the buildings. */
export class DeliveryBeacon {
  readonly group = new Group();
  private readonly ring: Mesh;

  constructor() {
    const light = (opacity: number) =>
      new MeshBasicMaterial({ color: 0xffb02e, transparent: true, opacity, side: DoubleSide, depthWrite: false, fog: false });
    const column = new Mesh(new CylinderGeometry(1.6, 1.6, 36, 20, 1, true), light(0.34));
    column.position.y = 18;
    this.ring = new Mesh(new RingGeometry(DROP_RADIUS - 0.7, DROP_RADIUS, 48), light(0.8));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.25;
    this.group.add(column, this.ring);
    this.group.visible = false;
  }

  update(t: number, at: { x: number; z: number } | null) {
    this.group.visible = Boolean(at);
    if (!at) return;
    this.group.position.set(at.x, 0, at.z);
    this.ring.scale.setScalar(1 - 0.08 * (0.5 + 0.5 * Math.sin(t * 4)));
  }
}

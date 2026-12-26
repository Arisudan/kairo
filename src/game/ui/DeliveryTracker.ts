import type { DeliveryRun } from '../../data/deliveryRuns';
import { DROP_RADIUS, DROP_SPEED } from '../economy/DeliveryManager';

type Driver = {
  x: number;
  z: number;
  /** The car being driven, if any: its heading and speed. */
  car: { yaw: number; speed: number } | null;
  adventure: boolean;
};

/** The current run on screen: where to go, how far it is and which way to turn. */
export class DeliveryTracker {
  private readonly root = document.createElement('div');
  private readonly arrow = document.createElement('b');
  private readonly text = document.createElement('span');

  constructor(parent: HTMLElement | null, onCancel: () => void, private readonly touch = false) {
    this.root.className = 'tile wdelivery';
    this.root.id = 'w-delivery';
    this.root.hidden = true;
    this.arrow.textContent = '↑';
    this.arrow.setAttribute('aria-hidden', 'true');
    this.text.setAttribute('role', 'status');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', onCancel);
    this.root.append(this.arrow, this.text, cancel);
    parent?.append(this.root);
  }

  update(run: DeliveryRun | null, at: Driver) {
    this.root.hidden = !run;
    if (!run) return;
    const away = Math.hypot(run.x - at.x, run.z - at.z);
    const metres = `${Math.round(away / 5) * 5} m`;
    const enter = `get in a car (${this.touch ? 'Interact' : 'F'})`;
    const text = !at.car
      ? `${run.place}: ${metres}. ${at.adventure ? 'G' + enter.slice(1) : `Switch to Adventure and ${enter}`}`
      : away > DROP_RADIUS ? `${run.place}: ${metres}`
      : at.car.speed > DROP_SPEED ? `${run.place}: brake to unload (${this.touch ? 'Jump' : 'Space'})` : run.place;
    if (this.text.textContent !== text) this.text.textContent = text;
    // Up is straight ahead of the car.
    this.arrow.hidden = !at.car || away <= DROP_RADIUS;
    if (at.car) this.arrow.style.transform = `rotate(${at.car.yaw - Math.atan2(run.x - at.x, run.z - at.z)}rad)`;
  }
}

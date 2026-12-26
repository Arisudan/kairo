/**
 * Gives a driven police car the green ahead of it, and hands the junction back once it is
 * past. A junction with a knocked-down post is left to its fault.
 */
import { MODES, type Group } from './signals.ts';
import type { SignalLights } from './SignalLights.ts';

/** How far ahead a police car is seen by a post. */
const REACH = 30;

export class PolicePriority {
  private junction: number | null = null;
  private group: Group = 0;

  constructor(
    private readonly lights: Pick<SignalLights, 'posts' | 'broken'>,
    private readonly signals: { override(junction: number, mode: number, group?: Group): void },
  ) {}

  /** `car` is the police car being driven, or null when the player is not driving one. */
  steer(car: { x: number; z: number; yaw: number } | null) {
    let wanted: number | null = null;
    const ahead = car && this.lights.posts.find((p) => !this.lights.broken(p.junction) && Math.hypot(p.x - car.x, p.z - car.z) < REACH
      && (p.x - car.x) * Math.sin(car.yaw) + (p.z - car.z) * Math.cos(car.yaw) > 0);
    if (car && ahead) {
      wanted = ahead.junction;
      const group: Group = Math.abs(Math.sin(car.yaw)) > Math.abs(Math.cos(car.yaw)) ? 0 : 1;
      if (wanted !== this.junction || group !== this.group) this.signals.override(wanted, MODES.PRIORITY, group);
      this.group = group;
    }
    if (this.junction !== null && this.junction !== wanted && !this.lights.broken(this.junction)) {
      this.signals.override(this.junction, MODES.AUTO);
    }
    this.junction = wanted;
  }
}

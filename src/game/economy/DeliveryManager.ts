import { deliveryRun, type DeliveryRun } from '../../data/deliveryRuns.ts';
import type { EventBus } from '../core/EventBus';
import type { SaveData } from '../core/types';
import type { SaveManager } from '../save/SaveManager';
import type { ActionResult } from './TownshipManager';

/** The car has to be this close to the drop-off, and this slow, for the load to be handed over. */
export const DROP_RADIUS = 7;
export const DROP_SPEED = 3;

/**
 * One load at a time: the planks leave storage when the run is taken, come back if it is
 * cancelled, and are paid for once on arrival. Each step is a single save.
 */
export class DeliveryManager {
  /** A hand-over that could not be saved is not retried until the car has left the drop-off. */
  private refused = false;

  constructor(private readonly save: SaveManager, private readonly bus: EventBus) {}

  get active(): DeliveryRun | null {
    return deliveryRun(this.save.data.delivery);
  }

  start(runId: string): ActionResult {
    const run = deliveryRun(runId);
    if (!run) return this.fail('Blocked: unknown delivery');
    if (this.active) return this.fail('Blocked: finish or cancel the current delivery first');
    const planks = this.save.data.inventory.planks ?? 0;
    if (planks < run.planks) return this.fail(`Blocked: need ${run.planks} planks (have ${planks})`);
    if (!this.trade({ delivery: run.id }, -run.planks, 0, 0)) return this.unsaved();
    this.refused = false;
    this.bus.emit('toast', { message: `Loaded ${run.planks} planks for ${run.place}` });
    return { ok: true };
  }

  cancel(): ActionResult {
    const run = this.active;
    if (!run) return this.fail('Blocked: no delivery to cancel');
    if (!this.trade({ delivery: null }, run.planks, 0, 0)) return this.unsaved();
    this.bus.emit('toast', { message: `Delivery cancelled: ${run.planks} planks returned` });
    return { ok: true };
  }

  /** Called each frame with the car the player is driving. True on the frame the load is handed over. */
  arrive(x: number, z: number, speed: number): boolean {
    const run = this.active;
    if (!run) return false;
    if (Math.hypot(x - run.x, z - run.z) > DROP_RADIUS) {
      this.refused = false;
      return false;
    }
    if (this.refused || speed > DROP_SPEED) return false;
    if (!this.trade({ delivery: null }, 0, run.coins, run.rep)) {
      this.refused = true;
      this.unsaved();
      return false;
    }
    this.bus.emit('delivery:completed', { resource: 'planks', amount: run.planks, reward: run.coins });
    this.bus.emit('toast', { message: `${run.title} delivered: +${run.coins} coins, +${run.rep} rep` });
    return true;
  }

  private trade(patch: Partial<SaveData>, planks: number, coins: number, rep: number): boolean {
    const { inventory, currency, reputation } = this.save.data;
    const next = {
      inventory: { ...inventory, planks: Math.max(0, (inventory.planks ?? 0) + planks) },
      currency: currency + coins,
      reputation: reputation + rep,
    };
    if (!this.save.commit({ ...patch, ...next })) return false;
    this.bus.emit('inventory:changed', { inventory: next.inventory });
    this.bus.emit('economy:changed', { currency: next.currency, reputation: next.reputation });
    this.bus.emit('delivery:changed', {});
    return true;
  }

  private fail(reason: string): ActionResult {
    this.bus.emit('toast', { message: reason });
    return { ok: false, reason };
  }

  private unsaved(): ActionResult {
    return this.fail('Blocked: could not save, nothing was changed');
  }
}

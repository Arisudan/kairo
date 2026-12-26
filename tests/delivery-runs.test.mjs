import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
  resolve: (spec, context, next) => {
    try {
      return next(spec, context);
    } catch (error) {
      if (spec.startsWith('.')) return next(`${spec}.ts`, context);
      throw error;
    }
  },
});
const { SaveManager } = await import('../src/game/save/SaveManager.ts');
const { EventBus } = await import('../src/game/core/EventBus.ts');
const { DeliveryManager, DROP_RADIUS, DROP_SPEED } = await import('../src/game/economy/DeliveryManager.ts');
const { DELIVERY_RUNS } = await import('../src/data/deliveryRuns.ts');
const { isOnLand } = await import('../src/game/world/land.ts');

const storage = new Map();
let full = false;
beforeEach(() => {
  storage.clear();
  full = false;
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      if (full) throw new Error('QuotaExceededError');
      storage.set(key, String(value));
    },
    removeItem: (key) => storage.delete(key),
  };
});

const [run] = DELIVERY_RUNS;

function setup() {
  const save = new SaveManager();
  save.update({ inventory: { ...save.data.inventory, planks: 10 } });
  const bus = new EventBus();
  const completed = [];
  bus.on('delivery:completed', (event) => completed.push(event));
  return { save, completed, deliveries: new DeliveryManager(save, bus) };
}

const stateOf = (save) => [save.data.inventory.planks, save.data.currency, save.data.reputation];

test('every drop-off is on land', () => {
  for (const { id, x, z } of DELIVERY_RUNS) assert.ok(isOnLand(x, z), id);
});

test('a run takes the planks, survives a reload and pays exactly once', () => {
  const { save, completed, deliveries } = setup();
  const [planks, coins, rep] = stateOf(save);
  assert.equal(deliveries.start(run.id).ok, true);
  assert.equal(save.data.inventory.planks, planks - run.planks);
  assert.equal(new SaveManager().data.delivery, run.id);

  assert.equal(deliveries.arrive(run.x + DROP_RADIUS + 1, run.z, 0), false, 'too far');
  assert.equal(deliveries.arrive(run.x, run.z, DROP_SPEED + 1), false, 'too fast');
  assert.equal(deliveries.arrive(run.x, run.z, 0), true);
  assert.equal(deliveries.arrive(run.x, run.z, 0), false);
  assert.deepEqual(stateOf(save), [planks - run.planks, coins + run.coins, rep + run.rep]);
  assert.equal(completed.length, 1);
  assert.equal(new SaveManager().data.delivery, undefined);
});

test('one run at a time, and cancelling returns the planks', () => {
  const { save, deliveries } = setup();
  const before = stateOf(save);
  deliveries.start(run.id);
  assert.equal(deliveries.start(DELIVERY_RUNS[1].id).ok, false);
  assert.equal(deliveries.cancel().ok, true);
  assert.equal(deliveries.cancel().ok, false);
  assert.deepEqual(stateOf(save), before);
});

test('too few planks or an unknown run changes nothing', () => {
  const { save, deliveries } = setup();
  save.update({ inventory: { ...save.data.inventory, planks: 1 } });
  assert.equal(deliveries.start(run.id).ok, false);
  assert.equal(deliveries.start('run_moon').ok, false);
  assert.equal(save.data.inventory.planks, 1);
  assert.equal(deliveries.active, null);
});

test('a hand-over that cannot be saved keeps the load until the car comes back', () => {
  const { save, completed, deliveries } = setup();
  deliveries.start(run.id);
  const loaded = stateOf(save);
  full = true;
  assert.equal(deliveries.arrive(run.x, run.z, 0), false);
  assert.deepEqual(stateOf(save), loaded);
  full = false;
  assert.equal(deliveries.arrive(run.x, run.z, 0), false, 'not retried on the spot');
  deliveries.arrive(run.x + 50, run.z, 0);
  assert.equal(deliveries.arrive(run.x, run.z, 0), true);
  assert.equal(completed.length, 1);
});

test('a saved run that does not exist is dropped', () => {
  storage.set('kairo_save_v1', JSON.stringify({ version: 6, delivery: 'run_moon' }));
  assert.equal(new SaveManager().data.delivery, undefined);
});

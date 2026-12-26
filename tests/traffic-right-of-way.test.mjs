import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.')) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const { overlap } = await import('../src/game/vehicles/footprint.ts');
const { footprintOf, TrafficManager } = await import('../src/game/vehicles/TrafficManager.ts');
const { JUNCTIONS } = await import('../src/game/traffic/junctions.ts');
const { IntersectionSystem, MODES } = await import('../src/game/traffic/signals.ts');
const { Vector3 } = await import('three');

const phys = { syncKinematicVehicle() {} };

// Half an hour of the game's own traffic. The player is far away unless `near` puts them by the
// junctions, where drivers obey the signals.
function soak({ minutes = 30, dt = 0.05, player, fault = false, leaveEvery = 0 }) {
  const traffic = new TrafficManager();
  traffic.init(phys);
  const signals = new IntersectionSystem(JUNCTIONS);
  if (fault) JUNCTIONS.forEach((_, j) => signals.override(j, MODES.FAULT));
  traffic.signals = signals.state;
  const last = new Map(traffic.cars.map((c) => [c.id, { x: c.position.x, z: c.position.z, time: 0 }]));
  const touching = new Map();
  let longest = 0;
  let left = 0;
  let leaveAt = leaveEvery;
  for (let time = dt; time < minutes * 60; time += dt) {
    signals.step(dt);
    if (leaveEvery && time > leaveAt) {
      // The player pulls each car over where it is, in turn, and walks off.
      leaveAt += leaveEvery;
      Object.assign(traffic.cars[left++ % traffic.cars.length], { parked: true, speed: 0, vx: 0, vz: 0 });
    }
    traffic.update(dt, phys, player);
    for (const [i, c] of traffic.cars.entries()) {
      const was = last.get(c.id);
      if (c.parked || Math.hypot(c.position.x - was.x, c.position.z - was.z) > 5) {
        last.set(c.id, { x: c.position.x, z: c.position.z, time });
      } else longest = Math.max(longest, time - was.time);
      for (const other of traffic.cars.slice(i + 1)) {
        const depth = overlap(footprintOf(c), footprintOf(other));
        if (depth > 0.01) {
          const pair = `${c.id} ${other.id}`;
          touching.set(pair, Math.max(touching.get(pair) ?? 0, Number(depth.toFixed(2))));
        }
      }
    }
  }
  return { touching: [...touching], longest, left };
}

const nowhere = new Vector3(5000, 0, 5000);
const inTown = new Vector3(60, 0, -90);

for (const [name, options] of [
  ['with nobody near', { player: nowhere }],
  ['at the signals', { player: inTown }],
  ['at failed signals', { player: inTown, fault: true }],
  ['at 30 frames a second', { player: inTown, dt: 1 / 30 }],
]) {
  test(`half an hour of traffic ${name}: no two vehicles touch and none is stuck`, () => {
    const { touching, longest } = soak(options);
    assert.deepEqual(touching, []);
    assert.ok(longest < 60, `a vehicle stood for ${longest.toFixed(0)} s`);
  });
}

test('cars the player leaves in the road do not lock the traffic up', () => {
  for (const leaveEvery of [47, 61, 113]) {
    const { touching, longest, left } = soak({ player: inTown, leaveEvery });
    assert.ok(left > 10);
    assert.deepEqual(touching, [], `every ${leaveEvery} s`);
    assert.ok(longest < 120, `every ${leaveEvery} s a vehicle stood for ${longest.toFixed(0)} s`);
  }
});

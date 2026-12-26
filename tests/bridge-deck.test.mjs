import assert from 'node:assert/strict';
import { test } from 'node:test';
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
const { BRIDGE_ROUTE } = await import('../src/game/vehicles/RoadNetwork.ts');
const { isOnLand } = await import('../src/game/world/land.ts');

/** The clearance `VehicleController` asks of the ground under the player's car. */
const CAR_PAD = 1.2;

test('the whole outer lane, bends included, is ground the player can drive on', () => {
  const points = BRIDGE_ROUTE.waypoints;
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    const steps = Math.max(1, Math.ceil(from.distanceTo(to) / 0.2));
    for (let k = 0; k < steps; k++) {
      const { x, z } = from.clone().lerp(to, k / steps);
      assert.ok(isOnLand(x, z, CAR_PAD), `off the deck at ${x.toFixed(1)}, ${z.toFixed(1)}`);
    }
  });
});

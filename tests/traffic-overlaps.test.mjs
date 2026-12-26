import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordOverlaps } from '../scripts/traffic_overlaps.mjs';

const car = (id, x, z, yaw) => ({ id, footprint: { x, z, yaw, halfWidth: 1.1, halfLength: 2.2 } });
// Two cars cross at right angles, clipping for a fraction of a second.
const at = (t) => [car('a', -2.1 + 12 * t, 0, Math.PI / 2), car('b', 0, -6.9 + 12 * t, 0)];
const overlapsSampledEvery = (steps) => {
  const found = new Map();
  for (let i = 0; i <= 20; i += steps) recordOverlaps(found, at(i * 0.05), i * 0.05);
  return [...found.values()];
};

test('checking every simulation step catches a crossing that quarter-second samples miss', () => {
  assert.deepEqual(overlapsSampledEvery(10), []);
  assert.equal(overlapsSampledEvery(1)[0]?.pair, 'a b');
});

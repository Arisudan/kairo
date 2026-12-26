import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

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
const { IntersectionSystem, MODES, SIGNAL, STRIDE, EW, NS } = await import('../src/game/traffic/signals.ts');
const { JUNCTIONS } = await import('../src/game/traffic/junctions.ts');
const { SignalLights, POSTS } = await import('../src/game/traffic/SignalLights.ts');
const { PolicePriority } = await import('../src/game/traffic/PolicePriority.ts');
const { DISTRICT_ROADS, ROAD_PADS } = await import('../src/game/world/Districts.ts');
const { NORTH_QUARTER_STREETS } = await import('../src/game/world/NorthQuarter.ts');

const HOSPITAL = JUNCTIONS.findIndex((j) => j.id === 'hospital_corner');
/** Police cars at the mouth of the hospital corner, and one far from every post. */
const WESTBOUND = { x: -25, z: -43, yaw: -Math.PI / 2 };
const NORTHBOUND = { x: -37, z: -43, yaw: Math.PI };
const FAR = { x: 60, z: 10, yaw: 0 };

function setup() {
  const lights = new SignalLights();
  const system = new IntersectionSystem(JUNCTIONS);
  const calls = [];
  const police = new PolicePriority(lights, {
    override: (...call) => {
      calls.push(call);
      system.override(...call);
    },
  });
  const run = (seconds) => {
    for (let t = 0; t < seconds; t += 0.05) system.step(0.05);
  };
  const lamp = (group) => system.state[HOSPITAL * STRIDE + group];
  return { lights, system, police, calls, run, lamp };
}

test('turning at a junction moves police priority to the new road', () => {
  const { police, calls, run, lamp } = setup();
  police.steer(WESTBOUND);
  police.steer(WESTBOUND);
  run(20);
  assert.equal(lamp(EW), SIGNAL.GREEN);
  police.steer(NORTHBOUND);
  run(20);
  assert.equal(lamp(NS), SIGNAL.GREEN);
  assert.equal(lamp(EW), SIGNAL.RED);
  assert.deepEqual(calls, [[HOSPITAL, MODES.PRIORITY, 0], [HOSPITAL, MODES.PRIORITY, 1]]);
});

test('a police car that leaves hands the junction back', () => {
  for (const leaves of [FAR, null]) {
    const { police, calls } = setup();
    police.steer(WESTBOUND);
    police.steer(leaves);
    assert.deepEqual(calls.at(-1), [HOSPITAL, MODES.AUTO]);
  }
});

test('a police car driving away does not repair a knocked-down signal', () => {
  const { lights, system, police, calls, run, lamp } = setup();
  police.steer(WESTBOUND);
  const post = lights.posts.find((p) => p.junction === HOSPITAL);
  assert.equal(lights.hit(post.x, post.z), HOSPITAL);
  system.override(HOSPITAL, MODES.FAULT);
  police.steer(WESTBOUND);
  police.steer(FAR);
  police.steer(WESTBOUND); // coming back must not take it over either
  police.steer(null);
  assert.deepEqual(calls, [[HOSPITAL, MODES.PRIORITY, 0]]);
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    run(0.5);
    seen.add(lamp(EW));
  }
  assert.deepEqual([...seen].sort(), [SIGNAL.RED, SIGNAL.OFF].sort(), 'still flashing red');
});

test('no signal post stands on the roadway', () => {
  const paved = [...DISTRICT_ROADS, ...ROAD_PADS, ...NORTH_QUARTER_STREETS];
  for (const post of POSTS) {
    const on = paved.find((r) => post.x > r.minX && post.x < r.maxX && post.z > r.minZ && post.z < r.maxZ);
    assert.ok(!on, `${JUNCTIONS[post.junction].id} ${post.heading} at ${post.x}, ${post.z} is on ${JSON.stringify(on)}`);
  }
});

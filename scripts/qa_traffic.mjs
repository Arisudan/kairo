// Two minutes of simulated road traffic in the built game. Run `npm run build` first.
// Following distance and stopping at signals and crosswalks are covered by
// tests/vehicle-models.test.mjs, tests/vehicle-collisions.test.mjs and tests/traffic-signals.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { recordOverlaps } from './traffic_overlaps.mjs';

const PORT = 4324;
const URL = `http://127.0.0.1:${PORT}/Kairo/`;
const OUT = path.resolve('evidence/traffic');
const SECONDS = 120;
fs.mkdirSync(OUT, { recursive: true });

const preview = spawn('npx', ['astro', 'preview', '--port', String(PORT), '--host', '127.0.0.1'], { stdio: 'ignore', detached: true });
let browser;
try {
  for (let attempt = 0; ; attempt++) {
    if (await fetch(URL).then((r) => r.ok, () => false)) break;
    assert(attempt < 60, 'Preview server did not start within 30 s');
    await new Promise((r) => setTimeout(r, 500));
  }
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.addInitScript(() => localStorage.setItem('kairo_profile_v1', JSON.stringify({ version: 1, name: 'QA Scout', gender: 'male' })));
  const errors = [];
  const models = new Set();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('keeping the placeholder')) errors.push(m.text()); });
  page.on('response', (r) => { const m = r.url().match(/models\/vehicles\/(sedan|taxi|van)\.glb/); if (m && r.ok()) models.add(m[1]); });
  await page.goto(URL);
  await page.locator('#entry-play').click();
  await page.waitForFunction(() => window.__KAIRO_STARTUP__ && window.__KAIRO__, null, { timeout: 120000 });
  await page.waitForFunction(() => window.__KAIRO__.meshCounts.traffic > 30, null, { timeout: 60000 });
  await page.evaluate(() => window.__KAIRO__.setManualStepping(true));
  assert.deepEqual([...models].sort(), ['sedan', 'taxi', 'van']);

  const read = () => page.evaluate(() => window.__KAIRO__.cars);
  const travelled = new Map();
  let previous = await read();
  const overlaps = new Map(); // pair -> first and worst moment their collision boxes intersect
  const spun = new Set();
  for (let second = 1; second <= SECONDS; second++) {
    // One second of steps, keeping the cars after each one.
    const frames = await page.evaluate(() => {
      const seen = [];
      window.__KAIRO__.stepSimulation(20, 0.05, () => seen.push(window.__KAIRO__.cars));
      return seen;
    });
    assert.equal(frames.length, 20);
    frames.forEach((cars, i) => recordOverlaps(overlaps, cars, Number((second - 1 + (i + 1) * 0.05).toFixed(2))));
    const cars = frames.at(-1);
    cars.forEach((car, i) => {
      const step = Math.hypot(car.pos[0] - previous[i].pos[0], car.pos[1] - previous[i].pos[1]);
      travelled.set(car.id, (travelled.get(car.id) ?? 0) + step);
      if (car.wheelSpin > previous[i].wheelSpin) spun.add(car.id);
    });
    previous = cars;
    if (second === 60) await page.screenshot({ path: path.join(OUT, 'traffic-60s.png') });
  }

  const result = {
    simulatedSeconds: SECONDS,
    models: [...models].sort(),
    metresTravelled: Object.fromEntries([...travelled].map(([id, m]) => [id, Math.round(m)])),
    wheelsTurned: spun.size,
    overlaps: [...overlaps.values()],
    errors,
  };
  fs.writeFileSync(path.join(OUT, 'traffic-report.json'), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
  for (const [id, metres] of travelled) assert(metres > 50, `${id} travelled only ${metres.toFixed(1)} m`);
  assert.equal(spun.size, travelled.size, 'every vehicle\'s wheels should turn');
  assert.deepEqual([...overlaps.values()], [], 'vehicle collision boxes intersected');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  try { process.kill(-preview.pid); } catch { spawnSync('npx', ['astro', 'preview', 'stop']); } // astro may background itself
}

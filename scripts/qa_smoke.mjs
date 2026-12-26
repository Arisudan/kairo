import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';


const PORT = 4323;
const URL = `http://127.0.0.1:${PORT}/Kairo/`;
const OUT = path.resolve('evidence/smoke');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

const QA_PROFILE = { version: 1, name: 'QA Scout', gender: 'male' };
async function seedProfile(context) {
  await context.addInitScript((profile) => {
    localStorage.setItem('kairo_profile_v1', JSON.stringify(profile));
  }, QA_PROFILE);
}
async function enterGame(page) {
  await page.locator('#entry-play').click();
  await page.waitForFunction(
    () => Boolean(window.__KAIRO__ && document.getElementById('world')?.classList.contains('ready')),
    { timeout: 120000 },
  );
  await page.waitForFunction(() => Boolean(window.__KAIRO_STARTUP__), { timeout: 120000 });
  const player = await page.evaluate(() => ({
    position: window.__KAIRO__.playerPos,
    playable: window.__KAIRO__.playerPlayable,
    standIn: window.__KAIRO__.standInReady,
    authored: window.__KAIRO__.authoredAvatarReady,
  }));
  assert(Array.isArray(player.position) && player.position.every(Number.isFinite),
    'The first playable frame needs a finite, controllable player position');
  assert(player.playable === true, 'The first playable frame must report playerPlayable');
  assert(typeof player.authored === 'boolean' && player.standIn === !player.authored,
    `Exactly one of stand-in or authored avatar should represent the player: ${JSON.stringify(player)}`);
}

// Tab stays inside the dialog, and closing gives focus back to whatever opened it.
async function checkMapFocus(page, label) {
  await page.locator('#w-map-open').press('Enter');
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return { inside: Boolean(a?.closest('#w-map')), name: a?.getAttribute('aria-label') || a?.dataset?.id || a?.id || '' };
  });
  assert((await focused()).name === 'Close map', `${label}: the map should open with focus on Close`);
  await page.keyboard.press('Shift+Tab');
  const last = await focused();
  assert(last.inside && last.name !== 'Close map', `${label}: Shift+Tab left the map: ${JSON.stringify(last)}`);
  await page.keyboard.press('Tab');
  const wrapped = await focused();
  assert(wrapped.name === 'Close map', `${label}: Tab did not wrap to the first control: ${JSON.stringify(wrapped)}`);
  await page.keyboard.press('Escape');
  assert((await page.evaluate(() => document.activeElement?.id)) === 'w-map-open',
    `${label}: closing the map did not restore focus`);
}

// Real touch input, so the drag and pinch go through the browser's own pointer events.
async function checkMapGestures(page) {
  const cdp = await page.context().newCDPSession(page);
  const view = async () => (await page.getAttribute('#w-map .wmap-svg', 'viewBox')).split(' ').map(Number);
  const box = await page.locator('#w-map .wmap-svg').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 3;
  const touch = async (frames) => {
    for (const [i, points] of frames.entries()) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart',
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const steps = [0, 1, 2, 3, 4, 5];
  const fitted = await view();
  await touch(steps.map((i) => [[cx - 30 - i * 12, cy], [cx + 30 + i * 12, cy]]));
  const pinched = await view();
  assert(pinched[2] < fitted[2] * 0.7, `Pinch did not zoom the map: ${fitted[2]} -> ${pinched[2]}`);
  await touch(steps.map((i) => [[cx - i * 14, cy]]));
  const dragged = await view();
  assert(dragged[0] > pinched[0] + 0.5 && dragged[2] === pinched[2], `Drag did not pan the map: ${pinched} -> ${dragged}`);
  await cdp.detach();
  return { fittedWidth: fitted[2], pinchedWidth: pinched[2], pannedBy: Number((dragged[0] - pinched[0]).toFixed(2)) };
}

// World Map: open and close, search, select and preview a route. Run on desktop and phone.
async function checkWorldMap(page, label) {
  const dialog = page.locator('#w-map .wmap-panel');
  await page.keyboard.press('KeyM');
  assert(await dialog.isVisible(), `${label}: M did not open the World Map`);
  await page.keyboard.press('Escape');
  assert(!(await dialog.isVisible()), `${label}: Escape did not close the World Map`);
  await page.click('#w-map-open');
  assert(await dialog.isVisible(), `${label}: the Map button did not open the World Map`);
  const box = await dialog.boundingBox();
  const view = page.viewportSize();
  assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height,
    `${label}: the map does not fit the viewport: ${JSON.stringify(box)}`);
  await page.locator('#w-map .wmap-search').fill('research');
  assert((await page.locator('#w-map .wmap-list button').count()) === 0 &&
    (await page.locator('#w-map .wmap-planned').count()) === 1,
    `${label}: a planned district must be named but not selectable`);
  const before = await page.evaluate(() => window.__KAIRO__.playerPos);
  await page.locator('#w-map .wmap-search').pressSequentially(' wasdm');
  await page.locator('#w-map .wmap-search').fill('field workbench');
  assert(await dialog.isVisible(), `${label}: typing M in the search closed the map`);
  await page.evaluate(() => window.__KAIRO__.stepSimulation(8, 0.05));
  const typed = await page.evaluate(() => window.__KAIRO__.playerPos);
  assert(Math.hypot(typed[0] - before[0], typed[2] - before[2]) < 0.02, `${label}: typing moved the player`);
  await page.locator('#w-map .wmap-list button[data-id="toolkit"]').press('Enter');
  assert((await page.evaluate(() => document.activeElement?.dataset?.id)) === 'toolkit',
    `${label}: choosing a place from the keyboard lost focus`);
  const detail = await page.textContent('#w-map .wmap-detail');
  const route = await page.getAttribute('#w-map .wmap-route', 'points');
  assert(/\d+ m on foot/.test(detail) && route.split(' ').length > 1, `${label}: no route preview: ${detail}`);
  await page.screenshot({ path: path.join(OUT, `map-${label}.png`) });
  return { detail, waypoints: route.split(' ').length - 1 };
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function startupSummary(metrics) {
  return {
    landingVisibleMs: metrics.landingVisibleMs,
    playClickMs: metrics.playClickMs,
    firstSceneRenderMs: metrics.firstSceneRenderMs,
    firstPlayableMs: metrics.firstPlayableMs,
    timeToFirstPlayableMs: metrics.timeToFirstPlayableMs,
    authoredAvatarReadyAtFirstPlayable: metrics.authoredAvatarReadyAtFirstPlayable,
    transferBytes: metrics.transferBytes,
    encodedBytes: metrics.encodedBytes,
    decodedBytes: metrics.decodedBytes,
    resourceCount: metrics.resourceCount,
    heavyTransferBytes: metrics.heavyTransferBytes,
    heavyEncodedBytes: metrics.heavyEncodedBytes,
    heavyResourceCount: metrics.heavyResourceCount,
    phases: metrics.phaseTimeline,
    resources: metrics.resources,
  };
}

async function runThrottledBootPair(browser, iteration) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await seedProfile(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 100,
    downloadThroughput: 20 * 1024 * 1024 / 8,
    uploadThroughput: 2 * 1024 * 1024 / 8,
    connectionType: 'cellular4g',
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  const run = async (cacheLabel) => {
    await page.goto(URL, { waitUntil: 'domcontentloaded' });
    await page.locator('#entry-screen').waitFor({ state: 'visible' });
    await enterGame(page);
    const metrics = await page.evaluate(() => window.__KAIRO_STARTUP__);
    const summary = startupSummary(metrics);
    assert(Number.isFinite(summary.timeToFirstPlayableMs) && summary.timeToFirstPlayableMs > 0,
      `Missing ${cacheLabel} time-to-first-playable for run ${iteration}`);
    return summary;
  };

  const cold = await run('cold');
  await page.reload({ waitUntil: 'domcontentloaded' });
  const warm = await run('warm');
  await cdp.detach();
  await context.close();
  return { iteration, cold, warm };
}

const preview = spawn('npx', ['astro', 'preview', '--port', String(PORT), '--host', '127.0.0.1'], {
  stdio: 'ignore',
  detached: true,
});

for (let attempt = 0; ; attempt++) {
  if (await fetch(URL).then((r) => r.ok, () => false)) break;
  if (attempt > 60) {
    process.kill(-preview.pid);
    throw new Error('Preview server did not start within 30 s');
  }
  await new Promise((r) => setTimeout(r, 500));
}

const results = { consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], checks: {} };

try {
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader'],
  });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await seedProfile(context);
  // Each build of the debug API makes exactly one lookup of this GL extension.
  await context.addInitScript(() => {
    window.__debugBuilds = 0;
    const original = WebGL2RenderingContext.prototype.getExtension;
    WebGL2RenderingContext.prototype.getExtension = function (name) {
      if (name === 'WEBGL_debug_renderer_info') window.__debugBuilds++;
      return original.call(this, name);
    };
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') results.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => results.pageErrors.push(String(err)));
  page.on('requestfailed', (req) => {
    results.failedRequests.push(`${req.method()} ${req.url()} -> ${req.failure()?.errorText}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) results.httpErrors.push({ page: 'desktop', status: response.status(), url: response.url() });
  });

  const prePlayHeavy = [];
  const firstPlayAssetResponses = [];
  const firstPlayAssetTasks = [];
  page.on('response', (response) => {
    const url = response.url();
    if ((!url.includes('.glb') && !url.includes('.wasm')) ||
        url.includes('/models/npcs/') ||
        url.includes('/models/characters/female.glb')) return;
    firstPlayAssetTasks.push(response.body().then((body) => {
      firstPlayAssetResponses.push({ name: url, bytes: body.byteLength });
    }).catch(() => {
      firstPlayAssetResponses.push({ name: url, bytes: 0 });
    }));
  });
  page.on('request', (request) => {
    if (/\.(?:glb|wasm)(?:$|\?)/i.test(request.url())) prePlayHeavy.push(request.url());
  });
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.locator('#entry-screen').waitFor({ state: 'visible' });
  assert(await page.locator('#entry-play').isVisible(), 'Entry screen did not show the saved QA profile');
  const desktopPanel = await page.locator('.entry-panel').boundingBox();
  assert(desktopPanel && desktopPanel.x >= 0 && desktopPanel.y >= 0 &&
    desktopPanel.x + desktopPanel.width <= 1920 && desktopPanel.y + desktopPanel.height <= 1080,
    'Entry profile panel escaped the 1920x1080 viewport');
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT, 'entry-desktop.png'), fullPage: true });
  assert(prePlayHeavy.length === 0, `Heavy game assets requested before Play: ${prePlayHeavy.join(', ')}`);
  results.checks.entryShell = { visibleBeforePlay: true, heavyRequestsBeforePlay: prePlayHeavy.length };
  await enterGame(page);
  const debugBuilds = await page.evaluate(async () => {
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const before = window.__debugBuilds;
    await frames();
    const idle = window.__debugBuilds - before;
    const first = window.__KAIRO__;
    await frames();
    return { idle, total: window.__debugBuilds - before, same: window.__KAIRO__ === first };
  });
  assert(debugBuilds.idle === 0, `Debug API was built during ordinary frames: ${debugBuilds.idle}`);
  assert(debugBuilds.total <= 1 && debugBuilds.same, `Debug API was rebuilt on a later read: ${JSON.stringify(debugBuilds)}`);
  // The three placeholder cars are 18 meshes; the authored models replace them with more.
  await page.waitForFunction(() => window.__KAIRO__.meshCounts.traffic > 30, null, { timeout: 30000 });
  await page.evaluate(() => window.__KAIRO__.setManualStepping(true));

  // A first render is only "first playable" if player input already moves the explorer.
  // The lightweight stand-in is intentionally controllable while the authored rig streams.
  const firstPlayableStart = await page.evaluate(() => window.__KAIRO__.playerPos);
  await page.click('#w-mode-adv');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.05));
  await page.keyboard.down('KeyW');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(8, 0.05));
  await page.keyboard.up('KeyW');
  const firstPlayableEnd = await page.evaluate(() => window.__KAIRO__.playerPos);
  const firstPlayableMovement = Math.hypot(
    firstPlayableEnd[0] - firstPlayableStart[0],
    firstPlayableEnd[2] - firstPlayableStart[2],
  );
  assert(firstPlayableMovement > 0.05,
    `First-playable event fired before movement input worked: ${firstPlayableMovement.toFixed(3)} m`);
  results.checks.firstPlayableControls = {
    movementMeters: Number(firstPlayableMovement.toFixed(3)),
    standInAllowed: true,
  };
  await page.evaluate((position) => window.__KAIRO__.teleportPlayer(position[0], position[2]), firstPlayableStart);
  await page.click('#w-mode-town');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.05));

  const startupMetrics = await page.evaluate(() => window.__KAIRO_STARTUP__);
  assert(Number.isFinite(startupMetrics.timeToFirstPlayableMs) && startupMetrics.timeToFirstPlayableMs > 0,
    'Expected measured time-to-first-playable');
  await Promise.all(firstPlayAssetTasks);
  const postPlayCoreAssetBytes = firstPlayAssetResponses.reduce((sum, item) => sum + item.bytes, 0);
  assert(firstPlayAssetResponses.length > 0 && postPlayCoreAssetBytes > 0,
    'Expected direct post-Play core GLB/WASM response byte measurements');
  results.checks.startupMetrics = {
    ...startupMetrics,
    postPlayCoreAssets: firstPlayAssetResponses,
    postPlayCoreAssetBytes,
    postPlayCoreAssetMiB: Number((postPlayCoreAssetBytes / (1024 * 1024)).toFixed(2)),
  };
  await page.locator('#entry-screen').waitFor({ state: 'hidden' });
  await page.screenshot({ path: path.join(OUT, 'world-first-playable.png'), fullPage: false });
  // Capture only the Three.js canvas (no DOM HUD) as an authentic KAIRO hero still.
  const sceneOnlyStyle = await page.addStyleTag({
    content: '#world > :not(#world-canvas) { visibility: hidden !important; } #world-canvas { visibility: visible !important; }',
  });
  await page.locator('#world-canvas').screenshot({ path: path.join(OUT, 'kairo-world-scene.png') });
  await sceneOnlyStyle.evaluate((element) => element.remove());

  const beforeProfileTyping = await page.evaluate(() => window.__KAIRO__.playerPos);
  // Clear any earlier click-to-move route so this checks only typed key leakage.
  await page.evaluate((position) => window.__KAIRO__.teleportPlayer(position[0], position[2]), beforeProfileTyping);
  // Keyboard focus over the 3D scene: a dark ring edged in cream, so one of the two always contrasts (issue #41).
  await page.evaluate(() => document.activeElement?.blur());
  const rings = {};
  for (let i = 0; i < 40 && Object.keys(rings).length < 9; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(250); // tile shadows fade in
    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      const s = getComputedStyle(el);
      return { id: el.id, ring: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`, halo: s.boxShadow };
    });
    if (['w-work', 'w-nav-build', 'w-nav-community', 'w-plain', 'w-map-open', 'w-zin', 'w-zout', 'w-fit', 'w-home'].includes(ring.id)) rings[ring.id] = ring;
  }
  assert(Object.keys(rings).length === 9, `Tab did not reach every HUD control: ${Object.keys(rings)}`);
  for (const r of Object.values(rings)) {
    assert(r.ring === 'solid 3px rgb(42, 37, 33)' && r.halo === 'rgb(255, 246, 227) 0px 0px 0px 6px',
      `Weak keyboard focus ring: ${JSON.stringify(r)}`);
  }
  results.checks.focusRings = Object.keys(rings);
  await page.evaluate(() => document.activeElement?.blur());

  await page.click('#w-plain');
  await page.click('#entry-edit');
  await page.locator('#entry-name').fill('WASD');
  await page.locator('#entry-name').focus();
  const profileFocus = await page.evaluate(() => ({
    activeId: document.activeElement?.id ?? null,
    entryHidden: document.getElementById('entry-screen')?.hidden ?? true,
    entryExiting: document.getElementById('entry-screen')?.classList.contains('is-exiting') ?? false,
  }));
  assert(profileFocus.activeId === 'entry-name' && !profileFocus.entryHidden && !profileFocus.entryExiting,
    `Profile editor did not retain focus while typing: ${JSON.stringify(profileFocus)}`);
  await page.keyboard.press('W');
  await page.keyboard.press('A');
  await page.keyboard.press('S');
  await page.keyboard.press('D');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(12, 0.05));
  const afterProfileTyping = await page.evaluate(() => window.__KAIRO__.playerPos);
  assert(Math.hypot(afterProfileTyping[0] - beforeProfileTyping[0], afterProfileTyping[2] - beforeProfileTyping[2]) < 0.02,
    `Typing WASD in the profile editor leaked into player movement: before=${JSON.stringify(beforeProfileTyping)}, after=${JSON.stringify(afterProfileTyping)}`);
  await page.keyboard.press('Escape');
  assert(await page.locator('#entry-welcome').isVisible(), 'Escape should return from profile editor to welcome');
  await page.keyboard.press('Escape');

  // Town View: "Walk there" follows the previewed route with the game's own click-to-move.
  {
    const start = await page.evaluate(() => window.__KAIRO__.playerPos);
    await checkMapFocus(page, 'desktop');
    const preview = await checkWorldMap(page, 'desktop');
    await page.click('#w-map .wmap-go');
    await page.evaluate(() => window.__KAIRO__.stepSimulation(30, 0.05));
    const walked = await page.evaluate(() => window.__KAIRO__.playerPos);
    const moved = Math.hypot(walked[0] - start[0], walked[2] - start[2]);
    assert(moved > 1, `Walk there did not move the player: ${moved}`);
    await page.screenshot({ path: path.join(OUT, 'map-route-in-world.png') });
    // Adventure Mode only guides: the player stays put until they steer.
    await page.evaluate((p) => window.__KAIRO__.teleportPlayer(p[0], p[2]), start);
    await page.click('#w-mode-adv');
    await page.click('#w-map-open');
    assert((await page.locator('#w-map .wmap-list button[data-id="drone15"]').count()) === 0, 'The removed pin is still listed');
    await page.click('#w-map .wmap-list button[data-id="toolkit"]');
    await page.click('#w-map .wmap-go');
    await page.evaluate(() => window.__KAIRO__.stepSimulation(20, 0.05));
    const still = await page.evaluate(() => window.__KAIRO__.playerPos);
    const ragdoll = await page.evaluate(() => window.__KAIRO__.ragdollState);
    assert(Math.hypot(still[0] - start[0], still[2] - start[2]) < 0.1,
      `Guidance must not walk for the player: ${JSON.stringify({ start, walked, still, ragdoll })}`);
    const guide = await page.textContent('.wguide span');
    assert(/Field Workbench: \d+ m /.test(guide), `No guidance shown: ${guide}`);
    await page.click('.wguide button');
    await page.click('#w-mode-town');
    results.checks.worldMapDesktop = { ...preview, walkedMeters: Number(moved.toFixed(2)), guide };

    // Every city place, on the real scene: standing where its route ends, the map says you are there.
    // Teleported rather than walked, so a vehicle in the way cannot make this flaky.
    await page.click('#w-map-open');
    await page.fill('#w-map .wmap-search', '');
    for (const id of ['toolkit', 'sweepsar', 'walle']) {
      const row = `#w-map .wmap-list button[data-id="${id}"]`;
      await page.evaluate((p) => window.__KAIRO__.teleportPlayer(p[0], p[2]), start);
      await page.click(row);
      const route = await page.getAttribute('#w-map .wmap-route', 'points');
      const [x, z] = route.split(' ').at(-1).split(',').map(Number);
      await page.evaluate(([px, pz]) => window.__KAIRO__.teleportPlayer(px, pz), [x, z]);
      await page.click(row);
      const detail = await page.textContent('#w-map .wmap-detail');
      assert(detail.startsWith('You are at'), `${id}: at the route's end the map says "${detail}"`);
    }
    await page.keyboard.press('Escape');
    await page.evaluate((p) => window.__KAIRO__.teleportPlayer(p[0], p[2]), start);
  }

  const navTexts = await page.$$eval('nav.r-nav button', (els) => els.map((e) => e.textContent?.trim()));
  assert(
    JSON.stringify(navTexts) === JSON.stringify(['World', 'Build', 'Community']),
    `Unexpected nav: ${JSON.stringify(navTexts)}`,
  );
  results.checks.gameFirstNav = navTexts;

  const regCheck = await page.evaluate(() => window.__KAIRO__.validateContributorRegistry());
  assert(regCheck.ok === true, `Registry invalid: ${JSON.stringify(regCheck.errors)}`);
  results.checks.registryValidation = regCheck;

  // The entry overlay must not be covered by the site bar, and must not block the page without scripts.
  {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const plain = await ctx.newPage();
    await plain.goto(URL);
    assert(!(await plain.locator('#entry-screen').isVisible()), 'Entry overlay blocks the no-script fallback');
    assert(await plain.locator('#main').isVisible(), 'No-script fallback page is not visible');
    await ctx.close();
    const other = await browser.newPage();
    await other.goto(URL);
    assert(!(await other.locator('header.bar').isVisible()), 'Site bar overlaps the entry screen');
    const hero = await other.evaluate(async () => {
      const img = document.querySelector('.entry-backdrop');
      await img.decode();
      const res = await fetch(img.currentSrc);
      return { url: img.currentSrc, bytes: (await res.arrayBuffer()).byteLength };
    });
    assert(hero.url.endsWith('.webp') && hero.bytes <= 250 * 1024, `Entry backdrop over budget: ${JSON.stringify(hero)}`);
    results.checks.entryHero = hero;
    await other.click('#entry-new');
    // A user must be able to scroll to the profile submit button on a short landscape phone.
    await other.setViewportSize({ width: 844, height: 390 });
    await other.mouse.move(400, 200);
    await other.mouse.wheel(0, 2000);
    await other.waitForFunction(() => document.querySelector('#entry-profile-form button[type="submit"]').getBoundingClientRect().bottom <= innerHeight, null, { timeout: 5000 });
    await other.close();
  }

  // Entry shell must stay lightweight with 3D off and on browsers without WebGL 2.
  {
    const other = await browser.newPage();
    await seedProfile(other.context());
    await other.goto(URL + '?3d=0');
    assert(await other.locator('#entry-screen').isVisible(), '3D-off entry shell not visible');
    const beforePlay = await other.evaluate(() => performance.getEntriesByType('resource')
      .filter((r) => /\.(?:glb|wasm)(?:$|\?)/i.test(r.name)).map((r) => r.name));
    assert(beforePlay.length === 0, '3D-off entry requested heavy assets');
    await other.close();
  }
  {
    const other = await browser.newPage();
    await seedProfile(other.context());
    await other.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
    await other.goto(URL);
    assert(await other.locator('#entry-screen').isVisible(), 'No-WebGL entry shell not visible');
    await other.click('#entry-play');
    assert(await other.locator('#entry-fatal-error').isVisible(), 'No-WebGL Play should show an explicit error');
    const retryNavigation = other.waitForEvent('framenavigated');
    await other.click('#entry-retry');
    await retryNavigation;
    await other.locator('#entry-screen').waitFor({ state: 'visible' });
    await other.click('#entry-play');
    assert(await other.locator('#entry-fatal-error').isVisible(), 'Retry should re-run the entry boot and report the still-present WebGL blocker');
    const heavy = await other.evaluate(() => performance.getEntriesByType('resource')
      .filter((r) => /\.(?:glb|wasm)(?:$|\?)/i.test(r.name)).map((r) => r.name));
    assert(heavy.length === 0, `No-WebGL browser downloaded game assets: ${heavy.join(', ')}`);
    await other.close();
  }

  // New profile creation, validation, avatar choice and browser-local persistence.
  {
    const profileCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const profilePage = await profileCtx.newPage();
    const heavyBeforePlay = [];
    profilePage.on('request', (request) => {
      if (/\.(?:glb|wasm)(?:$|\?)/i.test(request.url())) heavyBeforePlay.push(request.url());
    });
    await profilePage.goto(URL, { waitUntil: 'domcontentloaded' });
    assert(await profilePage.locator('#entry-new').isVisible() && !(await profilePage.locator('#entry-play').isVisible()),
      'New visitor should see New Game and nothing to continue');
    // The menu works from the keyboard, and each item brings its own 3D view.
    await profilePage.keyboard.press('ArrowDown');
    assert(await profilePage.locator('[data-scene-view="settings"].is-active').count() === 1, 'Arrow keys did not move the title menu');
    await profilePage.keyboard.press('Enter');
    await profilePage.click('#entry-quality');
    assert((await profilePage.locator('#entry-quality').textContent()) === 'Graphics: Medium', 'Graphics setting did not change');
    await profilePage.keyboard.press('Escape');
    await profilePage.click('#entry-new');
    assert(await profilePage.locator('#entry-profile-form').isVisible(), 'New Game should open profile creation');
    await profilePage.locator('#entry-name').fill('Bad<script>');
    await profilePage.locator('#entry-profile-form button[type="submit"]').click();
    assert(await profilePage.locator('#entry-profile-error').isVisible(), 'Invalid profile name should be rejected');
    await profilePage.locator('#entry-name').fill('Mira Coast');
    await profilePage.locator('[data-gender="female"]').click();
    await profilePage.locator('#entry-profile-form button[type="submit"]').click();
    assert(await profilePage.locator('#entry-welcome').isVisible(), 'Valid profile should open the welcome card');
    const displayedProfileName = await profilePage.locator('#entry-profile-name').textContent();
    const storedProfileForDebug = await profilePage.evaluate(() => localStorage.getItem('kairo_profile_v1'));
    assert(displayedProfileName === 'Mira Coast',
      `Profile name not displayed; visible=${JSON.stringify(displayedProfileName)}, stored=${JSON.stringify(storedProfileForDebug)}`);
    assert((await profilePage.locator('#entry-profile-role').textContent()).includes('Female'), 'Selected avatar identity not displayed');
    await profilePage.click('#entry-edit');
    await profilePage.locator('#entry-name').fill('Uncommitted');
    await profilePage.locator('[data-gender="male"]').click();
    await profilePage.keyboard.press('Escape');
    assert(await profilePage.locator('#entry-welcome').isVisible(), 'Escape should return from profile editing');
    assert((await profilePage.locator('#entry-profile-name').textContent()) === 'Mira Coast', 'Cancelled edit changed the committed profile');
    await profilePage.click('#entry-edit');
    await profilePage.locator('#entry-name').fill('Mira Coastal');
    await profilePage.locator('[data-gender="male"]').click();
    await profilePage.locator('#entry-profile-form button[type="submit"]').click();
    const storedProfile = await profilePage.evaluate(() => JSON.parse(localStorage.getItem('kairo_profile_v1') || 'null'));
    assert(storedProfile?.name === 'Mira Coastal' && storedProfile.gender === 'male', 'Explorer profile was not persisted locally');
    await profilePage.reload({ waitUntil: 'domcontentloaded' });
    assert(await profilePage.locator('#entry-welcome').isVisible(), 'Saved profile should be shown after reload');
    assert((await profilePage.locator('#entry-profile-name').textContent()) === 'Mira Coastal', 'Saved profile name was not restored');
    assert(heavyBeforePlay.length === 0, `Profile flow requested game assets before Play: ${heavyBeforePlay.join(', ')}`);
    results.checks.profilePersistence = { name: storedProfile.name, gender: storedProfile.gender, heavyRequestsBeforePlay: heavyBeforePlay.length };
    await profileCtx.close();
  }

  // Legacy saves from the old key are recognised as returning players without overwriting progress.
  {
    const legacyCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await legacyCtx.addInitScript(() => {
      localStorage.setItem('arisudan_world_save_v1', JSON.stringify({
        version: 1, character: 'female', currency: 987, reputation: 55,
        inventory: { wood: 11, components: 2 },
      }));
    });
    const legacyPage = await legacyCtx.newPage();
    await legacyPage.goto(URL, { waitUntil: 'domcontentloaded' });
    assert(await legacyPage.locator('#entry-welcome').isVisible(), 'Legacy save should show Welcome Back');
    assert((await legacyPage.locator('#entry-profile-name').textContent()) === 'Explorer', 'Legacy save fallback profile should use Explorer');
    assert((await legacyPage.locator('#entry-profile-role').textContent()).includes('Female'), 'Legacy avatar identity was not restored');
    await enterGame(legacyPage);
    await legacyPage.evaluate(() => window.__KAIRO__.setManualStepping(true));
    const restored = await legacyPage.evaluate(() => ({
      currency: window.__KAIRO__.currency,
      character: window.__KAIRO__.character,
      save: JSON.parse(localStorage.getItem('kairo_save_v1') || '{}'),
    }));
    assert(restored.currency === 987 && restored.character === 'female', `Legacy game progress or avatar was lost: ${JSON.stringify(restored)}`);
    assert(restored.save.inventory?.wood === 11, 'Legacy inventory was not preserved');
    results.checks.legacySaveEntry = { currency: restored.currency, character: restored.character, wood: restored.save.inventory.wood };
    await legacyCtx.close();
  }

  // The player faces the way they travel (rigs look along +Z). Own page: walking advances the economy.
  const walkerContext = await browser.newContext();
  await seedProfile(walkerContext);
  const walker = await walkerContext.newPage();
  await walker.goto(URL);
  await enterGame(walker);
  await walker.evaluate(() => window.__KAIRO__.setManualStepping(true));
  await walker.click('#w-mode-adv');
  // A spot with nothing to bump into, so travel must match the pressed direction exactly
  const open = await walker.evaluate(() => {
    const clear = (x, z) => {
      for (let dx = -1.7; dx <= 1.7; dx += 0.17)
        for (let dz = -1.7; dz <= 1.7; dz += 0.17)
          if (Math.hypot(dx, dz) <= 1.7 && !window.__KAIRO__.isWalkable(x + dx, z + dz)) return false;
      return true;
    };
    for (let x = -16; x <= 100; x += 1) for (let z = -15; z <= 20; z += 1) if (clear(x, z)) return [x, z];
    return null;
  });
  assert(open, 'No open ground for the heading check');
  // Both rigs: eight directions, travel along the body while turning, reversals, stop/restart, a corner
  const headings = [];
  const turns = [];
  const read = () => walker.evaluate(() => {
    const k = window.__KAIRO__;
    return { pos: k.playerPos, yaw: k.playerYaw, clip: k.playerClip };
  });
  const step = (n) => walker.evaluate((count) => window.__KAIRO__.stepSimulation(count, 0.05), n);
  const wrap = (a) => Math.abs(Math.atan2(Math.sin(a), Math.cos(a)));
  const travel = (a, b) => Math.atan2(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]);
  const moved = (a, b) => Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]);
  const reset = async () => {
    await walker.evaluate(([x, z]) => window.__KAIRO__.teleportPlayer(x, z), open);
    await step(20);
  };
  const eight = [['KeyW'], ['KeyW', 'KeyD'], ['KeyD'], ['KeyS', 'KeyD'], ['KeyS'], ['KeyS', 'KeyA'], ['KeyA'], ['KeyW', 'KeyA']];
  for (const rig of ['male', 'female']) {
    await walker.evaluate((g) => window.__KAIRO__.setPlayerGender(g), rig);
    for (const keys of eight) {
      await reset();
      for (const key of keys) await walker.keyboard.down(key);
      await step(5);
      const a = await read();
      await step(4);
      const b = await read();
      for (const key of keys) await walker.keyboard.up(key);
      const off = wrap(travel(a, b) - b.yaw);
      const name = `${rig} ${keys.join('+')}`;
      headings.push({ name, moved: Number(moved(a, b).toFixed(2)), off: Number(off.toFixed(3)), clip: b.clip });
      assert(moved(a, b) > 0.4 && off < 0.1, `${name}: ${JSON.stringify(headings.at(-1))}`);
    }
    for (const [name, first, second] of [['turn90', 'KeyW', 'KeyD'], ['turn180', 'KeyW', 'KeyS']]) {
      await reset();
      await walker.keyboard.down(first);
      await step(6);
      await walker.keyboard.up(first);
      await walker.keyboard.down(second);
      let prev = await read();
      let worst = 0;
      const clips = new Set();
      for (let i = 0; i < 8; i++) {
        await step(1);
        const now = await read();
        // Skating check: each frame's travel against the body's facing on that frame
        if (moved(prev, now) > 0.02) worst = Math.max(worst, wrap(travel(prev, now) - now.yaw));
        clips.add(now.clip);
        prev = now;
      }
      await walker.keyboard.up(second);
      turns.push({ name: `${rig} ${name}`, worstSkate: Number(worst.toFixed(3)), clips: [...clips] });
      assert(worst < 0.15, `${rig} ${name}: ${JSON.stringify(turns.at(-1))}`);
    }
    // Stop, then start again
    await reset();
    await walker.keyboard.down('KeyW');
    await step(6);
    await walker.keyboard.up('KeyW');
    await step(14);
    const stopped = await read();
    await step(6);
    const still = await read();
    assert(moved(stopped, still) < 0.02, `${rig}: still moving after release`);
    await walker.keyboard.down('KeyW');
    await step(6);
    await walker.keyboard.up('KeyW');
    assert(moved(still, await read()) > 0.4, `${rig}: did not restart`);
    // Click-to-move round an obstacle: the nearest spot whose straight line from here is blocked
    await reset();
    const goal = await walker.evaluate(([x, z]) => {
      const w = window.__KAIRO__.isWalkable;
      for (let r = 2.5; r <= 7; r += 0.5)
        for (let i = 0; i < 32; i++) {
          const gx = x + Math.cos((i * Math.PI) / 16) * r;
          const gz = z + Math.sin((i * Math.PI) / 16) * r;
          let blocked = false;
          for (let t = 0.05; t < 1; t += 0.05) if (!w(x + (gx - x) * t, z + (gz - z) * t)) blocked = true;
          if (blocked && w(gx, gz) && window.__KAIRO__.walkPlayerTo(gx, gz) > 1) return [gx, gz];
        }
      return null;
    }, open);
    assert(goal, `${rig}: no corner route found`);
    await step(160);
    const end = await read();
    const miss = Math.hypot(end.pos[0] - goal[0], end.pos[2] - goal[1]);
    turns.push({ name: `${rig} corner`, miss: Number(miss.toFixed(2)) });
    assert(miss < 0.6, `${rig}: stopped ${miss.toFixed(2)} short of the corner goal`);
  }
  results.checks.headings = headings;
  results.checks.turns = turns;
  await walker.context().close();

  // World menu curation + Credits & About KAIRO
  await page.click('#w-work');
  const menuText = await page.textContent('#w-work-menu');
  assert(menuText?.includes('KAIRO Central') && menuText?.includes('Contributor Island'), 'Missing islands in World menu');
  assert(menuText?.includes('[A]') || menuText?.includes('[B]') || menuText?.includes('[C]'), 'Missing exhibit tier badges in World menu');
  await page.click('#w-about');
  assert((await page.textContent('#w-card .c-title')) === 'KAIRO World Credits', 'Expected Credits modal');
  await page.click('#w-card .c-close');
  await page.click('#w-work');
  await page.click('#w-resume');
  assert((await page.textContent('#w-card .c-title')) === 'About KAIRO', 'Expected About KAIRO modal');
  await page.click('#w-card .c-close');

  // Contributor Island travel + customisation
  const beforeCommunity = await page.evaluate(() => window.__KAIRO__.playerPos);
  await page.click('#w-nav-community');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.03));
  const guided = await page.evaluate(() => ({
    position: window.__KAIRO__.playerPos,
    island: window.__KAIRO__.islandId,
    text: document.querySelector('.wguide:not([hidden]) span')?.textContent ?? '',
  }));
  assert(guided.island === 'main_city' && Math.hypot(guided.position[0] - beforeCommunity[0], guided.position[2] - beforeCommunity[2]) < 1,
    `Community must not teleport: ${JSON.stringify(guided)}`);
  assert(guided.text.startsWith('Contributor Island:') && guided.text.includes('ferry'), `Expected ferry guidance, got: ${guided.text}`);
  results.checks.islandGuidance = guided;
  await page.evaluate(() => {
    window.__KAIRO__.travelToIsland('contributor_island');
    window.__KAIRO__.stepSimulation(1, 0.03);
  });
  assert((await page.textContent('#w-island-name')) === 'Contributor Island', 'Expected Contributor Island badge');
  assert((await page.locator('.wguide').isHidden()), 'Island guidance should end on arrival');
  await page.evaluate(() => window.__KAIRO__.inspectContributorPlot('plot_contrib_01'));
  await page.selectOption('#w-house-style', 'modern');
  await page.selectOption('#w-house-accent', 'teal');
  await page.click('#w-house-apply');
  await page.click('#w-card .c-close');
  await page.evaluate(() => window.__KAIRO__.travelToIsland('main_city'));
  assert((await page.textContent('#w-island-name')) === 'KAIRO Central', 'Expected KAIRO Central badge');

  // Township loop + water plot rejection + double-reward guard
  await page.click('#w-nav-build');
  await page.selectOption('#w-town-plot-select', 'plot_water_invalid');
  const waterMsg = (await page.textContent('#w-town-validation'))?.trim();
  assert(waterMsg?.includes('invalid terrain'), `Expected invalid terrain message, got: ${waterMsg}`);

  // An occupied plot would hide the new building inside another one (issue #30).
  const openPlots = await page.evaluate(() => [[-27, -4], [-27, 7]].map(([x, z]) => window.__KAIRO__.isWalkable(x, z)));
  assert(openPlots.every(Boolean), `Expected both town plots to start as open ground: ${openPlots}`);

  await page.selectOption('#w-town-plot-select', 'plot_town_01');
  await page.click('#w-sawmill-btn');
  await page.click('#w-build-workshop-btn');
  await page.click('#w-sawmill-btn');
  await page.click('[data-complete-order="order_sawmill_01"]');
  const doubleRes = await page.evaluate(() => window.__KAIRO__.township.completeOrder('order_sawmill_01'));
  assert(doubleRes.ok === false, 'Expected double-reward rejection');

  const stateAfter = await page.evaluate(() => window.__KAIRO__.township.getState());
  assert(stateAfter.currency === 310 && stateAfter.reputation === 50, `Unexpected currency/rep: ${JSON.stringify(stateAfter)}`);

  // Drain the initial harbour queue, then advance exactly one production interval.
  // This keeps the cottage scenario's currency expectation deterministic.
  await page.click('[data-collect="bld_harbour"]');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(110, 0.1));
  await page.click('[data-collect="bld_harbour"]');
  await page.click('#w-sawmill-btn');
  await page.selectOption('#w-town-plot-select', 'plot_town_02');
  await page.selectOption('#w-town-recipe-select', 'town_cottage');
  await page.click('#w-build-workshop-btn');
  await page.click('[data-complete-order="order_cottage_01"]');
  const doubleCottageRes = await page.evaluate(() => window.__KAIRO__.township.completeOrder('order_cottage_01'));
  assert(doubleCottageRes.ok === false, 'Expected double-reward rejection for order_cottage_01');
  const stateAfterCottage = await page.evaluate(() => window.__KAIRO__.township.getState());
  assert(
    stateAfterCottage.plots.plot_town_02?.buildingId === 'town_cottage' &&
      stateAfterCottage.completedOrders.includes('order_cottage_01') &&
      stateAfterCottage.currency === 385 &&
      stateAfterCottage.reputation === 82,
    `Unexpected cottage state: ${JSON.stringify(stateAfterCottage)}`,
  );
  results.checks.township = stateAfterCottage;

  // Buildings made in code block the player (issue #51); open ground beside them does not
  const walkable = await page.evaluate(() => {
    const at = window.__KAIRO__.isWalkable;
    return { house: at(384, 93), workshop: at(-27, -4), cottage: at(-27, 7), spawn: at(-3.6, 6.6), island: at(378.6, 102.9) };
  });
  assert(
    !walkable.house && !walkable.workshop && !walkable.cottage && walkable.spawn && walkable.island,
    `Unexpected building collision: ${JSON.stringify(walkable)}`,
  );
  results.checks.buildingCollision = walkable;

  // Ready counts update while Town Ops stays open (issue #52)
  const harbourCount = () => page.textContent('[data-ready="bld_harbour"]');
  await page.click('[data-collect="bld_harbour"]');
  assert((await harbourCount()) === '0', 'Expected harbour count 0 after collecting');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(120, 0.1));
  assert(Number(await harbourCount()) >= 1, 'Expected harbour count to refresh with the panel open');

  // Collect Transport Depot components + deliver electronics + upgrade facility check
  await page.click('[data-collect="bld_depot"]');
  await page.click('#w-deliver-btn');
  await page.click('[data-upgrade="bld_eng_hq"]');
  const afterEco = await page.evaluate(() => window.__KAIRO__.township.getState());
  assert(
    afterEco.inventory.components >= 1 && afterEco.inventory.electronics === 0 && afterEco.reputation > 82,
    `Unexpected economy state after collect/deliver/upgrade: ${JSON.stringify(afterEco)}`,
  );

  // Verify 3D canvas click on built Township building (plot_town_02 at [-27, 1.48, 7]) opens Township Operations with plot_town_02 selected
  await page.click('#w-ops-close');
  assert(await page.evaluate(() => document.getElementById('w-ops-panel')?.hidden === true), 'Expected ops panel closed');
  await page.evaluate(() => {
    window.__KAIRO__.travelToIsland('main_city');
    window.__KAIRO__.teleportPlayer(-21, 7);
    window.__KAIRO__.stepSimulation(2, 0.03);
  });
  // Town View centres on the player when it is entered, not when they are moved.
  await page.click('#w-mode-adv');
  await page.click('#w-mode-town');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(3, 0.03));
  const plot2Pt = await page.evaluate(() => window.__KAIRO__.projectWorldToScreen(-27, 1.48, 7));
  assert(plot2Pt.visible, 'Expected plot_town_02 visible on screen');
  await page.mouse.click(plot2Pt.x, plot2Pt.y);
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.03));
  const selectedAfter3DClick = await page.evaluate(() => ({
    panelHidden: document.getElementById('w-ops-panel')?.hidden,
    selectedPlot: document.getElementById('w-town-plot-select')?.value,
  }));
  assert(
    selectedAfter3DClick.panelHidden === false && selectedAfter3DClick.selectedPlot === 'plot_town_02',
    `Expected 3D click to open plot_town_02, got: ${JSON.stringify(selectedAfter3DClick)}`,
  );
  results.checks.raycast3DClick = selectedAfter3DClick;

  // Keyboard focus moves into a card, and closing gives it back (menu item and NPC dialogue).
  const focused = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || 'BODY');
  const inCard = () => page.waitForFunction(() => document.activeElement?.matches('#w-card .c-close'), null, { timeout: 5000 });
  await page.focus('#w-work');
  await page.keyboard.press('Enter');
  await page.focus('#w-about');
  await page.keyboard.press('Enter');
  await inCard();
  await page.keyboard.press('Escape');
  assert((await focused()) === 'w-work', `Focus after closing a menu card went to ${await focused()}`);

  await page.evaluate(() => {
    document.activeElement?.blur();
    const npc = window.__KAIRO__.npcs[0];
    window.__KAIRO__.teleportPlayer(npc.pos[0] + 0.6, npc.pos[1]);
    window.__KAIRO__.stepSimulation(1, 0.02);
  });
  await page.focus('#w-nav-community');
  await page.keyboard.press('KeyE');
  await inCard();
  const spoken = await page.getAttribute('#w-card', 'aria-label');
  assert(spoken === (await page.textContent('#w-card .c-title')), `NPC card is named ${spoken}`);
  await page.keyboard.press('Escape');
  assert((await focused()) === 'w-nav-community', `Focus after closing a dialogue went to ${await focused()}`);
  // With a mouse, nothing keeps focus afterwards, so Space still jumps.
  await page.click('#w-work');
  await page.click('#w-about');
  await inCard();
  await page.click('#w-card .c-close');
  assert((await focused()) === 'BODY', `Focus after closing a card with the mouse stayed on ${await focused()}`);

  // Nothing behind an open card or the welcome screen can be reached with Tab.
  const tabbed = async (count) => {
    const seen = [];
    for (let i = 0; i < count; i++) {
      await page.keyboard.press('Tab');
      seen.push(await page.evaluate(() => {
        const el = document.activeElement;
        if (el.closest('#world-pills, #world-pins') || el.id === 'w-ops-open') return `covered ${el.textContent.trim()}`;
        if (el.closest('.skip, header.bar, #main, footer:not(.entry-footer)')) return `page ${el.textContent.trim()}`;
        if (el.closest('#entry-screen')) return 'welcome';
        return el.closest('#w-card') ? 'card' : el.id || el.tagName;
      }));
    }
    return seen;
  };
  const behindCard = () => page.evaluate(() =>
    document.querySelectorAll('#world-pills button[tabindex], #world-pins button[tabindex]').length);
  await page.focus('#w-work');
  await page.keyboard.press('Enter');
  await page.focus('#w-about');
  await page.keyboard.press('Enter');
  await inCard();
  const overCard = await tabbed(40);
  assert(overCard.includes('card') && !overCard.some((s) => s.startsWith('covered')),
    `Tab reached controls behind the card: ${overCard}`);
  assert((await behindCard()) > 0, 'Pins and pills were not taken out of the tab order');
  await page.focus('#w-card .c-close');
  await page.keyboard.press('Escape');
  assert((await focused()) === 'w-work', `Focus after closing the card went to ${await focused()}`);
  assert((await behindCard()) === 0, 'Pins and pills stayed out of the tab order after the card closed');

  await page.click('#w-plain');
  // The welcome screen stays unfocusable until a frame advances its visibility transition, which can be late on CI.
  await page.waitForFunction(() => getComputedStyle(document.getElementById('entry-screen')).visibility === 'visible');
  const overWelcome = await tabbed(12);
  assert(overWelcome.includes('welcome') && !overWelcome.some((s) => s.startsWith('page') || s.startsWith('covered') || s.startsWith('w-')),
    `Tab reached the page behind the welcome screen: ${overWelcome}`);
  await page.click('#entry-play');
  await page.waitForFunction(() => !document.getElementById('world').inert);
  results.checks.cardFocus = 'ok';

  // Adversarial save sanitization & legacy v1 preservation checks
  await page.evaluate(() => {
    localStorage.setItem('kairo_save_v1', JSON.stringify({
      version: 2,
      mode: 'godmode',
      character: 'robot',
      islandId: 'atlantis',
      weather: 'meteor',
      timeOfDay: 'noon',
      position: ['bad', null, 9999],
      yaw: 3 * Math.PI,
      partnerYaw: -3 * Math.PI,
      currency: -50,
      reputation: 'NaN',
      inventory: { wood: 'hack', planks: -3, components: 1e12, hacked_item: 99 },
      buildingLevels: { bld_depot: 999999, bld_hacked: 99 },
      plots: {
        plot_town_01: { buildingId: 'bogus_bld', stage: 'built' },
        plot_town_02: { buildingId: 'town_cottage', stage: 'built' },
        plot_hacked: { buildingId: 'town_workshop', stage: 'built' },
      },
      missionProgress: {
        m1_talk_npc: 3.7,
        m2_drive_car: -5,
        m3_deliver_cargo: [1, 2],
        m_hacked: null,
      },
      completedMissions: ['m1_talk_npc', 'm_hacked'],
      collectedStamps: ['HANGAR', 'FAKE_STAMP'],
      completedOrders: ['order_sawmill_01', 'order_sawmill_01', 'order_fake'],
      unlockedIslands: ['atlantis'],
      contributorHouseCustom: { style: 'invalid_style', accent: 'invalid_accent' },
    }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterGame(page);
  await page.evaluate(() => window.__KAIRO__.setManualStepping(true));
  const sanitized = await page.evaluate(() => ({
    saveVersion: window.__KAIRO__.saveVersion,
    mode: window.__KAIRO__.mode,
    character: window.__KAIRO__.character,
    islandId: window.__KAIRO__.islandId,
    weather: window.__KAIRO__.weather,
    playerPos: window.__KAIRO__.playerPos,
    township: window.__KAIRO__.township.getState(),
    rawSave: JSON.parse(localStorage.getItem('kairo_save_v1') || '{}'),
  }));
  assert(sanitized.saveVersion === 6, 'Expected saveVersion 6');
  assert(sanitized.mode === 'town' && sanitized.character === 'male' && sanitized.islandId === 'main_city' && sanitized.weather === 'sunny', 'Expected invalid enums normalized');
  assert(sanitized.playerPos.every((n) => typeof n === 'number' && Number.isFinite(n)), 'Expected finite position vector');
  assert(sanitized.township.currency === 0 && sanitized.township.reputation === 10, 'Expected currency clamped to 0 and NaN rep fallback to default 10');
  assert(sanitized.township.inventory.wood === 4 && sanitized.township.inventory.planks === 0 && sanitized.township.inventory.components === 9999 && !('hacked_item' in sanitized.township.inventory), 'Expected polluted inventory sanitized and components clamped to 9999');
  assert(sanitized.rawSave.buildingLevels?.bld_depot === 10 && !('bld_hacked' in (sanitized.rawSave.buildingLevels || {})), 'Expected buildingLevels clamped to 10 and invalid stripped');
  assert(sanitized.township.plots.plot_town_01.stage === 'empty' && sanitized.township.plots.plot_town_02.stage === 'built' && !('plot_hacked' in sanitized.township.plots), 'Expected invalid plot sanitized while valid built plot preserved');
  assert(Math.abs(sanitized.rawSave.yaw) <= Math.PI && Math.abs(sanitized.rawSave.partnerYaw) <= Math.PI, 'Expected yaw wrapped to [-PI, PI]');
  assert(
    sanitized.rawSave.missionProgress?.m1_talk_npc === 3 &&
      sanitized.rawSave.missionProgress?.m2_drive_car === 0 &&
      !('m3_deliver_cargo' in sanitized.rawSave.missionProgress) &&
      !('m_hacked' in sanitized.rawSave.missionProgress),
    `Expected malformed missionProgress sanitized, got: ${JSON.stringify(sanitized.rawSave.missionProgress)}`,
  );
  assert(JSON.stringify(sanitized.rawSave.completedMissions) === JSON.stringify(['m1_talk_npc']), 'Expected completedMissions filtered');
  assert(JSON.stringify(sanitized.rawSave.collectedStamps) === JSON.stringify(['HANGAR']), 'Expected collectedStamps filtered');
  assert(JSON.stringify(sanitized.township.completedOrders) === JSON.stringify(['order_sawmill_01']), 'Expected invalid/duplicate orders stripped');
  assert(sanitized.rawSave.contributorHouseCustom?.style === 'cottage' && sanitized.rawSave.contributorHouseCustom?.accent === 'terracotta', 'Expected invalid house customisation fallback');
  assert(!sanitized.rawSave.unlockedIslands?.includes('atlantis'), 'Expected unknown island stripped');
  results.checks.malformedSanitized = sanitized;

  // Null/array JSON save pollution + legacy v1 preservation
  await page.evaluate(() => localStorage.setItem('kairo_save_v1', JSON.stringify([1, 2, 3])));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterGame(page);
  assert((await page.evaluate(() => window.__KAIRO__.currency)) === 250, 'Expected array save fallback to DEFAULT_SAVE');

  // Legacy arisudan_world_save_v1 migration + explicit reset does not resurrect legacy key
  await page.evaluate(() => {
    localStorage.removeItem('kairo_save_v1');
    localStorage.setItem('arisudan_world_save_v1', JSON.stringify({
      version: 1,
      character: 'female',
      currency: 888,
      reputation: 55,
      inventory: { wood: 7, components: 3 },
    }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterGame(page);
  await page.evaluate(() => window.__KAIRO__.setManualStepping(true));
  const legacyMigrated = await page.evaluate(() => ({
    migratedFrom: window.__KAIRO__.migratedFrom,
    saveError: window.__KAIRO__.saveError,
    currency: window.__KAIRO__.currency,
    legacyLeft: localStorage.getItem('arisudan_world_save_v1'),
  }));
  assert(legacyMigrated.migratedFrom === 'arisudan_world_save_v1' && legacyMigrated.currency === 888 && legacyMigrated.legacyLeft === null && legacyMigrated.saveError === null, `Legacy migration failed: ${JSON.stringify(legacyMigrated)}`);

  // Reset must clear both primary and legacy keys so reloading does not resurrect old save
  await page.evaluate(() => {
    localStorage.setItem('arisudan_world_save_v1', JSON.stringify({ version: 1, currency: 999 }));
    window.__KAIRO__.resetSave();
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterGame(page);
  assert((await page.evaluate(() => window.__KAIRO__.currency)) === 250, 'Expected reset to prevent legacy save resurrection');

  await page.evaluate(() => {
    localStorage.setItem('kairo_save_v1', JSON.stringify({
      version: 1,
      character: 'female',
      currency: 777,
      reputation: 42,
      inventory: { wood: 6, electronics: 2 },
    }));
    const profile = JSON.parse(localStorage.getItem('kairo_profile_v1') || '{}');
    profile.gender = 'female';
    localStorage.setItem('kairo_profile_v1', JSON.stringify(profile));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await enterGame(page);
  await page.evaluate(() => window.__KAIRO__.setManualStepping(true));
  const v1Preserved = await page.evaluate(() => ({
    character: window.__KAIRO__.character,
    township: window.__KAIRO__.township.getState(),
  }));
  assert(v1Preserved.character === 'male' && v1Preserved.township.currency === 777 && v1Preserved.township.reputation === 42 && v1Preserved.township.inventory.wood === 6, 'Expected profile avatar and existing v1 gameplay progress to be preserved');
  results.checks.v1Preserved = v1Preserved;

  // Sea between the harbour and Contributor Island, with no bridge across it
  const navSea = await page.evaluate(() => ({
    oldBridgeGone: !window.__KAIRO__.isWalkable(64.5, 12.9),
    openSeaBlocked: !window.__KAIRO__.isWalkable(250, 60),
    pierWalkable: window.__KAIRO__.isWalkable(87, 16),
    islandWalkable: window.__KAIRO__.isWalkable(384, 102.9),
  }));
  assert(Object.values(navSea).every(Boolean), `Nav boundary failed: ${JSON.stringify(navSea)}`);
  results.checks.navigation = navSea;

  await page.click('#w-mode-adv');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.03));
  assert((await page.evaluate(() => window.__KAIRO__.mode)) === 'adventure', 'Expected adventure mode');
  const beforeChar = await page.evaluate(() => window.__KAIRO__.character);
  await page.click('#w-char-switch');
  // The other GLB streams asynchronously; wait for the real controller state, not one simulation tick.
  await page.waitForFunction((previous) => window.__KAIRO__.character !== previous, beforeChar, { timeout: 120000 });
  assert((await page.evaluate(() => window.__KAIRO__.character)) !== beforeChar, 'Expected deferred character toggle');
  await page.click('#w-mode-town');
  await page.evaluate(() => window.__KAIRO__.stepSimulation(1, 0.03));
  assert((await page.evaluate(() => window.__KAIRO__.mode)) === 'town', 'Expected town mode');

  // Mid-tier startup profile: Chromium, 4x CPU slowdown, 20 Mbps down, 2 Mbps up, 100 ms RTT.
  // Each isolated context gives one cold-cache boot followed by one warm-cache reload.
  // Close the functional-test page first: it is still decoding residents in this browser and
  // would compete with the boots being timed.
  await context.close();
  const startupPairs = [];
  for (let i = 1; i <= 3; i++) startupPairs.push(await runThrottledBootPair(browser, i));
  const coldTimes = startupPairs.map((pair) => pair.cold.timeToFirstPlayableMs);
  const warmTimes = startupPairs.map((pair) => pair.warm.timeToFirstPlayableMs);
  // The first-playable budget includes every resource fetched after Play (dynamic JS,
  // city/character GLBs and Rapier WASM), not only the model files.
  const criticalBytes = startupPairs.flatMap((pair) => [pair.cold, pair.warm])
    .map((run) => Math.max(run.transferBytes || 0, run.encodedBytes || 0));
  const performanceReport = {
    profile: { browser: 'Chromium', viewport: '1920x1080', cpuSlowdown: '4x', downloadMbps: 20, uploadMbps: 2, latencyMs: 100 },
    coldP50Ms: percentile(coldTimes, 0.50),
    coldP75Ms: percentile(coldTimes, 0.75),
    warmP50Ms: percentile(warmTimes, 0.50),
    warmP75Ms: percentile(warmTimes, 0.75),
    maxCriticalPathBytes: Math.max(...criticalBytes),
    maxHeavyAssetTransferBytes: Math.max(...startupPairs.flatMap((pair) => [pair.cold, pair.warm])
      .map((run) => Math.max(run.heavyTransferBytes || 0, run.heavyEncodedBytes || 0))),
    runs: startupPairs,
  };
  results.checks.startupBenchmark = performanceReport;
  console.log('KAIRO startup benchmark:', JSON.stringify(performanceReport));
  assert(performanceReport.maxCriticalPathBytes <= 18 * 1024 * 1024,
    `Critical startup path exceeded 18 MiB: ${performanceReport.maxCriticalPathBytes} bytes`);
  assert(performanceReport.coldP75Ms <= 8000,
    `Cold first-playable p75 exceeded 8 s: ${performanceReport.coldP75Ms} ms`);

  // Avatar readiness: hold the authored model back, then fail it outright.
  const readState = (p) => p.evaluate(() => ({
    playable: window.__KAIRO__.playerPlayable,
    standIn: window.__KAIRO__.standInReady,
    authored: window.__KAIRO__.authoredAvatarReady,
    failed: window.__KAIRO__.authoredAvatarFailed,
  }));
  const walk = async (p) => {
    await p.evaluate(() => window.__KAIRO__.setManualStepping(true));
    await p.click('#w-mode-adv');
    const from = await p.evaluate(() => window.__KAIRO__.playerPos);
    let best = 0;
    // Try both ways so a wall behind the spawn point cannot hide working input.
    for (const key of ['KeyW', 'KeyS']) {
      await p.keyboard.down(key);
      await p.evaluate(() => window.__KAIRO__.stepSimulation(8, 0.05));
      await p.keyboard.up(key);
      const to = await p.evaluate(() => window.__KAIRO__.playerPos);
      best = Math.max(best, Math.hypot(to[0] - from[0], to[2] - from[2]));
    }
    return Number(best.toFixed(3));
  };
  const avatarUrl = '**/models/characters/male.glb';
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await seedProfile(ctx);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await ctx.route(avatarUrl, async (route) => { await held; await route.continue(); });
    const p = await ctx.newPage();
    await p.goto(URL, { waitUntil: 'domcontentloaded' });
    await enterGame(p);
    const before = await readState(p);
    assert(before.playable && before.standIn && !before.authored && !before.failed,
      `Stand-in state at first playable is wrong: ${JSON.stringify(before)}`);
    const standInMoved = await walk(p);
    assert(standInMoved > 0.05, `Stand-in did not move: ${standInMoved} m`);
    release();
    await p.waitForFunction(() => {
      window.__KAIRO__.stepSimulation(1, 0.05);
      return window.__KAIRO__.authoredAvatarReady;
    }, null, { timeout: 120000, polling: 250 });
    const after = await readState(p);
    assert(after.authored && !after.standIn && !after.failed, `Authored state is wrong: ${JSON.stringify(after)}`);
    assert(await p.evaluate(() => performance.getEntriesByName('kairo:authored-avatar-ready').length === 1),
      'Authored avatar readiness was not recorded');
    results.checks.avatarReadiness = { before, standInMoved, after };
    await ctx.close();
  }
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await seedProfile(ctx);
    await ctx.route(avatarUrl, (route) => route.fulfill({ status: 404, body: '' }));
    const p = await ctx.newPage(); // its expected 404 is kept out of the shared error lists
    await p.goto(URL, { waitUntil: 'domcontentloaded' });
    await enterGame(p);
    await p.waitForFunction(() => window.__KAIRO__.authoredAvatarFailed, null, { timeout: 120000 });
    const state = await readState(p);
    assert(state.playable && state.standIn && !state.authored, `A failed model must not look ready: ${JSON.stringify(state)}`);
    assert(await p.evaluate(() => performance.getEntriesByName('kairo:authored-avatar-ready').length === 0),
      'A failed model was recorded as ready');
    const moved = await walk(p);
    assert(moved > 0.05, `Stand-in did not move after the model failed: ${moved} m`);
    results.checks.avatarFailure = { state, moved };
    await ctx.close();
  }

  // Mobile 390x844
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await seedProfile(mCtx);
  const mPage = await mCtx.newPage();
  mPage.on('console', (msg) => {
    if (msg.type() === 'error') results.consoleErrors.push(`[mobile] ${msg.text()}`);
  });
  mPage.on('pageerror', (err) => results.pageErrors.push(`[mobile] ${err}`));
  mPage.on('response', (response) => {
    if (response.status() >= 400) results.httpErrors.push({ page: 'mobile', status: response.status(), url: response.url() });
  });
  mPage.on('requestfailed', (req) => {
    results.failedRequests.push(`[mobile] ${req.url()} -> ${req.failure()?.errorText}`);
  });
  const ragdollRequests = [];
  mPage.on('request', (request) => {
    if (/RagdollController/i.test(request.url())) ragdollRequests.push(request.url());
  });
  await mPage.goto(URL, { waitUntil: 'domcontentloaded' });
  await mPage.locator('#entry-screen').waitFor({ state: 'visible' });
  const mobilePanel = await mPage.locator('.entry-panel').boundingBox();
  assert(mobilePanel && mobilePanel.x >= 0 && mobilePanel.x + mobilePanel.width <= 390,
    'Entry profile panel overflowed the 390px mobile viewport');
  await mPage.screenshot({ path: path.join(OUT, 'entry-mobile.png'), fullPage: true });
  await enterGame(mPage);
  // In-world mobile evidence: a settled scene, on screen, movable by touch joystick.
  await mPage.waitForFunction(() => window.__KAIRO__.authoredAvatarReady, null, { timeout: 120000 });
  await mPage.locator('#entry-screen').waitFor({ state: 'hidden' });
  await mPage.click('#w-mode-adv');
  await mPage.evaluate(() => window.__KAIRO__.setManualStepping(true));
  const canvas = await mPage.locator('#world-canvas').boundingBox();
  assert(await mPage.locator('#world-canvas').isVisible() && canvas && canvas.width > 0 && canvas.height > 0 &&
    canvas.x >= 0 && canvas.y >= 0 && canvas.x + canvas.width <= 390.5 && canvas.y + canvas.height <= 844.5,
    `Mobile canvas is not inside the viewport: ${JSON.stringify(canvas)}`);
  const joy = await mPage.locator('#w-touch .joy').boundingBox();
  assert(joy, 'Touch joystick is not visible on mobile');
  const guide = await mPage.locator('#w-plain').boundingBox();
  assert(guide && (guide.y + guide.height <= joy.y || guide.x >= joy.x + joy.width),
    `Guide button overlaps the joystick: ${JSON.stringify({ guide, joy })}`);
  const start = await mPage.evaluate(() => window.__KAIRO__.playerPos);
  let touchMoved = 0;
  for (const dy of [-1, 1]) {
    await mPage.mouse.move(joy.x + joy.width / 2, joy.y + joy.height / 2);
    await mPage.mouse.down();
    await mPage.mouse.move(joy.x + joy.width / 2, joy.y + joy.height / 2 + (dy * joy.height) / 2);
    await mPage.evaluate(() => window.__KAIRO__.stepSimulation(8, 0.05));
    await mPage.mouse.up();
    const now = await mPage.evaluate(() => window.__KAIRO__.playerPos);
    assert(now.every(Number.isFinite), 'Mobile player position is not finite');
    touchMoved = Math.max(touchMoved, Math.hypot(now[0] - start[0], now[2] - start[2]));
  }
  assert(touchMoved > 0.05, `Joystick did not move the player: ${touchMoved.toFixed(3)} m`);
  await mPage.evaluate(() => window.__KAIRO__.stepSimulation(20, 0.05));
  const overflow = await mPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 0, `Mobile world overflows horizontally by ${overflow}px`);
  await mPage.screenshot({ path: path.join(OUT, 'world-mobile-390x844.png') });
  results.checks.mobileWorld = { canvas, touchMovedMeters: Number(touchMoved.toFixed(3)), overflowPx: overflow };
  results.checks.worldMapMobile = await checkWorldMap(mPage, 'mobile');
  results.checks.worldMapGestures = await checkMapGestures(mPage);
  await mPage.click('#w-map .wmap-close');

  // A walk that runs into something is announced once, then the notice clears. Phone layout.
  await mPage.evaluate(() => {
    window.__blockedSaid = [];
    const el = document.querySelector('.wblocked');
    new MutationObserver(() => el.textContent && window.__blockedSaid.push(el.textContent))
      .observe(el, { childList: true, characterData: true, subtree: true });
    // Straight off toward -z, ignoring the walking grid, so something solid is in the way.
    window.__KAIRO__.walkStraightTo(window.__KAIRO__.playerPos[0], -90);
  });
  await mPage.evaluate(() => window.__KAIRO__.stepSimulation(120, 0.05));
  await mPage.screenshot({ path: path.join(OUT, 'walk-blocked-mobile.png') });
  const notice = await mPage.locator('.wblocked').boundingBox();
  assert(notice && notice.x >= 0 && notice.x + notice.width <= 390, `Blocked notice off screen: ${JSON.stringify(notice)}`);
  await mPage.evaluate(() => window.__KAIRO__.stepSimulation(160, 0.05));
  const said = await mPage.evaluate(() => window.__blockedSaid);
  assert(said.length === 1 && said[0].startsWith('Path blocked'), `Expected one blocked notice, got ${JSON.stringify(said)}`);
  assert((await mPage.textContent('.wblocked')) === '', 'The blocked notice did not clear');
  results.checks.walkBlockedNotice = said[0];
  await mPage.evaluate(() => window.__KAIRO__.setManualStepping(false));
  const ragdollBeforeRequest = await mPage.evaluate(() =>
    performance.getEntriesByType('resource').some((item) => /RagdollController/i.test(item.name)));
  assert(!ragdollBeforeRequest && ragdollRequests.length === 0,
    'Optional ragdoll module was downloaded before the player requested it');
  const ragdollStateAfterRequest = await mPage.evaluate(async () => {
    await window.__KAIRO__.triggerRagdoll();
    return window.__KAIRO__.ragdollState;
  });
  assert(ragdollStateAfterRequest === 'active', 'Deferred ragdoll should activate when explicitly requested');
  assert(ragdollRequests.length > 0, 'Ragdoll chunk should load on demand after the request');
  results.checks.ragdollOnDemand = { initialRequests: ragdollBeforeRequest ? 1 : 0, requestsAfterInput: ragdollRequests.length };
  await mPage.evaluate(() => window.__KAIRO__.setManualStepping(true));
  await mPage.click('#w-nav-community');

  // The way out of the 3D world stays visible, uncovered and finger-sized on phones, both ways up (issue #40).
  await mPage.evaluate(() => window.__KAIRO__.setManualStepping(false));
  const exits = [];
  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await mPage.setViewportSize({ width, height });
    for (const mode of ['town', 'adv']) {
      await mPage.click(`#w-mode-${mode}`);
      await mPage.waitForTimeout(400);
      const exit = await mPage.evaluate(() => {
        const button = document.getElementById('w-plain');
        const { x, y, width: w, height: h } = button.getBoundingClientRect();
        const hit = document.elementFromPoint(x + w / 2, y + h / 2);
        const inside = x >= 0 && y >= 0 && x + w <= window.innerWidth && y + h <= window.innerHeight;
        return { w, h, inside, uncovered: hit === button, name: button.textContent.trim() };
      });
      assert(exit.inside && exit.uncovered && exit.w >= 44 && exit.h >= 44 && exit.name,
        `Exit button unusable at ${width}x${height} ${mode}: ${JSON.stringify(exit)}`);
      exits.push(`${width}x${height}-${mode}`);
    }
  }
  await mPage.focus('#w-plain');
  await mPage.keyboard.press('Shift+Tab');
  await mPage.keyboard.press('Tab');
  const ring = await mPage.evaluate(() => `${document.activeElement.id} ${getComputedStyle(document.activeElement).outlineStyle}`);
  assert(ring === 'w-plain solid', `Exit button has no visible keyboard focus: ${ring}`);
  await mPage.keyboard.press('Enter');

  await mCtx.close();
  // A fresh phone context: the map gesture checks above leave touch emulation off.
  const pCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await seedProfile(pCtx);
  const pPage = await pCtx.newPage();
  pPage.on('pageerror', (error) => results.pageErrors.push(error.message));
  await pPage.goto(URL);
  await enterGame(pPage);
  // Leaving on a phone must show the plain page itself, readable and uncovered, and offer the way back.
  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await pPage.setViewportSize({ width, height });
    for (const mode of ['town', 'adv']) {
      if (!(await pPage.evaluate(() => document.documentElement.classList.contains('world-on')))) {
        await pPage.click('#mode-toggle');
        await pPage.click('#entry-play');
      }
      await pPage.click(`#w-mode-${mode}`);
      await pPage.tap('#w-plain');
      await pPage.waitForTimeout(300);
      const plain = await pPage.evaluate(() => {
        const heading = document.querySelector('#main h1, #main h2');
        const { x, y, width: w, height: h } = heading.getBoundingClientRect();
        const hit = document.elementFromPoint(x + Math.min(w / 2, 20), y + h / 2);
        const back = document.getElementById('mode-toggle').getBoundingClientRect();
        return {
          readable: h > 0 && y >= 0 && y < window.innerHeight && heading.contains(hit),
          welcomeGone: document.getElementById('entry-screen').hidden,
          back: [back.width, back.height],
          focus: document.activeElement.id,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      assert(plain.readable && plain.welcomeGone && plain.back[0] >= 44 && plain.back[1] >= 44 &&
        plain.focus === 'mode-toggle' && plain.overflow <= 0,
        `Plain page unusable after exit at ${width}x${height} ${mode}: ${JSON.stringify(plain)}`);
      await pPage.keyboard.press('m');
      assert(await pPage.locator('#w-map').isHidden(), 'The map key still reaches the game from the plain page');
      // Diagnostic image only; the assertions above are the check. Slow CI renderers can time out here.
      await pPage.screenshot({ path: path.join(OUT, `plain-${width}x${height}-${mode}.png`) })
        .catch((error) => console.warn(`Plain page screenshot skipped: ${error.message.split('\n')[0]}`));
    }
  }
  await pPage.keyboard.press('Enter');
  assert(await pPage.locator('#entry-edit').isVisible(), 'Profile choices are not reachable from the plain page');
  await pPage.click('#entry-play');
  assert(await pPage.evaluate(() => document.documentElement.classList.contains('world-on')), 'Resume did not return to the 3D world');

  // Phone: the same for a card and for the welcome screen, and the ring survives forced colours.
  await pPage.setViewportSize({ width: 390, height: 844 });
  const escaped = async () => {
    const seen = [];
    for (let i = 0; i < 25; i++) {
      await pPage.keyboard.press('Tab');
      seen.push(await pPage.evaluate(() => {
        const el = document.activeElement;
        const behind = el.closest('#world-pills, #world-pins') ||
          (document.documentElement.classList.contains('entry-open') && el.closest('.skip, header.bar, #world, #main, footer:not(.entry-footer)'));
        return behind ? el.textContent.trim() || el.tagName : '';
      }));
    }
    return seen.filter(Boolean);
  };
  await pPage.click('#w-work');
  await pPage.click('#w-about');
  await pPage.waitForFunction(() => document.activeElement?.matches('#w-card .c-close'));
  let leaked = await escaped();
  assert(leaked.length === 0, `Phone: Tab reached controls behind the card: ${leaked}`);
  // Diagnostic image only, as above.
  await pPage.screenshot({ path: path.join(OUT, 'focus-card-mobile.png') })
    .catch((error) => console.warn(`Focus-card screenshot skipped: ${error.message.split('\n')[0]}`));
  await pPage.click('#w-card .c-close');
  await pPage.tap('#w-plain');
  await pPage.click('#mode-toggle');
  leaked = await escaped();
  assert(leaked.length === 0, `Phone: Tab reached the page behind the welcome screen: ${leaked}`);
  await pPage.click('#entry-play');
  await pPage.emulateMedia({ forcedColors: 'active' });
  await pPage.focus('#w-work');
  await pPage.keyboard.press('Shift+Tab');
  await pPage.keyboard.press('Tab');
  const forced = await pPage.evaluate(() => `${document.activeElement.id} ${getComputedStyle(document.activeElement).outlineStyle}`);
  assert(forced === 'w-work solid', `No focus ring in forced colours: ${forced}`);
  // Diagnostic image only, as above.
  await pPage.screenshot({ path: path.join(OUT, 'focus-forced-colors-mobile.png') })
    .catch((error) => console.warn(`Forced-colours screenshot skipped: ${error.message.split('\n')[0]}`));
  await pCtx.close();
  results.checks.mobileExit = exits;
  await browser.close();

  console.log('KAIRO HTTP errors:', JSON.stringify(results.httpErrors));
  assert(results.consoleErrors.length === 0,
    `Console errors: ${results.consoleErrors.join('; ')}; HTTP errors: ${JSON.stringify(results.httpErrors)}`);
  assert(results.pageErrors.length === 0, `Page errors: ${results.pageErrors.join('; ')}`);
  assert(results.failedRequests.length === 0, `Failed requests: ${results.failedRequests.join('; ')}`);

  fs.writeFileSync(path.join(OUT, 'smoke_results.json'), JSON.stringify(results, null, 2));
  console.log('KAIRO smoke suite passed:', JSON.stringify(results.checks));
} finally {
  // Persist diagnostics even when an assertion fails; do not ship stale evidence from checkout.
  try {
    fs.writeFileSync(path.join(OUT, 'smoke_results.json'), JSON.stringify(results, null, 2));
  } catch (error) {
    console.error('Could not write smoke diagnostics:', error);
  }
  try {
    process.kill(-preview.pid);
  } catch {
    // ignore
  }
}

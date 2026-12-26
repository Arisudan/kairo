import { CITY_MODEL_SCALE, worldY } from '../world/scale.ts';
import { parseSettings, pixelRatioFor, SETTINGS_STORAGE_KEY, type EntrySettings } from '../entry/settings';
import { buildNorthQuarter } from '../world/NorthQuarter.ts';
import { buildDistricts, LANDMARKS } from '../world/Districts.ts';
import { WorldStreamer } from '../world/WorldStreamer.ts';
import {
  AmbientLight,
  Box3,
  CanvasTexture,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  PCFSoftShadowMap,
  Plane,
  PlaneGeometry,
  Raycaster,
  RepeatWrapping,
  RingGeometry,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
 type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getExhibitByPinId } from '../../data/kairoRegistry';
import {
  CONTRIBUTOR_PLOTS,
  HOUSE_ACCENT_HEX,
  HOUSE_STYLE_LABELS,
  getContributionsForContributor,
  getContributorForPlot,
  isSafeHttpUrl,
  validateContributorRegistry,
  type HouseAccent,
  type HouseStyle,
} from '../../data/contributorRegistry';
import { CameraManager } from '../camera/CameraManager';
import { CharacterController, type InputState } from '../characters/CharacterController';
import { AudioManager } from '../audio/AudioManager';
import { moveToSpawn } from './travelTransition';
import { EventBus } from './EventBus';
import { GameClock } from './GameClock';
import { GameState } from './GameState';
import type { CharacterGender, DistrictDef, GameMode, MarkerAnchor, PinData, WorldData } from './types';
import { EconomyManager } from '../economy/EconomyManager';
import { TOWN_PLOTS, TownshipManager } from '../economy/TownshipManager';
import { buildContributorIsland } from '../islands/ContributorIsland';
import { getIslandConfig } from '../islands/IslandRegistry';
import { islandAt, islandPlace, planRoute, type MapPlace } from '../map/mapModel';
import { WorldMap } from '../map/WorldMap';
import { MissionManager } from '../missions/MissionManager';
import { DeliveryManager } from '../economy/DeliveryManager';
import { DeliveryBeacon } from '../world/DeliveryBeacon';
import { DeliveryTracker } from '../ui/DeliveryTracker';
import { NavigationManager } from '../navigation/NavigationManager';
import { NPCManager } from '../npcs/NPCManager';
import { createCardFocus } from './cardFocus';
import type { NPCController } from '../npcs/NPCController';
import type { VehicleSample } from '../npcs/NPCBehaviourManager';
import { colliderBoxes, PhysicsWorld } from '../physics/PhysicsWorld';
import { SaveManager } from '../save/SaveManager';
import { RideManager } from '../transport/RideManager';
import { Airfield, airSpotAt } from '../transport/Airfield';
import { Scenery } from '../world/Scenery';
import { SignalClient } from '../traffic/SignalClient';
import { CROSSINGS, SignalLights } from '../traffic/SignalLights';
import { JUNCTIONS } from '../traffic/junctions';
import { MODES, waitsAtKerb } from '../traffic/signals';
import { CROSSERS, PASSENGERS } from '../npcs/Passengers';
import { CHECK_IN, GATE, ISLAND_BOARD } from '../../data/airportPlan';
import { Ferry } from '../transport/Ferry';
import { ferryRoute, TransportManager } from '../transport/TransportManager';
import { GameHUD } from '../ui/GameHUD';
import { footprintOf, TrafficManager, VEHICLES } from '../vehicles/TrafficManager';
import { isOnRaisedGround } from '../world/terrain';
import { VehicleController } from '../vehicles/VehicleController';
import { EnvironmentManager } from '../world/EnvironmentManager';
import { batchStaticCityMeshes } from '../world/StaticMeshBatcher';

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function createWaterTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#79abb1';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 2;
  for (let y = 16; y < 256; y += 32) {
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 16) {
      const wy = y + Math.sin((x / 256) * Math.PI * 2 + y * 0.1) * 4;
      if (x === 0) ctx.moveTo(x, wy);
      else ctx.lineTo(x, wy);
    }
    ctx.stroke();
  }
  const tex = new CanvasTexture(c);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(98, 98);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export async function startGame(canvas: HTMLCanvasElement, data: WorldData, baseUrl = '/Kairo') {
  const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 760;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const save = new SaveManager();
  // Chosen on the title menu before there was a game to apply them to.
  try {
    const chosen = parseSettings(localStorage.getItem(SETTINGS_STORAGE_KEY));
    if (Object.keys(chosen).length) save.update(chosen);
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch { /* Settings are optional; the saved ones stay. */ }
  const bus = new EventBus();
  const clock = new GameClock(save.data.timeOfDay);
  const gameState = new GameState(save, bus);
  const audio = new AudioManager(save.data.muted, (muted) => save.update({ muted }));
  const economy = new EconomyManager(gameState, bus);
  const township = new TownshipManager(gameState, save, bus);
  const missions = new MissionManager(save, gameState, bus);
  const deliveries = new DeliveryManager(save, bus);
  const transport = new TransportManager();
  const rides = new RideManager();
  const aboard = () => rides.active || airfield.flying;
  const ferryBoat = new Ferry();
  const airfield = new Airfield();
  const signals = new SignalClient();
  const scenery = new Scenery();
  const signalLights = new SignalLights();
  let priorityJunction: number | null = null;
  let priorityGroup: 0 | 1 = 0;
  let ferryDestination: 'main_city' | 'contributor_island' = 'contributor_island';
  ferryBoat.moor(save.data.islandId === 'contributor_island' ? 'contributor_island' : 'main_city'); // it waits wherever the player is
  airfield.moor(save.data.islandId === 'contributor_island' ? 'contributor_island' : 'main_city');
  const nav = new NavigationManager();
  const physWorld = new PhysicsWorld();
  const camMgr = new CameraManager();
  const charCtrl = new CharacterController(baseUrl);
  const npcMgr = new NPCManager();
  const trafficMgr = new TrafficManager();
  const vehicleCtrl = new VehicleController(bus);

  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(pixelRatioFor(save.data.quality, devicePixelRatio, coarse));
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1.04;

  const scene = new Scene();
  const hemi = new HemisphereLight(0xf6efe4, 0xc4b39e, 1.38);
  const ambient = new AmbientLight(0xffffff, 0.14);
  const fill = new DirectionalLight(0xb9cce8, 0.48);
  fill.position.set(-20, 14, -16);

  const sun = new DirectionalLight(0xffe6c4, 2.35);
  sun.position.set(36, 52, 28);
  sun.castShadow = true;
  const sres = coarse ? 1024 : 2048;
  sun.shadow.mapSize.set(sres, sres);
  sun.shadow.camera.left = -50;
  sun.shadow.camera.right = 50;
  sun.shadow.camera.top = 50;
  sun.shadow.camera.bottom = -50;
  sun.shadow.camera.near = 2;
  sun.shadow.camera.far = 180;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.035;
  scene.add(hemi, ambient, fill, sun, sun.target);
  const envMgr = new EnvironmentManager(scene, sun, hemi, ambient);
  envMgr.setWeather(save.data.weather);
  const hud = new GameHUD(bus, gameState, clock, envMgr, economy, missions, audio, township, deliveries);
  const deliveryTracker = new DeliveryTracker(document.getElementById('world'), () => deliveries.cancel(), coarse);
  const deliveryBeacon = new DeliveryBeacon();
  scene.add(deliveryBeacon.group);

  // Water plane
  const waterGeo = new PlaneGeometry(1200, 1200);
  const waterTex = createWaterTexture();
  const waterMat = new MeshStandardMaterial({ map: waterTex, roughness: 0.24, metalness: 0.06 });
  const waterMesh = new Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.y = -0.32;
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // Point-and-click destination ring
  const ringGeo = new RingGeometry(0.36, 0.56, 24);
  const ringMat = new MeshBasicMaterial({ color: 0xc4452f, transparent: true, opacity: 0.0 });
  const destRing = new Mesh(ringGeo, ringMat);
  destRing.rotation.x = -Math.PI / 2;
  destRing.position.y = 0.19;
  scene.add(destRing);
  let ringAlpha = 0;

  // Load current island GLBs in parallel while Rapier prepares its WASM runtime.
  const island = getIslandConfig(save.data.islandId);
  const loader = new GLTFLoader();
  const cleanBase = baseUrl.replace(/\/$/, '');
  const bootSpan = document.querySelector('#world-boot span');
  const setBootPhase = (phase: string) => {
    if (bootSpan) bootSpan.textContent = phase;
    document.dispatchEvent(new CustomEvent('kairo:loading', { detail: { phase } }));
  };
  const loadedRoots: Group[] = [];
  const markerAnchors: MarkerAnchor[] = [];
  // Start all first-playable downloads together. CharacterController can move with
  // NavigationManager until Rapier becomes available and is attached below.
  const urlParams = new URLSearchParams(location.search);
  const requestedNpcs = Math.max(1, Math.min(75, Number(urlParams.get('npcs') || (coarse ? 5 : 8))));
  // A profile avatar is an identity choice; update only that field in the existing game save.
  try {
    const profile = JSON.parse(localStorage.getItem('kairo_profile_v1') || 'null');
    if (profile?.gender === 'male' || profile?.gender === 'female') {
      if (profile.gender !== save.data.character) save.update({ character: profile.gender });
    }
  } catch { /* A malformed local profile must never block loading the game save. */ }
  setBootPhase('Preparing your explorer…');
  const characterReady = charCtrl.init(save.data.character, save.data.position, save.data.yaw, save.data.partnerPosition, save.data.partnerYaw);

  setBootPhase('Loading the coastal township…');
  // The north quarter's kit downloads beside the city, not after it.
  const kitLoad = loader.loadAsync(cleanBase + '/models/district_architecture.glb');
  kitLoad.catch(() => {}); // handled where it is awaited, below
  const islandRoots = await Promise.all(island.models.map(async (file, i) => {
    setBootPhase('Loading ' + file.replace('.glb', '') + ' (' + (i + 1) + '/' + island.models.length + ')…');
    const gltf = await loader.loadAsync(cleanBase + '/models/' + file, (progress) => {
      if (!progress.lengthComputable || progress.total <= 0) return;
      document.dispatchEvent(new CustomEvent('kairo:progress', {
        detail: {
          file,
          loaded: progress.loaded,
          total: progress.total,
          percent: progress.loaded / progress.total,
        },
      }));
    });
    const root = gltf.scene;
    root.scale.setScalar(CITY_MODEL_SCALE);
    root.position.y = worldY(0);
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (obj instanceof Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
      if (obj.name.startsWith('MARKER_')) {
        const pinId = obj.name.slice('MARKER_'.length);
        const pos = new Vector3();
        obj.getWorldPosition(pos);
        markerAnchors.push({ pinId, position: pos });
      }
    });
    return root;
  }));
  for (const root of islandRoots) {
    scene.add(root);
    loadedRoots.push(root);
  }

  // The new quarter north of the city. If its model fails to load, the city still plays.
  let quarter: ReturnType<typeof buildNorthQuarter> | null = null;
  try {
    const kit = (await kitLoad).scene;
    quarter = buildNorthQuarter(scene, kit);
  } catch (error) {
    console.warn('KAIRO: the north quarter could not be loaded', error);
  }
  const districtsBuilt = buildDistricts(scene);
  const quarterCollision = [...(quarter?.collisionRoots ?? []), ...districtsBuilt.collisionRoots];
  for (const l of LANDMARKS) markerAnchors.push({ pinId: l.id, position: new Vector3(l.x, 0.16, l.z) });
  // The follow camera tests the buildings themselves: their collision boxes stop at head height.
  const cameraColliders: Object3D[] = [
    ...loadedRoots, ...(quarter?.cameraRoots ?? []), ...districtsBuilt.cameraRoots,
  ];

  const contribIsland = buildContributorIsland(scene);
  contribIsland.updateHouseStyle(
    save.data.contributorHouseCustom.style,
    save.data.contributorHouseCustom.accent,
  );
  for (const tp of TOWN_PLOTS) {
    const st = township.getPlotState(tp.id);
    contribIsland.updateTownPlot(tp.id, st.buildingId);
  }
  // Replaced as a set each time, so a removed building leaves no collider behind.
  const rebuildCollision = () => {
    const roots = contribIsland.collisionRoots();
    nav.setBuildingRoots(roots);
    physWorld.setBuildingRoots(roots);
  };
  bus.on('township:changed', () => {
    for (const tp of TOWN_PLOTS) {
      contribIsland.updateTownPlot(tp.id, township.getPlotState(tp.id).buildingId);
    }
    rebuildCollision();
    unstickPlayer();
  });

  nav.buildFromRoots([...loadedRoots, ...quarterCollision]);
  await characterReady;
  // Measured now, while the city meshes are still unbatched. District colliders are not
  // static: they come and go with their chunks.
  const staticBoxes = colliderBoxes([...loadedRoots, ...(quarter?.collisionRoots ?? [])]);
  rebuildCollision();
  const streamer = new WorldStreamer(districtsBuilt.chunks, {
    load: (chunk) => physWorld.addChunk(chunk.key, chunk.solids),
    unload: (chunk) => physWorld.removeChunk(chunk.key),
  });
  const streamWorld = () => streamer.update(charCtrl.position.x, charCtrl.position.z, camMgr.currentMode === 'town');
  streamWorld();
  // Find static/parked vehicle colliders from city models
  const vehicleSamples: VehicleSample[] = [];
  const parked: { id: string; x: number; y: number; z: number; yaw: number }[] = [];
  for (const root of loadedRoots) {
    root.traverse((obj) => {
      if (obj instanceof Group && (obj.name.includes('Car') || obj.name.includes('Van') || obj.name.includes('Rover'))) {
        const wp = new Vector3();
        obj.getWorldPosition(wp);
        parked.push({ id: obj.name, x: wp.x, y: wp.y + 0.9, z: wp.z, yaw: obj.rotation.y });
        vehicleSamples.push({ id: obj.name, x: wp.x, z: wp.z, vx: 0, vz: 0 });
      }
    });
  }


  unstickPlayer(); // a saved position can now be inside a building

  // Rapier is the largest download, and walking works without it (NavigationManager keeps
  // the player out of buildings), so it loads once the first frame is on screen.
  let physicsAttached: Promise<void> | null = null;
  const attachPhysics = () => physicsAttached ??= physWorld.init().then(() => {
    physWorld.buildStatic(staticBoxes, 0.16);
    physWorld.setBuildingRoots(contribIsland.collisionRoots());
    for (const chunk of districtsBuilt.chunks) {
      if (streamer.isLoaded(chunk.key)) physWorld.addChunk(chunk.key, chunk.solids);
    }
    for (const v of parked) physWorld.syncKinematicVehicle(v.id, v.x, v.y, v.z, v.yaw);
    charCtrl.attachPhysics(physWorld);
  }).catch((error) => {
    console.error('KAIRO: physics could not be loaded; walking continues without it', error);
  });
  envMgr.registerWorldObjects(quarter ? [...loadedRoots, quarter.group] : loadedRoots);
  batchStaticCityMeshes(loadedRoots);
  trafficMgr.solid = (x, z, halfWidth) => nav.isPointBlocked(x, z, halfWidth) || isOnRaisedGround(x, z, halfWidth);
  trafficMgr.init(physWorld);
  void trafficMgr.loadModels(loader, cleanBase); // not awaited: the placeholders drive until the models arrive
  scene.add(trafficMgr.group);
  scene.add(ferryBoat.group);
  void ferryBoat.load(loader, cleanBase);
  scene.add(airfield.group);
  scene.add(signalLights.group);
  scene.add(scenery.group);
  void airfield.load(loader, cleanBase);
  charCtrl.vehicleBoxes = () => (trafficPaused ? [] : trafficMgr.boxes());
  scene.add(charCtrl.group);
  scene.add(npcMgr.group);

  // Restore saved mode
  const setMode = (mode: GameMode) => {
    camMgr.setMode(mode, charCtrl.position);
    document.documentElement.classList.toggle('adventure-on', mode === 'adventure');
    $('w-mode-town')?.classList.toggle('active', mode === 'town');
    $('w-mode-adv')?.classList.toggle('active', mode === 'adventure');
    save.update({ mode });
  };
  setMode(save.data.mode);

  const setCharacter = async (gender: CharacterGender) => {
    // Switching swaps places with the partner, who is not on board.
    if (aboard()) return;
    const btn = $<HTMLButtonElement>('w-char-switch');
    if (btn) btn.disabled = true;
    try {
      await charCtrl.setGender(gender);
      if (btn) btn.textContent = gender === 'male' ? 'Explorer: Male' : 'Explorer: Female';
      save.update({ character: gender });
      try {
        const storedProfile = JSON.parse(localStorage.getItem('kairo_profile_v1') || 'null');
        if (storedProfile?.version === 1 && typeof storedProfile.name === 'string') {
          localStorage.setItem('kairo_profile_v1', JSON.stringify({ ...storedProfile, gender }));
        }
      } catch { /* Profile storage must never block a gameplay avatar switch. */ }
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  await setCharacter(save.data.character);

  const islandBadge = $('w-island-name');
  if (islandBadge) islandBadge.textContent = island.name;

  const districts: DistrictDef[] = [
    { id: 'engineering', name: 'Engineering', center: new Vector3(0, 1.0, 0), pillPos: new Vector3(0, 0.2, 18.6), zoom: 0.55 },
    { id: 'robotics', name: 'Robotics Yard', center: new Vector3(39, 1.0, 0), pillPos: new Vector3(39, 0.2, 18.6), zoom: 0.55 },
    { id: 'quarter', name: 'Coastal Quarter', center: new Vector3(20, 1.0, -44), pillPos: new Vector3(20, 0.2, -66), zoom: 0.4 },
    { id: 'contributor', name: 'Contributor Island', center: new Vector3(391.5, 1.0, 96.3), pillPos: new Vector3(391.5, 0.2, 108.6), zoom: 0.55 },
    { id: 'hospital', name: 'Hospital', center: new Vector3(-70, 1.0, -30), pillPos: new Vector3(-72, 0.2, -5), zoom: 0.3 },
    { id: 'station', name: 'Railway Station', center: new Vector3(14, 1.0, -102), pillPos: new Vector3(14, 0.2, -78), zoom: 0.3 },
    { id: 'airport', name: 'Airport', center: new Vector3(15, 1.0, -185), pillPos: new Vector3(15, 0.2, -250), zoom: 0.11 },
    { id: 'beach', name: 'Beach', center: new Vector3(-20, 1.0, 44), pillPos: new Vector3(-20, 0.2, 60), zoom: 0.25 },
    { id: 'port', name: 'Port & Harbour', center: new Vector3(120, 1.0, -20), pillPos: new Vector3(130, 0.2, -70), zoom: 0.3 },
  ];

  // Resize handling
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camMgr.resize();
  };
  addEventListener('resize', resize);
  resize();

  sun.castShadow = save.data.quality !== 'low';
  document.addEventListener('kairo:settings', (event) => {
    const { muted, quality } = (event as CustomEvent<EntrySettings>).detail;
    if (muted !== undefined) audio.setMuted(muted);
    if (quality) {
      save.update({ quality });
      sun.castShadow = quality !== 'low';
      renderer.setPixelRatio(pixelRatioFor(quality, devicePixelRatio, coarse));
      resize();
    }
  });

  // Keyboard & Virtual Joystick state
  const keys = new Set<string>();
  let joyX = 0;
  let joyY = 0;
  let touchRun = false;
  let touchJump = false;

  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target instanceof Element ? e.target : null;
    const active = document.activeElement;
    const textEntry = 'input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]';
    if (target?.closest(textEntry) || active?.closest(textEntry)) return;
    const entryOverlay = document.getElementById('entry-screen');
    if (entryOverlay && !entryOverlay.hidden && !entryOverlay.classList.contains('is-exiting')) return;
    if (!document.documentElement.classList.contains('world-on')) return; // reading the plain page
    if (worldMap.isOpen) return; // the map has the keyboard
    keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'Escape') {
      closeCard();
      toggleWorkMenu(false);
    }
    if (e.code === 'KeyC' && camMgr.currentMode === 'adventure') {
      camMgr.cycleThirdPersonPreset();
    }
    if (e.code === 'KeyV' && camMgr.currentMode === 'adventure') {
      camMgr.toggleFirstPerson();
    }
    if (e.code === 'KeyE') {
      handleContextualInteract();
    }
    if (e.code === 'KeyF') toggleVehicle();
    if (e.code === 'KeyR' && camMgr.currentMode === 'adventure' && !vehicleCtrl.isDriving && !aboard()) {
      void charCtrl.triggerRagdoll().catch((error) => {
        console.error('Could not initialize ragdoll physics:', error);
        bus.emit('toast', { message: 'Ragdoll physics could not be initialized.' });
      });
    }
  });
  /** Gets into the car at hand, or out of the one being driven. False when there is neither. */
  function toggleVehicle(): boolean {
    if (camMgr.currentMode !== 'adventure' || aboard()) return false;
    if (vehicleCtrl.isDriving) {
      const exitPos = vehicleCtrl.exit();
      if (exitPos) {
        charCtrl.setDriving(false);
        charCtrl.teleport(exitPos);
        bus.emit('toast', { message: 'Exited vehicle' });
      }
      return true;
    }
    const nearCar = trafficMgr.getNearestAvailable(charCtrl.position, 4.5);
    if (!nearCar || charCtrl.ragdollState !== 'inactive') return false;
    vehicleCtrl.enter(nearCar);
    charCtrl.setDriving(true);
    bus.emit('toast', { message: `Driving ${VEHICLES[nearCar.kind].name}${coarse ? '' : ' (W/S/A/D, F to exit)'}` });
    return true;
  }
  addEventListener('keyup', (e) => keys.delete(e.code));
  // A key or button released while the page is not focused never reports it.
  const releaseInput = () => {
    keys.clear();
    touchJump = false;
    joyX = 0;
    joyY = 0;
  };
  addEventListener('blur', releaseInput);
  document.addEventListener('visibilitychange', releaseInput);
  // Drop focus after a mouse or touch click, so Space jumps instead of pressing the button again.
  addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest?.('button');
    if (e.detail === 0 || !btn) return;
    // Closing a card or choosing from the World menu also hands focus to another button.
    const active = document.activeElement as HTMLElement | null;
    const handedBack = btn.matches('#w-card .c-close') || (active?.id === 'w-work' && !!btn.closest('#w-work-menu'));
    if (active === btn || (handedBack && active?.tagName === 'BUTTON')) active?.blur();
  });

  // Touch Virtual Joystick (Adventure Mode)
  const joyEl = document.querySelector('#w-touch .joy') as HTMLElement | null;
  const joyKnob = joyEl?.querySelector('i') as HTMLElement | null;
  if (joyEl && joyKnob) {
    let joyPid: number | null = null;
    const updateJoy = (cx: number, cy: number) => {
      const r = joyEl.getBoundingClientRect();
      const dx = cx - (r.left + r.width / 2);
      const dy = cy - (r.top + r.height / 2);
      const max = r.width * 0.36;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(dist, max);
      const ang = Math.atan2(dy, dx);
      const kx = Math.cos(ang) * clamped;
      const ky = Math.sin(ang) * clamped;
      joyKnob.style.transform = `translate(${kx}px, ${ky}px)`;
      joyX = kx / max;
      joyY = -ky / max;
    };
    joyEl.addEventListener('pointerdown', (e) => {
      joyPid = e.pointerId;
      joyEl.setPointerCapture(e.pointerId);
      updateJoy(e.clientX, e.clientY);
    });
    joyEl.addEventListener('pointermove', (e) => {
      if (joyPid === e.pointerId) updateJoy(e.clientX, e.clientY);
    });
    const endJoy = (e: PointerEvent) => {
      if (joyPid !== e.pointerId) return;
      joyPid = null;
      joyX = 0;
      joyY = 0;
      joyKnob.style.transform = '';
    };
    joyEl.addEventListener('pointerup', endJoy);
    joyEl.addEventListener('pointercancel', endJoy);
  }

  document.querySelectorAll<HTMLButtonElement>('#w-touch button[data-action]').forEach((btn) => {
    const act = btn.dataset.action;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (act === 'run') {
        touchRun = !touchRun;
        btn.classList.toggle('on', touchRun);
      } else if (act === 'jump') {
        touchJump = true;
      } else if (act === 'interact') {
        // Touch has no F key, so a car at hand comes first.
        if (!toggleVehicle()) handleContextualInteract();
      } else if (act === 'cam') {
        camMgr.cycleThirdPersonPreset();
      }
    });
    const release = () => {
      if (act === 'jump') touchJump = false;
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
  });

  // Pointer Pan / Orbit / Point-and-Click
  const raycaster = new Raycaster();
  const groundPlane = new Plane(new Vector3(0, 1, 0), -0.16);
  const pointers = new Map<number, { x: number; y: number }>();
  let downPos = { x: 0, y: 0 };
  let moved = false;
  let lastPinchDist = 0;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    downPos = { x: e.clientX, y: e.clientY };
    moved = false;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
    if (pointers.size === 2) {
      const pts = [...pointers.values()];
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const prevPt = pointers.get(e.pointerId);
    if (!prevPt) return;

    if (pointers.size === 2) {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const pts = [...pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist > 0) camMgr.zoomBy(dist / lastPinchDist);
      lastPinchDist = dist;
      moved = true;
      return;
    }

    const dx = e.clientX - prevPt.x;
    const dy = e.clientY - prevPt.y;
    if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) moved = true;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (camMgr.currentMode === 'town') camMgr.panTown(dx, dy);
    else camMgr.orbitThirdPerson(dx, dy);
  });

  const endDrag = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
    if (pointers.size === 0) canvas.style.cursor = 'grab';
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

    // Point-and-click in Town View: check NPC pick first, then walkable ground
    if (!moved && camMgr.currentMode === 'town' && pointers.size === 0) {
      const ndc = new Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      const pickedNpc = npcMgr.pickAtScreen(ndc, camMgr.ortho);
      if (pickedNpc) {
        openNpcDialogue(pickedNpc);
        const path = nav.findPath(charCtrl.position, pickedNpc.position);
        if (path.length > 0) charCtrl.setPath(path);
        return;
      }

      raycaster.setFromCamera(ndc, camMgr.ortho);
      const contribHits = raycaster.intersectObjects(contribIsland.group.children, true);
      for (const hit of contribHits) {
        let cur: typeof hit.object | null = hit.object;
        while (cur) {
          if (cur.name === 'ContributorHouse_Sample') {
            inspectContributorPlot('plot_contrib_01');
            return;
          }
          if (cur.name.startsWith('PlotPad_')) {
            inspectContributorPlot(cur.name.slice('PlotPad_'.length));
            return;
          }
          if (cur.name.startsWith('TownPlotPad_')) {
            township.selectedPlotId = cur.name.slice('TownPlotPad_'.length);
            hud.togglePanel(true);
            return;
          }
          if (typeof cur.userData?.plotId === 'string') {
            township.selectedPlotId = cur.userData.plotId;
            hud.togglePanel(true);
            return;
          }
          cur = cur.parent as typeof cur;
        }
      }
      const hitPt = new Vector3();
      if (raycaster.ray.intersectPlane(groundPlane, hitPt)) {
        const path = nav.findPath(charCtrl.position, hitPt);
        if (path.length > 0) {
          charCtrl.setPath(path);
          const last = path[path.length - 1];
          destRing.position.set(last.x, 0.19, last.z);
          ringAlpha = 0.95;
        }
      }
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      camMgr.zoomBy(e.deltaY > 0 ? 0.9 : 1.11);
    },
    { passive: false },
  );

  // District pills
  const pillsEl = $('world-pills');
  const pinsLayer = $('world-pins');
  const focusDistrict = (d: DistrictDef) => {
    camMgr.focusPoint(d.center.x, d.center.z, d.zoom, false);
    document.querySelectorAll('#world-pills .pill').forEach((el) => {
      el.classList.toggle('on', (el as HTMLElement).dataset.id === d.id);
    });
  };

  const districtPills: { el: HTMLButtonElement; d: DistrictDef }[] = [];
  if (pillsEl) {
    pillsEl.innerHTML = '';
    for (const d of districts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill' + (d.id === districts[0].id ? ' on' : '');
      btn.dataset.id = d.id;
      btn.innerHTML = `<i></i><span>${d.name}</span>`;
      btn.addEventListener('click', () => focusDistrict(d));
      pillsEl.appendChild(btn);
      districtPills.push({ el: btn, d });
    }
  }

  // Update Start/Continue label from save state
  const startBtn = $('w-start');
  if (startBtn && save.hasExistingSave) {
    startBtn.textContent = 'Continue';
  }
  const islandNameEl = $('w-island-name');
  if (islandNameEl) {
    islandNameEl.textContent = getIslandConfig(save.data.islandId).name;
  }

  // Project Detail Sheet
  const card = $('w-card');
  const cardFocus = card ? createCardFocus(card) : null;
  const openPinCard = (pin: PinData) => {
    if (!card) return;
    const ex = getExhibitByPinId(pin.id);
    card.querySelector('.c-kicker')!.textContent = ex ? `${pin.kicker} · [${ex.tier}] ${ex.tierLabel}` : pin.kicker;
    card.querySelector('.c-title')!.textContent = pin.title;
    card.querySelector('.c-text')!.textContent = pin.text;

    const factsEl = card.querySelector('.c-facts') as HTMLElement;
    factsEl.replaceChildren();
    if (pin.facts && pin.facts.length) {
      factsEl.hidden = false;
      for (const [k, v] of pin.facts) {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        factsEl.append(dt, dd);
      }
    } else {
      factsEl.hidden = true;
    }

    const tagsEl = card.querySelector('.c-tags')!;
    tagsEl.replaceChildren();
    for (const t of pin.tags) {
      const li = document.createElement('li');
      li.textContent = t;
      tagsEl.appendChild(li);
    }

    const linksEl = card.querySelector('.c-links')!;
    linksEl.replaceChildren();
    for (const l of pin.links ?? []) {
      if (!isSafeHttpUrl(l.href)) continue;
      const a = document.createElement('a');
      a.href = l.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `${l.label} →`;
      linksEl.appendChild(a);
    }

    cardFocus?.open(pin.title);
  };

  const closeCard = () => {
    markerEls.forEach((m) => m.el.classList.remove('active'));
    npcMgr.endDialogue();
    if (!card?.classList.contains('on')) return;
    cardFocus?.close();
    camMgr.restoreSavedView();
  };
  card?.querySelector('[data-close]')?.addEventListener('click', closeCard);

  const openNpcDialogue = (npc: NPCController) => {
    if (!card) return;
    const dlg = npcMgr.beginDialogue(npc, charCtrl.position);
    missions.recordNpcTalk();
    audio.playChime(540, 0.12);
    card.querySelector('.c-kicker')!.textContent = `${npc.def.role} · ${npc.def.category.replace('_', ' ')}`;
    card.querySelector('.c-title')!.textContent = npc.def.name;
    card.querySelector('.c-text')!.textContent = `${dlg.greeting} ${dlg.body}`;

    const factsEl = card.querySelector('.c-facts') as HTMLElement;
    factsEl.hidden = true;
    factsEl.innerHTML = '';

    card.querySelector('.c-tags')!.innerHTML = `<li>${npc.def.category}</li><li>${npc.fsm.state}</li>`;
    const linksEl = card.querySelector('.c-links')!;
    linksEl.innerHTML = '';
    if (dlg.pinId && dlg.hint) {
      const targetMarker = markerEls.find((m) => m.pin.id === dlg.pinId);
      if (targetMarker) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'c-action-btn';
        btn.textContent = `${dlg.hint} →`;
        btn.addEventListener('click', () => {
          npcMgr.endDialogue();
          selectProjectMarker(targetMarker);
        });
        linksEl.appendChild(btn);
      }
    }
    cardFocus?.open(npc.def.name);
  };

  // Project markers
  const markerEls: { el: HTMLButtonElement; anchor: MarkerAnchor; pin: PinData }[] = [];
  const selectProjectMarker = (m: { el: HTMLButtonElement; anchor: MarkerAnchor; pin: PinData }) => {
    markerEls.forEach((item) => item.el.classList.toggle('active', item === m));
    if (camMgr.currentMode === 'town') {
      camMgr.focusPoint(m.anchor.position.x, m.anchor.position.z, 0.8, true);
    }
    openPinCard(m.pin);
  };

  if (pinsLayer) {
    pinsLayer.innerHTML = '';
    for (const anchor of markerAnchors) {
      const pin = data.pins.find((p) => p.id === anchor.pinId);
      if (!pin) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-pin';
      btn.setAttribute('aria-label', pin.title);
      btn.innerHTML = `<span class="pin-dot"></span><span class="pin-label">${pin.title}</span>`;
      const entry = { el: btn, anchor, pin };
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectProjectMarker(entry);
      });
      pinsLayer.appendChild(btn);
      markerEls.push(entry);
    }

    // Contributor Island plot markers
    for (const cAnchor of contribIsland.plotAnchors) {
      const contributor = getContributorForPlot(cAnchor.houseId);
      const title = contributor ? contributor.displayName : cAnchor.label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-pin contrib-pin';
      btn.setAttribute('aria-label', title);
      const dot = document.createElement('span');
      dot.className = 'pin-dot';
      const lbl = document.createElement('span');
      lbl.className = 'pin-label';
      lbl.textContent = title;
      btn.append(dot, lbl);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        inspectContributorPlot(cAnchor.houseId);
      });
      pinsLayer.appendChild(btn);
      markerEls.push({
        el: btn,
        anchor: { pinId: cAnchor.houseId, position: cAnchor.position },
        pin: {
          id: cAnchor.houseId,
          place: 3,
          kicker: 'Contributor Island',
          title,
          text: contributor?.bio ?? 'Open opt-in contributor plot.',
          tags: contributor?.roleTags ?? ['Open Plot'],
        },
      });
    }
  }

  /** A building that appears around the player would otherwise pin them in place. */
  function unstickPlayer() {
    const { x, y, z } = charCtrl.position;
    if (vehicleCtrl.isDriving || !nav.isPointBlocked(x, z)) return;
    const [nx, nz] = nav.snapToWalkable(x, z);
    charCtrl.teleport(new Vector3(nx, y, nz));
  }

  function travelToIsland(islandId: 'main_city' | 'contributor_island') {
    const cfg = getIslandConfig(islandId);
    if (rides.active) {
      rides.cancel();
      charCtrl.alight(charCtrl.position.clone());
    }
    if (airfield.flying) charCtrl.alight(charCtrl.position.clone());
    airfield.moor(islandId);
    ferryBoat.moor(islandId);
    save.update({ islandId });
    const badge = $('w-island-name');
    if (badge) badge.textContent = cfg.name;
    moveToSpawn(charCtrl, vehicleCtrl, new Vector3(cfg.spawn[0], cfg.spawn[1], cfg.spawn[2]));
    if (camMgr.currentMode === 'town') {
      if (islandId === 'contributor_island') {
        camMgr.focusPoint(390.6, 96.3, 0.55);
      } else {
        camMgr.focusPoint(15, 0.6, 0.5);
      }
    }
    bus.emit('toast', { message: `Arrived at ${cfg.name}` });
  }

  function customizeContributorHouse(style: HouseStyle, accent: HouseAccent) {
    contribIsland.updateHouseStyle(style, accent);
    rebuildCollision();
    unstickPlayer();
    save.update({ contributorHouseCustom: { style, accent } });
    bus.emit('toast', {
      message: `Updated house: ${HOUSE_STYLE_LABELS[style]} · ${HOUSE_ACCENT_HEX[accent].label}`,
    });
  }

  function inspectContributorPlot(houseId: string) {
    const plotDef = CONTRIBUTOR_PLOTS.find((p) => p.houseId === houseId);
    if (plotDef && camMgr.currentMode === 'town') {
      camMgr.focusPoint(plotDef.position[0], plotDef.position[2], 0.8, true);
    }
    const contributor = getContributorForPlot(houseId);
    if (!contributor) {
      openPinCard({
        id: houseId,
        place: 3,
        kicker: 'Contributor Island · Open Plot',
        title: plotDef?.label ?? 'Open Contributor Plot',
        text: 'This opt-in plot is reserved for future community contributors (PRs, models, animations, docs, audio, or testing).',
        tags: ['Opt-in Only', 'Open Plot'],
        links: [],
      });
      return;
    }

    const contributions = getContributionsForContributor(contributor.id);
    const safeLinks = contributor.links.filter((l) => isSafeHttpUrl(l.url)).map((l) => ({
      label: l.label,
      href: l.url,
    }));

    openPinCard({
      id: contributor.id,
      place: 3,
      kicker: contributor.isSample ? 'Contributor Island · Sample QA House' : 'Contributor Island',
      title: contributor.displayName,
      text: contributor.bio ?? 'Community contributor.',
      tags: contributor.roleTags,
      facts: contributions.map((c) => [c.category.toUpperCase(), `${c.title} — ${c.summary}`]),
      links: safeLinks,
    });

    const card = $('w-card');
    const linksEl = card?.querySelector('.c-links');
    if (linksEl) {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:grid;gap:6px;width:100%;margin-top:8px;padding-top:8px;border-top:1px solid rgba(74,61,51,0.14);';
      wrap.innerHTML = `
        <div style="font-size:12px;font-weight:600;">Catalogue House Customisation</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <select id="w-house-style" aria-label="House style" style="padding:4px 7px;border-radius:7px;background:#fffaf0;color:#2a2521;border:1px solid rgba(74,61,51,0.2);font-size:12px;">
            ${(Object.keys(HOUSE_STYLE_LABELS) as HouseStyle[])
              .map((s) => `<option value="${s}" ${save.data.contributorHouseCustom.style === s ? 'selected' : ''}>${HOUSE_STYLE_LABELS[s]}</option>`)
              .join('')}
          </select>
          <select id="w-house-accent" aria-label="House accent" style="padding:4px 7px;border-radius:7px;background:#fffaf0;color:#2a2521;border:1px solid rgba(74,61,51,0.2);font-size:12px;">
            ${(Object.keys(HOUSE_ACCENT_HEX) as HouseAccent[])
              .map((a) => `<option value="${a}" ${save.data.contributorHouseCustom.accent === a ? 'selected' : ''}>${HOUSE_ACCENT_HEX[a].label}</option>`)
              .join('')}
          </select>
          <button type="button" id="w-house-apply" class="c-action-btn">Apply Style</button>
        </div>
      `;
      linksEl.appendChild(wrap);
      wrap.querySelector('#w-house-apply')?.addEventListener('click', () => {
        const s = (wrap.querySelector('#w-house-style') as HTMLSelectElement).value as HouseStyle;
        const a = (wrap.querySelector('#w-house-accent') as HTMLSelectElement).value as HouseAccent;
        customizeContributorHouse(s, a);
      });
    }
  }

  // World Map: the place being guided to in Adventure Mode, if any.
  let guideTo: MapPlace | null = null;
  const guideEl = document.createElement('div');
  guideEl.className = 'tile wguide';
  guideEl.hidden = true;
  const guideText = document.createElement('span');
  guideText.setAttribute('role', 'status');
  const guideStop = document.createElement('button');
  guideStop.type = 'button';
  guideStop.textContent = '×';
  guideStop.setAttribute('aria-label', 'Stop guidance');
  guideStop.addEventListener('click', () => {
    guideTo = null;
    guideEl.hidden = true;
  });
  guideEl.append(guideText, guideStop);
  $('world')?.appendChild(guideEl);

  // Says why a click-to-move walk stopped short. Always in the page, so screen readers hear the change.
  const blockedEl = document.createElement('p');
  blockedEl.className = 'tile wblocked';
  blockedEl.setAttribute('role', 'status');
  $('world')?.appendChild(blockedEl);
  let wasBlocked = false;
  let blockedFor = 0;

  const routeTo = (place: MapPlace) =>
    planRoute(
      nav,
      (from, to) => nav.findPath(new Vector3(from.x, 0.16, from.z), new Vector3(to.x, 0.16, to.z)),
      charCtrl.position,
      place,
    );
  const showDestination = (x: number, z: number) => {
    destRing.position.set(x, 0.19, z);
    ringAlpha = 0.95;
  };
  const worldMap = new WorldMap($('world'), {
    anchors: () => markerEls.map((m) => ({
      id: m.anchor.pinId,
      name: m.pin.title,
      x: m.anchor.position.x,
      z: m.anchor.position.z,
    })),
    bounds: () => nav.getBounds(),
    obstacles: () => nav.getObstacles(),
    player: () => ({ x: charCtrl.position.x, z: charCtrl.position.z, yaw: charCtrl.yaw }),
    route: routeTo,
    mode: () => camMgr.currentMode,
    driving: () => vehicleCtrl.isDriving,
    goal: () => deliveries.active,
    walk: (place) => {
      const route = routeTo(place);
      // Across the sea only the way to the pier can be walked; boarding is the player's own press.
      const points = route.status === 'ok' ? route.points : route.status === 'ferry' ? route.legs[0].points : [];
      if (!points.length || vehicleCtrl.isDriving) return;
      guideTo = null;
      guideEl.hidden = true;
      charCtrl.setPath(points.map((p) => new Vector3(p.x, 0.16, p.z)));
      const end = points[points.length - 1];
      showDestination(end.x, end.z);
      const seen = route.status === 'ferry' ? end : place;
      camMgr.focusPoint(seen.x, seen.z, camMgr.isoZoom, false);
    },
    guide: (place) => {
      guideTo = place;
      guideEl.hidden = false;
    },
    canOpen: () => {
      if (!document.documentElement.classList.contains('world-on')) return false;
      const entryOverlay = document.getElementById('entry-screen');
      return !entryOverlay || Boolean(entryOverlay.hidden) || entryOverlay.classList.contains('is-exiting');
    },
    opened: () => {
      releaseInput();
      closeCard();
      toggleWorkMenu(false);
      titleCard?.classList.add('gone');
    },
  });
  $('w-map-open')?.addEventListener('click', () => worldMap.open());

  // World menu and Community: the way to an island is shown, and the player makes the journey.
  function guideToIsland(islandId: 'main_city' | 'contributor_island') {
    const { name } = getIslandConfig(islandId);
    const town = camMgr.currentMode === 'town';
    if (!aboard() && islandAt(charCtrl.position.x) === islandId) {
      guideTo = null;
      guideEl.hidden = true;
      if (town) {
        if (islandId === 'contributor_island') camMgr.focusPoint(390.6, 96.3, 0.55);
        else camMgr.focusPoint(15, 0.6, 0.5);
      }
      bus.emit('toast', { message: `You are on ${name}` });
      return;
    }
    guideTo = islandPlace(islandId);
    guideEl.hidden = false;
    if (aboard()) return;
    const pier = ferryRoute(islandId).from;
    if (town) {
      camMgr.focusPoint(pier.x, pier.z, camMgr.isoZoom, false);
      showDestination(pier.x, pier.z);
    }
    bus.emit('toast', { message: `Ferry to ${name}: walk to the pier and press E` });
  }

  // Contextual interaction (E key / Interact button near NPC or marker)
  const promptEl = $('w-prompt');
  let nearestMarker: { el: HTMLButtonElement; anchor: MarkerAnchor; pin: PinData } | null = null;
  let nearestNpc: NPCController | null = null;
  /** A driven police car is given the green ahead of it; a post that is hit puts its junction into fault. */
  function steerSignals() {
    const car = vehicleCtrl.isDriving ? trafficMgr.cars.find((c) => c.occupiedByPlayer) ?? null : null;
    let wanted: number | null = null;
    if (car) {
      const struck = signalLights.hit(car.position.x, car.position.z);
      if (struck !== null) {
        signals.override(struck, MODES.FAULT);
        bus.emit('toast', { message: 'Signal knocked down: that junction is flashing red' });
      }
      if (car.kind === 'police') {
        const ahead = signalLights.posts.find((p) => !signalLights.broken(p.junction) && Math.hypot(p.x - car.position.x, p.z - car.position.z) < 30
          && (p.x - car.position.x) * Math.sin(car.yaw) + (p.z - car.position.z) * Math.cos(car.yaw) > 0);
        if (ahead) {
          wanted = ahead.junction;
          const east = Math.abs(Math.sin(car.yaw)) > Math.abs(Math.cos(car.yaw));
          const group = east ? 0 : 1;
          if (wanted !== priorityJunction || group !== priorityGroup) signals.override(wanted, MODES.PRIORITY, group);
          priorityGroup = group;
        }
      }
    }
    if (priorityJunction !== null && priorityJunction !== wanted && !signalLights.broken(priorityJunction)) {
      signals.override(priorityJunction, MODES.AUTO);
    }
    priorityJunction = wanted;
  }

  function handleContextualInteract() {
    if (airfield.flying) {
      airfield.skip();
      return;
    }
    if (rides.active) {
      rides.skip();
      return;
    }
    const spot = vehicleCtrl.isDriving ? null : airSpotAt(charCtrl.position);
    if (spot) {
      charCtrl.triggerInteract();
      if (spot === 'check-in') {
        airfield.checkedIn = true;
        bus.emit('toast', { message: 'Checked in and bag dropped. Flight KA 101: go through security to gate C.' });
      } else if (spot === 'baggage') {
        if (!airfield.bagWaiting) bus.emit('toast', { message: 'No bags on the carousel.' });
        else {
          airfield.bagWaiting = false;
          bus.emit('toast', { message: 'You collected your bag. Welcome back.' });
        }
      } else if (spot === 'gate' && !airfield.checkedIn) {
        bus.emit('toast', { message: 'No boarding pass yet: check in at the desk by the entrance.' });
      } else {
        airfield.depart(spot === 'gate' ? 'contributor_island' : 'main_city');
      }
      return;
    }
    if (nearestNpc) {
      charCtrl.triggerInteract();
      openNpcDialogue(nearestNpc);
      return;
    }
    const ferry = transport.getNearestTerminal(charCtrl.position, 4);
    if (ferry?.to && !vehicleCtrl.isDriving && rides.start(ferryRoute(ferry.to))) {
      ferryDestination = ferry.to;
      // Look forward over the deck from the stern.
      const [[ax, az], [bx, bz]] = ferryRoute(ferry.to).path;
      camMgr.faceHeading(Math.atan2(bx - ax, bz - az));
      return;
    }
    if (nearestMarker) {
      charCtrl.triggerInteract();
      selectProjectMarker(nearestMarker);
      return;
    }
    const nearBld = economy.getNearestBuilding(charCtrl.position, 8);
    if (nearBld && economy.getReadyCount(nearBld.id) > 0) {
      economy.collect(nearBld.id);
      return;
    }
    const nearTerm = transport.getNearestTerminal(charCtrl.position, 6);
    if (nearTerm) {
      const dests = transport.getDestinations(save.data.unlockedIslands);
      const unlockedNames = dests.filter((d) => d.unlocked).map((d) => d.name).join(', ');
      bus.emit('toast', { message: `${nearTerm.name}: Available (${unlockedNames})` });
    }
  }

  // Floating Work dropdown
  const workBtn = $('w-work');
  const workMenu = $('w-work-menu');
  const toggleWorkMenu = (open?: boolean) => {
    if (!workMenu || !workBtn) return;
    const next = open ?? workMenu.hidden;
    // A hidden item cannot keep focus, or be returned to when its card closes.
    if (!next && workMenu.contains(document.activeElement)) workBtn.focus({ preventScroll: true });
    workMenu.hidden = !next;
    workBtn.setAttribute('aria-expanded', String(next));
  };
  if (workMenu) {
    workMenu.replaceChildren();
    const appendMenuBtn = (titleText: string, subText: string, id?: string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (id) btn.id = id;
      btn.setAttribute('role', 'menuitem');
      const b = document.createElement('b');
      b.textContent = titleText;
      const span = document.createElement('span');
      span.textContent = subText;
      btn.append(b, span);
      workMenu.appendChild(btn);
      return btn;
    };

    for (const dest of [
      { id: 'main_city' as const, title: 'KAIRO Central', sub: 'Main Township & Exhibits' },
      { id: 'contributor_island' as const, title: 'Contributor Island', sub: 'Opt-in Community Houses & Plots' },
    ]) {
      const btn = appendMenuBtn(dest.title, dest.sub);
      btn.addEventListener('click', () => {
        toggleWorkMenu(false);
        titleCard?.classList.add('gone');
        guideToIsland(dest.id);
      });
    }
    for (const m of markerEls) {
      if (m.pin.place === 3) continue;
      const ex = getExhibitByPinId(m.pin.id);
      const badge = ex ? `[${ex.tier}] ${ex.tierLabel}` : m.pin.kicker;
      const item = appendMenuBtn(m.pin.title, `${badge} · ${m.pin.tags.slice(0, 2).join(', ')}`);
      item.addEventListener('click', (e) => {
        toggleWorkMenu(false);
        titleCard?.classList.add('gone');
        // Keyboard only: the menu item is now hidden, so the card returns focus to the menu button.
        if (e.detail === 0) workBtn?.focus({ preventScroll: true });
        selectProjectMarker(m);
      });
    }
    appendMenuBtn('Credits', 'Open-source licences & attributions', 'w-about');
    appendMenuBtn('About KAIRO', 'Game attribution & world overview', 'w-resume');
  }
  workBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleWorkMenu();
  });
  addEventListener('click', (e) => {
    if (workMenu && !workMenu.hidden && !workMenu.contains(e.target as Node) && e.target !== workBtn) {
      toggleWorkMenu(false);
    }
  });

  // Top-level Game Nav: Build & Community
  $('w-nav-build')?.addEventListener('click', () => {
    titleCard?.classList.add('gone');
    hud.togglePanel(true);
  });
  $('w-nav-community')?.addEventListener('click', () => {
    titleCard?.classList.add('gone');
    guideToIsland('contributor_island');
  });

  // Mode Switch & Character Switch buttons
  $('w-mode-town')?.addEventListener('click', () => setMode('town'));
  $('w-mode-adv')?.addEventListener('click', () => {
    titleCard?.classList.add('gone');
    setMode('adventure');
  });
  $('w-char-switch')?.addEventListener('click', () => {
    void setCharacter(charCtrl.gender === 'male' ? 'female' : 'male').catch((error) => {
      console.error('Could not load the selected explorer:', error);
      bus.emit('toast', { message: 'The other explorer could not be loaded. Please try again.' });
    });
  });

  // Corner controls
  $('w-zin')?.addEventListener('click', () => camMgr.zoomBy(1.25));
  $('w-zout')?.addEventListener('click', () => camMgr.zoomBy(0.8));
  $('w-fit')?.addEventListener('click', () => camMgr.focusOverview());
  $('w-home')?.addEventListener('click', () => {
    if (camMgr.currentMode === 'town') focusDistrict(districts[0]);
    else camMgr.cycleThirdPersonPreset();
  });

  // Credits & About KAIRO (game-only, no résumé dump)
  $('w-about')?.addEventListener('click', () => {
    toggleWorkMenu(false);
    openPinCard({
      id: 'kairo-credits',
      place: 0,
      kicker: 'Open-Source Licences & Attributions',
      title: 'KAIRO World Credits',
      text: 'KAIRO is built with open-source 3D, physics, and web tooling. No third-party proprietary models or scraped contributor profiles are used.',
      tags: ['Three.js (MIT)', 'Rapier3D (Apache-2.0)', 'Blender 4.2 (GPL)', 'MPFB2 / MakeHuman (CC0)', 'Astro (MIT)'],
      facts: [
        ['3D Pipeline', 'Blender 4.2.9 LTS → glTF/GLB · procedural coastal township & Contributor Island'],
        ['Physics & Nav', 'Rapier3D rigid-body & capsule collision · A* grid navigation'],
        ['Contributor Data', 'Opt-in registry only (Seeded QA Sample included)'],
        ['Models, CC BY 4.0 (modified)', 'Traffic Props by Blender3D · Gravel Rally tree pack by deni_spa · SPY-HYPERSPORT by Amvall (all on Sketchfab)'],
      ],
    });
  });

  $('w-resume')?.addEventListener('click', () => {
    toggleWorkMenu(false);
    openPinCard({
      id: 'about-kairo',
      place: 0,
      kicker: 'Explore. Build. Live.',
      title: 'About KAIRO',
      text: `KAIRO is an interactive coastal township & open-world exploration game created by ${data.about.name}. Switch between Town View and Adventure Mode, run the sawmill-to-order economy, and visit Contributor Island.`,
      tags: ['Town View', 'Adventure Mode', 'Township Economy', 'Contributor Island'],
      links: [
        { label: 'GitHub', href: data.about.github },
      ],
    });
  });

  // Intro card
  const titleCard = $('w-title');
  $('w-start')?.addEventListener('click', () => titleCard?.classList.add('gone'));
  $('w-seework')?.addEventListener('click', () => {
    titleCard?.classList.add('gone');
    const targetPin = markerEls.find((m) => m.pin.id === 'toolkit') ?? markerEls[0];
    if (targetPin) selectProjectMarker(targetPin);
  });

  $('w-plain')?.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('kairo:open-menu'));
  });

  const proj = new Vector3();
  const projectToScreen = (worldPos: Vector3) => {
    proj.copy(worldPos).project(camMgr.activeCamera);
    return {
      x: (proj.x * 0.5 + 0.5) * innerWidth,
      y: (-proj.y * 0.5 + 0.5) * innerHeight,
      visible: proj.z < 1 && proj.z > -1,
    };
  };

  $('world')?.classList.add('ready');

  let prev = performance.now();
  let saveTimer = 0;
  let rafId = 0;
  let manualStepping = false;
  let simClockSec = 0;
  let trafficPaused = false;
  let pilotPreviewGroup: Group | null = null;

  let firstRenderSent = false;
  let residentsWarmupStarted = false;
  let debugApi: object | undefined;
  let debugApiPublished = false;
  let frame = { rawDtMs: 0, dt: 0, npcUpdateMs: 0 };
  const stepFrame = (dt: number, t: number, rawDtMs: number, skipRender = false) => {
    // Input aggregation
    const forward =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) +
      joyY;
    const right =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) +
      joyX;
    const input: InputState = {
      forward: clamp(forward, -1, 1),
      right: clamp(right, -1, 1),
      run: keys.has('ShiftLeft') || keys.has('ShiftRight') || touchRun,
      jump: keys.has('Space') || touchJump,
    };

    clock.update(dt);
    economy.update(dt);
    hud.update(dt);
    physWorld.step(dt);

    signals.update(dt);
    signalLights.update(signals.state);
    trafficMgr.signals = signals.state;
    npcMgr.holds = (from, to) => waitsAtKerb(CROSSINGS, signals.state, from, to);
    steerSignals();
    const liveTraffic = trafficPaused ? [] : trafficMgr.update(dt, physWorld, charCtrl.position);
    const allVehicles = trafficPaused ? [] : [...vehicleSamples, ...liveTraffic];

    airfield.update(dt, charCtrl.position);
    const flight = airfield.ride;
    const call = airfield.announcement();
    if (call) bus.emit('toast', { message: call });
    const ride = rides.update(dt);
    if (flight) {
      const to = airfield.destination!;
      if (flight.done) {
        const cfg = getIslandConfig(to);
        const at = to === 'main_city' ? GATE : ISLAND_BOARD;
        charCtrl.alight(new Vector3(at.x, 0.16, at.z));
        save.update({ islandId: to });
        const badge = $('w-island-name');
        if (badge) badge.textContent = cfg.name;
        bus.emit('toast', { message: `Landed at ${cfg.name}` });
        ferryBoat.moor(to);
        airfield.moor(to);
      } else {
        charCtrl.ride(dt, { x: flight.x, y: flight.y + 2.5, z: flight.z }, flight.yaw, true);
      }
      charCtrl.updateInactivePartner(dt, nav);
    } else if (ride) {
      ferryBoat.place(ride.vehicle, ride.gangway);
      if (ride.finished) {
        const cfg = getIslandConfig(ferryDestination);
        charCtrl.alight(new Vector3(ride.player.x, ride.player.y, ride.player.z));
        save.update({ islandId: ferryDestination });
        const badge = $('w-island-name');
        if (badge) badge.textContent = cfg.name;
        bus.emit('toast', { message: `Arrived at ${cfg.name}` });
        ferryBoat.moor(ferryDestination);
        airfield.moor(ferryDestination);
        // Look back at the boat from the pier, so that its roof and funnel are never in the way.
        if (!camMgr.firstPerson) {
          camMgr.faceHeading(Math.atan2(ride.vehicle.x - ride.player.x, ride.vehicle.z - ride.player.z));
        }
      } else {
        charCtrl.ride(dt, ride.player, ride.player.yaw, ride.seated);
      }
      charCtrl.updateInactivePartner(dt, nav);
    } else if (vehicleCtrl.isDriving) {
      const carPos = vehicleCtrl.update(
        dt,
        { throttle: input.forward, steer: input.right, brake: input.jump },
        nav,
        physWorld,
        trafficMgr,
      );
      if (carPos) {
        charCtrl.position.copy(carPos);
      }
      charCtrl.updateInactivePartner(dt, nav);
    } else {
      charCtrl.update(dt, nav, input, camMgr.adventureYaw, nearestNpc?.position ?? null);
    }
    const npcT0 = performance.now();
    npcMgr.update(dt, nav, charCtrl.position, allVehicles);
    const npcUpdateMs = Number((performance.now() - npcT0).toFixed(2));

    const inAir = flight && !flight.done ? { x: flight.x, y: flight.y, z: flight.z, yaw: flight.yaw, reach: 2.6 } : null;
    // The bridge is a way over on foot or by car: note which side the player has reached.
    if (!aboard()) {
      const here = islandAt(charCtrl.position.x);
      if (here !== save.data.islandId) {
        save.update({ islandId: here });
        const badge = $('w-island-name');
        if (badge) badge.textContent = getIslandConfig(here).name;
        ferryBoat.moor(here);
        airfield.moor(here);
      }
    }
    camMgr.setRide(inAir ?? (ride && !ride.finished ? ride.vehicle : null));
    const needsThirdPerson = vehicleCtrl.isDriving || charCtrl.ragdollState !== 'inactive';
    const lookPt = camMgr.update(dt, charCtrl.position, cameraColliders, needsThirdPerson);
    streamWorld();
    charCtrl.setBodyHidden(airfield.flying || camMgr.isAtEyes(needsThirdPerson));
    envMgr.update(dt, t, clock, lookPt);
    sun.target.position.copy(lookPt);
    sun.position.copy(lookPt).add(new Vector3(36, 52, 28));

    if (!reduce) {
      waterTex.offset.x = (t * 0.012) % 1;
      waterTex.offset.y = (t * 0.008) % 1;
    }

    if (ringAlpha > 0) {
      ringAlpha = Math.max(0, ringAlpha - dt * 0.9);
      ringMat.opacity = ringAlpha;
      destRing.scale.setScalar(1.0 + (1.0 - ringAlpha) * 0.4);
    }

    const car = vehicleCtrl.activeCar;
    const carSpeed = car ? Math.hypot(car.vx, car.vz) : 0;
    if (car) deliveries.arrive(car.position.x, car.position.z, carSpeed);
    deliveryBeacon.update(t, deliveries.active);
    deliveryTracker.update(deliveries.active, {
      x: charCtrl.position.x,
      z: charCtrl.position.z,
      car: car ? { yaw: car.yaw, speed: carSpeed } : null,
      adventure: camMgr.currentMode === 'adventure',
    });
    worldMap.tick();
    if (charCtrl.pathBlocked !== wasBlocked) {
      wasBlocked = charCtrl.pathBlocked;
      blockedFor = wasBlocked ? 4 : 0;
      blockedEl.textContent = wasBlocked ? 'Path blocked — choose another spot' : '';
    } else if (blockedFor > 0 && (blockedFor -= dt) <= 0) {
      blockedEl.textContent = '';
    }
    // An island is reached by setting foot on it; a single place keeps its guidance until dismissed.
    if (guideTo?.id.startsWith('island:') && !aboard() && islandAt(charCtrl.position.x) === guideTo.islandId) {
      guideTo = null;
      guideEl.hidden = true;
    }
    if (guideTo) {
      // With the sea in between, lead to the ferry pier first.
      const overSea = islandAt(charCtrl.position.x) !== guideTo.islandId;
      const target = overSea ? ferryRoute(guideTo.islandId).from : guideTo;
      const away = Math.hypot(target.x - charCtrl.position.x, target.z - charCtrl.position.z);
      // Compass words match the north-up map.
      const dz = target.z - charCtrl.position.z;
      const dx = target.x - charCtrl.position.x;
      const bearing = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'][
        (Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) + 8) % 8
      ];
      const there = away < 6 ? `Arrived at ${guideTo.name}` : `${guideTo.name}: ${Math.round(away)} m ${bearing}`;
      const toPier = away < 4 ? `${guideTo.name}: board the ferry` : `${guideTo.name}: ferry pier ${Math.round(away)} m ${bearing}`;
      const text = aboard() ? `${guideTo.name}: on the ${airfield.flying ? 'flight' : 'ferry'}` : overSea ? toPier : there;
      if (guideText.textContent !== text) guideText.textContent = text;
    }

    // Nearest NPC or marker proximity prompt
    nearestNpc = npcMgr.getNearest(charCtrl.position, 2.4);
    let best: { el: HTMLButtonElement; anchor: MarkerAnchor; pin: PinData } | null = null;
    let bestDist = 8;
    for (const m of markerEls) {
      const d = Math.hypot(charCtrl.position.x - m.anchor.position.x, charCtrl.position.z - m.anchor.position.z);
      if (d < bestDist) {
        bestDist = d;
        best = m;
      }
    }
    nearestMarker = best;
    if (promptEl) {
      const ferry = transport.getNearestTerminal(charCtrl.position, 4);
      const nearCar = camMgr.currentMode === 'adventure' && !vehicleCtrl.isDriving
        ? trafficMgr.getNearestAvailable(charCtrl.position, 4.5)
        : null;
      if (airfield.flying) {
        promptEl.textContent = `Flight to ${getIslandConfig(airfield.destination!).name} — Press E to skip`;
        promptEl.classList.add('on');
      } else if (rides.active) {
        const view = camMgr.currentMode === 'adventure' ? `, C to change view (${camMgr.rideView})` : '';
        promptEl.textContent = `Ferry to ${getIslandConfig(ferryDestination).name} — Press E to skip${view}`;
        promptEl.classList.add('on');
      } else if (vehicleCtrl.isDriving) {
        promptEl.textContent = coarse ? 'Driving — Interact to get out' : 'Driving — Press F to exit vehicle';
        promptEl.classList.add('on');
      } else if (nearCar && !card?.classList.contains('on')) {
        promptEl.textContent = `${coarse ? 'Interact' : 'Press F'} — Drive ${VEHICLES[nearCar.kind].name}`;
        promptEl.classList.add('on');
      } else if (airSpotAt(charCtrl.position) && !card?.classList.contains('on')) {
        const spot = airSpotAt(charCtrl.position);
        promptEl.textContent = spot === 'baggage' ? (airfield.bagWaiting ? 'Press E — Collect your bag' : 'Baggage claim')
          : spot === 'check-in' ? (airfield.checkedIn ? 'Checked in — boarding at gate C' : 'Press E — Check in')
          : spot === 'island' ? 'Press E — Board the flight to KAIRO Central'
          : airfield.checkedIn ? 'Press E — Board the flight to Contributor Island' : 'Gate C — check in at the desk first';
        promptEl.classList.add('on');
      } else if (ferry?.to && !card?.classList.contains('on')) {
        promptEl.textContent = `Press E — Ferry to ${getIslandConfig(ferry.to).name}`;
        promptEl.classList.add('on');
      } else if (nearestNpc && !card?.classList.contains('on')) {
        promptEl.textContent = `Press E — Talk to ${nearestNpc.def.name}`;
        promptEl.classList.add('on');
      } else if (best && !card?.classList.contains('on')) {
        promptEl.textContent = `Press E to inspect ${best.pin.title}`;
        promptEl.classList.add('on');
      } else {
        promptEl.classList.remove('on');
      }
    }

    // Built once, on first read: the GL queries are too costly to repeat. Values that change are getters.
    const buildDebugApi = () => {
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const glRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
      const countMeshes = (obj: Group) => {
        let c = 0;
        obj.traverse((o) => { if (o instanceof Mesh && o.visible) c++; });
        return c;
      };

      const apiObj = {
        brand: 'KAIRO',
        tagline: 'Explore. Build. Live.',
        saveKey: 'kairo_save_v1',
        get saveVersion() { return save.data.version; },
        get saveError() { return save.lastSaveError; },
        resetSave: () => save.reset(),
        get islandId() { return save.data.islandId; },
        get hasExistingSave() { return save.hasExistingSave; },
        get migratedFrom() { return save.migratedFrom; },
        travelToIsland,
      teleportPlayer: (x: number, z: number) => charCtrl.teleport(new Vector3(x, 0.16, z)),
      setPlayerGender: (gender: 'male' | 'female') => setCharacter(gender),
      walkPlayerTo: (x: number, z: number) => {
        const path = nav.findPath(charCtrl.position, new Vector3(x, 0.16, z));
        charCtrl.setPath(path);
        return path.length;
      },
        inspectContributorPlot,
        customizeContributorHouse,
        township: {
          getState: () => ({
            inventory: { ...gameState.inventory },
            currency: gameState.currency,
            reputation: gameState.reputation,
            plots: { ...save.data.plots },
            completedOrders: [...save.data.completedOrders],
          }),
          processSawmill: () => township.processSawmill(),
          validatePlacement: (plotId: string, recipeId: string) => township.validatePlacement(plotId, recipeId),
          buildOnPlot: (plotId: string, recipeId: string) => township.buildOnPlot(plotId, recipeId),
          completeOrder: (orderId: string) => township.completeOrder(orderId),
        },
        deliveries: {
          start: (runId: string) => deliveries.start(runId),
          cancel: () => deliveries.cancel(),
          get active() { return deliveries.active?.id ?? null; },
        },
        validateContributorRegistry,
        isWalkable: (x: number, z: number) => !nav.isPointBlocked(x, z),
        projectWorldToScreen: (x: number, y: number, z: number) => {
          const p = projectToScreen(new Vector3(x, y, z));
          return { x: p.x, y: p.y, visible: p.visible };
        },
        get mode() { return camMgr.currentMode; },
        get firstPerson() { return camMgr.firstPerson; },
        get character() { return charCtrl.gender; },
        get isDriving() { return vehicleCtrl.isDriving; },
        get flight() { return airfield.flight && { ...airfield.flight }; },
        get signals() { return JUNCTIONS.map((j, i) => ({ id: j.id, state: [...signals.state.subarray(i * 4, i * 4 + 4)] })); },
        get passengerFlight() { return airfield.ride && { ...airfield.ride }; },
        get isRiding() { return rides.active; },
        get rideView() { return camMgr.rideView; },
        cycleCamera: () => camMgr.cycleThirdPersonPreset(),
        get currency() { return gameState.currency; },
        get reputation() { return gameState.reputation; },
        get timeOfDay() { return Number(clock.timeOfDay.toFixed(2)); },
        get weather() { return envMgr.weather; },
        get activeMission() { return missions.getActiveMission()?.def.id ?? null; },
        // Published once per rendered frame, so movement and input are live by now.
        playerPlayable: true,
        get standInReady() { return charCtrl.isStandInActive; },
        get authoredAvatarReady() { return charCtrl.isAuthoredAvatarReady; },
        get authoredAvatarFailed() { return charCtrl.authoredAvatarFailed; },
        get ragdollState() { return charCtrl.ragdollState; },
        get clipCount() { return charCtrl.getActiveClipNames().length; },
        get morphTargets() { return charCtrl.getActiveMorphNames(); },
        triggerRagdoll: () => attachPhysics().then(() => charCtrl.triggerRagdoll()),
        get rawFrameMs() { return Number(frame.rawDtMs.toFixed(1)); },
        get simDtMs() { return Number((frame.dt * 1000).toFixed(1)); },
        get frameMs() { return Number((frame.dt * 1000).toFixed(1)); },
        get npcUpdateMs() { return frame.npcUpdateMs; },
        get drawCalls() { return renderer.info.render.calls; },
        get triangles() { return renderer.info.render.triangles; },
        get geometries() { return renderer.info.memory.geometries; },
        get textures() { return renderer.info.memory.textures; },
        glRenderer,
        get meshCounts() { return {
          cityRoots: loadedRoots.reduce((s, r) => s + countMeshes(r), 0),
          npcs: countMeshes(npcMgr.group),
          characters: countMeshes(charCtrl.group),
          traffic: countMeshes(trafficMgr.group),
        }; },
        get playerPos() { return [charCtrl.position.x, charCtrl.position.y, charCtrl.position.z]; },
        get playerYaw() { return charCtrl.yaw; },
        get playerClip() { return charCtrl.getCurrentClipName(); },
        get partnerPos() { return charCtrl.getPartnerTransform().position; },
        get cars() { return trafficMgr.cars.map((c) => ({ id: c.id, pos: [Number(c.position.x.toFixed(2)), Number(c.position.z.toFixed(2))], footprint: footprintOf(c), wheelSpin: c.wheels[0].rotation.x })); },
        get npcs() { return npcMgr.getAll().map((n) => ({
          id: n.def.id,
          name: n.def.name,
          archetype: n.def.archetype,
          state: n.fsm.state,
          pos: [Number(n.position.x.toFixed(2)), Number(n.position.z.toFixed(2))],
          target: n.getCurrentTarget(),
          pathLen: n.getPathLength(),
          stuckCount: n.stuckCount,
          repathCount: n.repathCount,
          destinationsReached: n.destinationsReached,
        })); },
        setManualStepping: (enabled: boolean) => {
          manualStepping = enabled;
          if (!enabled && rafId === 0) {
            prev = performance.now();
            rafId = requestAnimationFrame(loop);
          } else if (enabled && rafId !== 0) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
        },
        walkStraightTo: (x: number, z: number) => charCtrl.setPath([new Vector3(x, 0.16, z)]),
        stepSimulation: (steps: number, fixedDt = 0.05, afterStep?: () => void) => {
          manualStepping = true;
          for (let i = 0; i < steps; i++) {
            simClockSec += fixedDt;
            stepFrame(fixedDt, simClockSec, fixedDt * 1000, i < steps - 1);
            afterStep?.();
          }
          renderer.getContext().getError(); // wait for the GPU, so automation cannot queue frames without limit
          return (window as unknown as Record<string, unknown>).__ARISUDAN_WORLD__;
        },
        setupGateACorridorFixture: () => {
          trafficPaused = true;
          trafficMgr.group.visible = false;
          npcMgr.setupCorridorTestFixture();
          camMgr.setMode('town');
          camMgr.focusPoint(4.5, 6, coarse ? 0.33 : 0.4);
          camMgr.isoTarget.set(4.5, 1.0, 6);
          camMgr.isoZoom = coarse ? 0.33 : 0.4;
          stepFrame(0.016, simClockSec, 16);
          return (window as unknown as Record<string, unknown>).__ARISUDAN_WORLD__;
        },
        loadGlbSmokeTest: async (url: string) => {
          if (pilotPreviewGroup) {
            scene.remove(pilotPreviewGroup);
            pilotPreviewGroup = null;
          }
          const gltf = await loader.loadAsync(url);
          const root = gltf.scene;
          let meshCount = 0;
          let totalVerts = 0;
          let withNormals = 0;
          let withUVs = 0;
          const materialNames: string[] = [];
          const externalTextures: string[] = [];
          root.traverse((obj) => {
            if (obj instanceof Mesh) {
              meshCount++;
              obj.castShadow = true;
              obj.receiveShadow = true;
              const pos = obj.geometry.getAttribute('position');
              if (pos) totalVerts += pos.count;
              if (obj.geometry.getAttribute('normal')) withNormals++;
              if (obj.geometry.getAttribute('uv')) withUVs++;
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m?.name && !materialNames.includes(m.name)) materialNames.push(m.name);
                const std = m as MeshStandardMaterial;
                for (const mapKey of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'] as const) {
                  const tex = std?.[mapKey];
                  const src = (tex?.image as { src?: string } | undefined)?.src;
                if (src) externalTextures.push(src);
                }
              }
            }
          });
          const bbox = new Box3().setFromObject(root);
          const size = new Vector3();
          bbox.getSize(size);
          pilotPreviewGroup = new Group();
          pilotPreviewGroup.name = 'GlbSmokeTestPreview';
          pilotPreviewGroup.add(root);
          pilotPreviewGroup.position.set(1.5, 0.25, 2.5);
          scene.add(pilotPreviewGroup);
          camMgr.setMode('town');
          camMgr.focusPoint(1.5, 2.5, 1.55);
          camMgr.isoTarget.set(1.5, 0.4, 2.5);
          camMgr.isoZoom = 1.55;
          camMgr.update(0.1, charCtrl.position, cameraColliders);
          renderer.render(scene, camMgr.activeCamera);
          return {
            url,
            meshCount,
            totalVerts,
            withNormals,
            withUVs,
            materialNames,
            externalTextures,
            boundsSize: [Number(size.x.toFixed(3)), Number(size.y.toFixed(3)), Number(size.z.toFixed(3))],
            animations: gltf.animations.length,
          };
        },
      };
      return apiObj;
    };
    frame = { rawDtMs, dt, npcUpdateMs };
    if (!debugApiPublished) {
      debugApiPublished = true;
      for (const name of ['__KAIRO__', '__ARISUDAN_WORLD__']) {
        Object.defineProperty(window, name, { configurable: true, get: () => (debugApi ??= buildDebugApi()) });
      }
    }

    // Periodic save
    saveTimer += dt;
    if (saveTimer > 1.5) {
      saveTimer = 0;
      const partnerT = charCtrl.getPartnerTransform();
      // A game saved mid-crossing resumes at the pier it left from.
      // A game saved in the air resumes where the flight was boarded.
      const boarded = airfield.destination === 'contributor_island' ? GATE : ISLAND_BOARD;
      const at = airfield.flying ? { x: boarded.x, y: 0.16, z: boarded.z } : rides.departure ?? charCtrl.position;
      save.update({
        position: [
          Number(at.x.toFixed(2)),
          Number(at.y.toFixed(2)),
          Number(at.z.toFixed(2)),
        ],
        yaw: Number(charCtrl.yaw.toFixed(2)),
        partnerPosition: partnerT.position,
        partnerYaw: partnerT.yaw,
        timeOfDay: Number(clock.timeOfDay.toFixed(2)),
        weather: envMgr.weather,
      });
    }

    if (!skipRender) {
      renderer.render(scene, camMgr.activeCamera);
      if (!firstRenderSent) {
        firstRenderSent = true;
        try { performance.mark('kairo:first-scene-render'); } catch {}
        document.dispatchEvent(new CustomEvent('kairo:first-render'));
        setTimeout(() => void attachPhysics(), 0);
        const warmResidents = () => {
          if (residentsWarmupStarted) return;
          residentsWarmupStarted = true;
          void (async () => {
            // Stream the inactive player rig first, but keep it invisible until selected.
            setBootPhase('Streaming your second explorer in the background…');
            try {
              await charCtrl.preloadInactiveGender();
              document.dispatchEvent(new CustomEvent('kairo:companion-ready'));
            } catch (error) {
              console.error('Inactive explorer preload failed:', error);
              document.dispatchEvent(new CustomEvent('kairo:companion-error'));
            }

            // Resident archetypes are batched after the companion to avoid competing GLB decodes.
            setBootPhase('Bringing residents into the township…');
            try {
              await npcMgr.init(baseUrl, requestedNpcs, (loaded, total) => {
                document.dispatchEvent(new CustomEvent('kairo:residents-progress', { detail: { loaded, total } }));
              });
              npcMgr.addResidents([...PASSENGERS, ...CROSSERS]);
              void scenery.load(loader, cleanBase);
              document.dispatchEvent(new CustomEvent('kairo:residents-ready'));
              bus.emit('toast', { message: 'Residents have joined the township' });
            } catch (error) {
              console.error('Resident background loading failed:', error);
              document.dispatchEvent(new CustomEvent('kairo:residents-error'));
            }
          })();
        };
        const idleWindow = window as Window & { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number };
        if (idleWindow.requestIdleCallback) idleWindow.requestIdleCallback(warmResidents, { timeout: 2200 });
        else window.setTimeout(warmResidents, 1100);
      }
    }

    // District pills (Town View only)
    const showPills = camMgr.currentMode === 'town' && camMgr.isoZoom < (coarse ? 0.26 : 0.4);
    for (const { el, d } of districtPills) {
      const p = projectToScreen(d.pillPos);
      const cx = clamp(p.x, 76, innerWidth - 76);
      const cy = clamp(p.y, 70, innerHeight - 70);
      el.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -50%)`;
      el.style.opacity = showPills && p.visible ? '1' : '0';
      el.style.pointerEvents = showPills && p.visible ? 'auto' : 'none';
    }

    for (const { el, anchor } of markerEls) {
      const p = projectToScreen(anchor.position);
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -100%)`;
      el.style.opacity = p.visible ? '1' : '0';
      el.style.pointerEvents = p.visible ? 'auto' : 'none';
    }
  };

  const loop = (now: number) => {
    if (manualStepping) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(loop);
    const rawDtMs = now - prev;
    prev = now;
    const dt = Math.min(0.08, rawDtMs / 1000);
    const t = now / 1000;
    stepFrame(dt, t, rawDtMs);
  };
  rafId = requestAnimationFrame(loop);

  addEventListener('pagehide', (e) => {
    // A page kept in the back/forward cache is shown again as it is, so keep it alive.
    if (e.persisted) return;
    cancelAnimationFrame(rafId);
    waterGeo.dispose();
    waterTex.dispose();
    waterMat.dispose();
    ringGeo.dispose();
    ringMat.dispose();
    charCtrl.dispose();
    npcMgr.dispose();
    signals.dispose();
    contribIsland.dispose();
    for (const root of loadedRoots) {
      root.traverse((obj) => {
        if (obj instanceof Mesh) {
          obj.geometry.dispose();
          const m = obj.material;
          if (Array.isArray(m)) m.forEach((mat) => mat.dispose());
          else if (m) m.dispose();
        }
      });
    }
    renderer.dispose();
  });
}

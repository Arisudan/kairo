import type { SaveData } from '../core/types';
import { deliveryRun } from '../../data/deliveryRuns.ts';
import { CITY_MODEL_SCALE } from '../world/scale.ts';
import { ISLAND_OFFSET } from '../world/land.ts';
import { sanitizeHouseAccent, sanitizeHouseStyle } from '../../data/contributorRegistry.ts';

const STORAGE_KEY = 'kairo_save_v1';
const LEGACY_KEYS = ['arisudan_world_save_v1'] as const;

const DEFAULT_SAVE: SaveData = {
  version: 6,
  mode: 'town',
  character: 'male',
  islandId: 'main_city',
  position: [-3.6, 0.16, 6.6],
  yaw: 0,
  partnerPosition: [1.2, 0.16, 5.4],
  partnerYaw: Math.PI * 0.75,
  collectedStamps: [],
  unlockedIslands: ['main_city', 'contributor_island'],
  quality: 'high',
  muted: true,
  currency: 250,
  reputation: 10,
  inventory: { wood: 4, planks: 0, metal: 2, electronics: 1 },
  buildingLevels: {
    bld_eng_hq: 1,
    bld_depot: 1,
    bld_workshop: 1,
    bld_harbour: 1,
  },
  plots: {
    plot_town_01: { buildingId: null, stage: 'empty' },
    plot_town_02: { buildingId: null, stage: 'empty' },
  },
  completedOrders: [],
  contributorHouseCustom: {
    style: 'cottage',
    accent: 'terracotta',
  },
  missionProgress: {},
  completedMissions: [],
  timeOfDay: 10.0,
  weather: 'sunny',
};

const MAX_INVENTORY = 9999;
const MAX_BUILDING_LEVEL = 10;
const MAX_ARRAY_ITEMS = 64;
const MAX_READY = 99;
// Building ids that were renamed; older saves keep their level and waiting goods under the new id.
/** The world was enlarged in save version 5; older positions are in diorama units. */
const SCALED_WORLD_VERSION = 5;
const MAX_HORIZONTAL = 3000;
const ISLAND_SPAWN: [number, number, number] = [378.6, 0.16, 102.9];
const ISLAND_PARTNER_SPAWN: [number, number, number] = [380.4, 0.16, 102.9];
/** Contributor Island moved out to sea and lost its footbridge in save version 6. */
const FAR_ISLAND_VERSION = 6;
const RENAMED_BUILDINGS: Record<string, string> = { bld_uav_hangar: 'bld_depot' };

function renameBuildings(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, unknown> = { ...(v as Record<string, unknown>) };
  for (const [from, to] of Object.entries(RENAMED_BUILDINGS)) {
    if (out[to] === undefined && out[from] !== undefined) out[to] = out[from];
    delete out[from];
  }
  return out;
}

export class SaveManager {
  private state: SaveData;
  hasExistingSave = false;
  migratedFrom: string | null = null;
  lastSaveError: string | null = null;

  constructor() {
    this.state = this.load();
  }

  private migrate(rawInput: unknown): SaveData {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      return { ...DEFAULT_SAVE };
    }
    const rawParsed = rawInput as Partial<SaveData>;

    const sanitizeVec3 = (v: unknown, fallback: [number, number, number]): [number, number, number] => {
      if (!Array.isArray(v) || v.length !== 3) return [...fallback] as [number, number, number];
      const [x, y, z] = v;
      if (
        typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= MAX_HORIZONTAL &&
        typeof y === 'number' && Number.isFinite(y) && y >= -5 && y <= 50 &&
        typeof z === 'number' && Number.isFinite(z) && Math.abs(z) <= MAX_HORIZONTAL
      ) {
        return [x, y, z];
      }
      return [...fallback] as [number, number, number];
    };

    const sanitizeStringArray = (v: unknown): string[] =>
      Array.isArray(v)
        ? Array.from(new Set(v.slice(0, MAX_ARRAY_ITEMS).filter((x): x is string => typeof x === 'string' && x.length > 0)))
        : [];

    const nearIsland = !(typeof rawParsed.version === 'number' && rawParsed.version >= FAR_ISLAND_VERSION);
    /** A position on the island goes with it; one on the old footbridge goes back to the city. */
    const followIsland = (at: [number, number, number], spawn: [number, number, number]) => {
      const [x, y, z] = at;
      if (!nearIsland || z < -17 || x <= 55.8 || x > 111.6) return at;
      if (x < 73.2) return [...spawn] as [number, number, number];
      return [x + ISLAND_OFFSET.x, y, z + ISLAND_OFFSET.z] as [number, number, number];
    };
    const oldWorld = !(typeof rawParsed.version === 'number' && rawParsed.version >= SCALED_WORLD_VERSION);
    /** An old position moves with the enlarged city; one on Contributor Island goes to its spawn. */
    const worldPosition = (v: unknown, fallback: [number, number, number], islandSpawn: [number, number, number]) => {
      const saved = sanitizeVec3(v, fallback);
      // A missing or rejected position is already the fallback, in metres.
      if (!oldWorld || !Array.isArray(v) || saved.some((n, i) => n !== v[i])) return saved;
      // 21.5 was the middle of the channel between the two islands.
      if (saved[0] > 21.5) return [...islandSpawn] as [number, number, number];
      return [saved[0] * CITY_MODEL_SCALE, saved[1], saved[2] * CITY_MODEL_SCALE] as [number, number, number];
    };

    const allowedIslands = new Set(['main_city', 'contributor_island']);
    const unlockedRaw = sanitizeStringArray(rawParsed.unlockedIslands).filter((id) => allowedIslands.has(id));
    const unlocked = Array.from(new Set([...unlockedRaw, 'main_city', 'contributor_island']));

    const allowedInventoryKeys = ['wood', 'planks', 'metal', 'electronics', 'components'] as const;
    const inventory: Record<string, number> = { ...DEFAULT_SAVE.inventory };
    if (rawParsed.inventory && typeof rawParsed.inventory === 'object' && !Array.isArray(rawParsed.inventory)) {
      for (const k of allowedInventoryKeys) {
        const val = (rawParsed.inventory as Record<string, unknown>)[k];
        if (typeof val === 'number' && Number.isFinite(val)) {
          inventory[k] = Math.min(MAX_INVENTORY, Math.max(0, Math.floor(val)));
        }
      }
    }

    const allowedBuildingIds = ['bld_eng_hq', 'bld_depot', 'bld_workshop', 'bld_harbour'] as const;
    const buildingLevels: Record<string, number> = { ...DEFAULT_SAVE.buildingLevels };
    const savedLevels = renameBuildings(rawParsed.buildingLevels);
    if (savedLevels) {
      for (const bId of allowedBuildingIds) {
        const val = savedLevels[bId];
        if (typeof val === 'number' && Number.isFinite(val)) {
          buildingLevels[bId] = Math.min(MAX_BUILDING_LEVEL, Math.max(1, Math.floor(val)));
        }
      }
    }

    // Built plots are persisted independently of current resource/coin balances
    // because construction costs are atomically deducted when built.
    const allowedPlotIds = ['plot_town_01', 'plot_town_02'] as const;
    const allowedTownBuildings = new Set(['town_workshop', 'town_cottage']);
    const plots: Record<string, { buildingId: string | null; stage: 'empty' | 'built' }> = {
      plot_town_01: { ...DEFAULT_SAVE.plots.plot_town_01 },
      plot_town_02: { ...DEFAULT_SAVE.plots.plot_town_02 },
    };
    if (rawParsed.plots && typeof rawParsed.plots === 'object' && !Array.isArray(rawParsed.plots)) {
      for (const pId of allowedPlotIds) {
        const entry = (rawParsed.plots as Record<string, unknown>)[pId];
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const e = entry as { buildingId?: unknown; stage?: unknown };
          if (e.stage === 'built' && typeof e.buildingId === 'string' && allowedTownBuildings.has(e.buildingId)) {
            plots[pId] = { buildingId: e.buildingId, stage: 'built' };
          } else {
            plots[pId] = { buildingId: null, stage: 'empty' };
          }
        }
      }
    }

    const allowedOrders = new Set(['order_sawmill_01', 'order_cottage_01']);
    const completedOrders = sanitizeStringArray(rawParsed.completedOrders).filter((id) => allowedOrders.has(id));

    // Saves from before the queue was stored have none; leaving it out lets the economy seed its defaults.
    let readyQueue: Record<string, number> | undefined;
    const savedQueue = renameBuildings(rawParsed.readyQueue);
    if (savedQueue) {
      readyQueue = {};
      for (const bId of allowedBuildingIds) {
        const val = savedQueue[bId];
        if (typeof val === 'number' && Number.isFinite(val)) {
          readyQueue[bId] = Math.min(MAX_READY, Math.max(0, Math.floor(val)));
        }
      }
    }

    const allowedMissions = new Set(['m1_talk_npc', 'm2_drive_car', 'm3_deliver_goods', 'm4_upgrade_facility']);
    const allowedStamps = new Set(['HANGAR', 'BENCH', 'SJCE', 'JAYEM', 'PSG', 'HTIC']);

    const missionProgress: Record<string, number> = {};
    if (rawParsed.missionProgress && typeof rawParsed.missionProgress === 'object' && !Array.isArray(rawParsed.missionProgress)) {
      for (const [k, val] of Object.entries(rawParsed.missionProgress)) {
        if (allowedMissions.has(k) && typeof val === 'number' && Number.isFinite(val)) {
          missionProgress[k] = Math.min(100, Math.max(0, Math.floor(val)));
        }
      }
    }

    const normalizeYaw = (v: unknown, fallback: number): number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
      const twoPi = Math.PI * 2;
      let a = ((v + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
      if (a < -Math.PI) a += twoPi;
      return a;
    };

    const mode = rawParsed.mode === 'adventure' ? 'adventure' : 'town';
    const character = rawParsed.character === 'female' ? 'female' : 'male';
    const islandId = typeof rawParsed.islandId === 'string' && allowedIslands.has(rawParsed.islandId)
      ? rawParsed.islandId
      : DEFAULT_SAVE.islandId;
    const quality = rawParsed.quality === 'medium' || rawParsed.quality === 'low' ? rawParsed.quality : 'high';
    const weather =
      rawParsed.weather === 'cloudy' || rawParsed.weather === 'rain' || rawParsed.weather === 'fog'
        ? rawParsed.weather
        : 'sunny';
    const timeOfDay =
      typeof rawParsed.timeOfDay === 'number' && Number.isFinite(rawParsed.timeOfDay)
        ? ((rawParsed.timeOfDay % 24) + 24) % 24
        : DEFAULT_SAVE.timeOfDay;
    const yaw = normalizeYaw(rawParsed.yaw, DEFAULT_SAVE.yaw);
    const partnerYaw = normalizeYaw(rawParsed.partnerYaw, DEFAULT_SAVE.partnerYaw);

    return {
      version: 6,
      mode,
      character,
      islandId,
      position: followIsland(worldPosition(rawParsed.position, DEFAULT_SAVE.position, ISLAND_SPAWN), DEFAULT_SAVE.position),
      yaw,
      partnerPosition: followIsland(
        worldPosition(rawParsed.partnerPosition, DEFAULT_SAVE.partnerPosition, ISLAND_PARTNER_SPAWN),
        DEFAULT_SAVE.partnerPosition,
      ),
      partnerYaw,
      collectedStamps: sanitizeStringArray(rawParsed.collectedStamps).filter((s) => allowedStamps.has(s)),
      unlockedIslands: unlocked,
      quality,
      muted: typeof rawParsed.muted === 'boolean' ? rawParsed.muted : DEFAULT_SAVE.muted,
      currency:
        typeof rawParsed.currency === 'number' && Number.isFinite(rawParsed.currency)
          ? Math.max(0, Math.floor(rawParsed.currency))
          : DEFAULT_SAVE.currency,
      reputation:
        typeof rawParsed.reputation === 'number' && Number.isFinite(rawParsed.reputation)
          ? Math.max(0, Math.floor(rawParsed.reputation))
          : DEFAULT_SAVE.reputation,
      inventory,
      buildingLevels,
      ...(readyQueue && { readyQueue }),
      // A run that no longer exists is dropped.
      ...(deliveryRun(rawParsed.delivery) && { delivery: rawParsed.delivery }),
      plots,
      completedOrders,
      contributorHouseCustom: {
        style: sanitizeHouseStyle(rawParsed.contributorHouseCustom?.style),
        accent: sanitizeHouseAccent(rawParsed.contributorHouseCustom?.accent),
      },
      missionProgress,
      completedMissions: sanitizeStringArray(rawParsed.completedMissions).filter((m) => allowedMissions.has(m)),
      timeOfDay,
      weather,
    };
  }

  private load(): SaveData {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        this.hasExistingSave = true;
        return this.migrate(JSON.parse(raw) as Partial<SaveData>);
      }
      for (const legacyKey of LEGACY_KEYS) {
        const legacyRaw = localStorage.getItem(legacyKey);
        if (legacyRaw) {
          const migrated = this.migrate(JSON.parse(legacyRaw) as Partial<SaveData>);
          this.hasExistingSave = true;
          this.migratedFrom = legacyKey;
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
            localStorage.removeItem(legacyKey);
            this.lastSaveError = null;
          } catch (err) {
            this.lastSaveError = err instanceof Error ? err.message : 'Save failed';
          }
          return migrated;
        }
      }
      return { ...DEFAULT_SAVE };
    } catch {
      return { ...DEFAULT_SAVE };
    }
  }

  get data(): SaveData {
    return this.state;
  }

  update(patch: Partial<SaveData>) {
    this.state = { ...this.state, ...patch };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      this.lastSaveError = null;
    } catch (err) {
      this.lastSaveError = err instanceof Error ? err.message : 'Save failed';
    }
  }

  /** All or nothing: the change is adopted only if it reaches storage. */
  commit(patch: Partial<SaveData>): boolean {
    const next = { ...this.state, ...patch };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      this.lastSaveError = err instanceof Error ? err.message : 'Save failed';
      return false;
    }
    this.state = next;
    this.lastSaveError = null;
    return true;
  }

  reset(): SaveData {
    this.state = { ...DEFAULT_SAVE };
    this.hasExistingSave = false;
    this.migratedFrom = null;
    this.lastSaveError = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
      for (const legacyKey of LEGACY_KEYS) {
        localStorage.removeItem(legacyKey);
      }
    } catch (err) {
      this.lastSaveError = err instanceof Error ? err.message : 'Reset failed';
    }
    return this.state;
  }
}

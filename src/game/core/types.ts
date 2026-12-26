import type { HouseAccent, HouseStyle } from '../../data/contributorRegistry';
import type { Vector3 } from 'three';

export type GameMode = 'town' | 'adventure';
export type CharacterGender = 'male' | 'female';
export type GraphicsQuality = 'low' | 'medium' | 'high';

export type PinData = {
  id: string;
  place: number;
  kicker: string;
  title: string;
  text: string;
  tags: string[];
  links?: { label: string; href: string }[];
  facts?: [string, string][];
};

export type WorldData = {
  places: { id: string; label: string; kicker: string; title: string; text: string; stamp: string }[];
  pins: PinData[];
  intro: { name: string; role: string; line: string };
  about: {
    name: string;
    intro: string;
    about: string;
    focus: string[];
    github: string;
    linkedin: string;
    email: string;
    journey: { when: string; what: string; where: string }[];
    recognition: string[];
    skills: string[];
  };
};

export type MarkerAnchor = {
  pinId: string;
  position: Vector3;
};

export type DistrictDef = {
  id: string;
  name: string;
  center: Vector3;
  pillPos: Vector3;
  zoom: number;
};

export type IslandConfig = {
  id: string;
  name: string;
  description: string;
  models: string[];
  spawn: [number, number, number];
  requiredStamps: number;
  connections: string[];
};

export type WeatherKind = 'sunny' | 'cloudy' | 'rain' | 'fog';

export type SaveData = {
  version: number;
  mode: GameMode;
  character: CharacterGender;
  islandId: string;
  position: [number, number, number];
  yaw: number;
  partnerPosition: [number, number, number];
  partnerYaw: number;
  collectedStamps: string[];
  unlockedIslands: string[];
  quality: GraphicsQuality;
  muted: boolean;
  currency: number;
  reputation: number;
  inventory: Record<string, number>;
  buildingLevels: Record<string, number>;
  plots: Record<string, { buildingId: string | null; stage: 'empty' | 'built' }>;
  completedOrders: string[];
  contributorHouseCustom: { style: HouseStyle; accent: HouseAccent };
  readyQueue?: Record<string, number>;
  /** The plank delivery being driven, if any (`data/deliveryRuns.ts`). */
  delivery?: string | null;
  missionProgress: Record<string, number>;
  completedMissions: string[];
  timeOfDay: number;
  weather: WeatherKind;
};

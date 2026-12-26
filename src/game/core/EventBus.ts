export type WorldEventMap = {
  'mode:changed': { mode: 'town' | 'adventure' };
  'character:switched': { gender: 'male' | 'female' };
  'vehicle:entered': { vehicleId: string };
  'vehicle:exited': { vehicleId: string };
  'economy:changed': { currency: number; reputation: number };
  'inventory:changed': { inventory: Record<string, number> };
  'production:changed': { buildingId: string; ready: number };
  'building:upgraded': { buildingId: string; level: number };
  'delivery:completed': { missionId?: string; resource: string; amount: number; reward: number };
  'mission:updated': { missionId: string; progress: number; completed: boolean };
  'weather:changed': { weather: string; timeOfDay: number };
  'toast': { message: string };
  'township:changed': { plotId?: string; buildingId?: string; orderId?: string };
  'delivery:changed': Record<string, never>;
};

type Handler<T> = (payload: T) => void;

export class EventBus {
  private listeners = new Map<keyof WorldEventMap, Set<Handler<never>>>();

  on<K extends keyof WorldEventMap>(event: K, fn: Handler<WorldEventMap[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn as Handler<never>);
    return () => set?.delete(fn as Handler<never>);
  }

  emit<K extends keyof WorldEventMap>(event: K, payload: WorldEventMap[K]) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      (fn as Handler<WorldEventMap[K]>)(payload);
    }
  }

  clear() {
    this.listeners.clear();
  }
}

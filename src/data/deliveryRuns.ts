/**
 * Plank deliveries the player drives across town. Positions are in metres and lie on roads,
 * so that every run can be driven.
 */
export type DeliveryRun = {
  id: string;
  title: string;
  place: string;
  x: number;
  z: number;
  planks: number;
  coins: number;
  rep: number;
};

export const DELIVERY_RUNS: readonly DeliveryRun[] = [
  { id: 'run_port', title: 'Port crates', place: 'Port turning yard', x: 108.5, z: -44.6, planks: 2, coins: 90, rep: 8 },
  { id: 'run_hospital', title: 'Hospital repairs', place: 'Hospital road', x: -37, z: -68, planks: 2, coins: 100, rep: 10 },
  { id: 'run_airport', title: 'Airport fencing', place: 'Airport forecourt', x: 0, z: -143, planks: 3, coins: 170, rep: 14 },
  { id: 'run_island', title: 'Island homes', place: 'Island end of the bridge', x: 366, z: 90.3, planks: 4, coins: 280, rep: 22 },
];

export const deliveryRun = (id: unknown): DeliveryRun | null =>
  DELIVERY_RUNS.find((run) => run.id === id) ?? null;

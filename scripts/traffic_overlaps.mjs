import { overlap } from '../src/game/vehicles/footprint.ts';

// Call with the cars after every simulation step: anything sampled less often can miss a crossing.
export function recordOverlaps(found, cars, second) {
  cars.forEach((car, i) => {
    for (const other of cars.slice(i + 1)) {
      const depth = overlap(car.footprint, other.footprint);
      if (depth <= 0.01) continue;
      const pair = `${car.id} ${other.id}`;
      const entry = found.get(pair) ?? { pair, firstSecond: second, worstDepth: 0, worstSecond: second };
      if (depth > entry.worstDepth) Object.assign(entry, { worstDepth: Number(depth.toFixed(2)), worstSecond: second });
      found.set(pair, entry);
    }
  });
}

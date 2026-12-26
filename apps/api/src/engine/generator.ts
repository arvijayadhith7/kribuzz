import type { Delivery } from './scoring.js';

export type Rng = () => number;

/** Small seedable PRNG so simulations are reproducible in tests. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RUN_WEIGHTS: Array<[number, number]> = [
  [0, 34], [1, 30], [2, 9], [3, 2], [4, 15], [6, 10],
];
const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'caught', 'run out', 'stumped'];

function pick<T>(items: Array<[T, number]>, rng: Rng): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [v, w] of items) {
    r -= w;
    if (r < 0) return v;
  }
  return items[items.length - 1][0];
}

export function generateDelivery(rng: Rng): Delivery {
  const x = rng();
  if (x < 0.04) {
    const wicket = rng() < 0.04;
    return { runs: 0, extraType: 'wide', wicket, wicketType: wicket ? (rng() < 0.5 ? 'stumped' : 'run out') : null, dismissed: 'striker' };
  }
  if (x < 0.06) {
    const wicket = rng() < 0.03;
    return { runs: wicket ? 0 : pick(RUN_WEIGHTS, rng), extraType: 'noball', wicket, wicketType: wicket ? 'run out' : null, dismissed: rng() < 0.5 ? 'striker' : 'nonStriker' };
  }
  if (rng() < 0.055) {
    const wicketType = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length)];
    const runs = wicketType === 'run out' ? pick<number>([[0, 5], [1, 4], [2, 1]], rng) : 0;
    return { runs, extraType: null, wicket: true, wicketType, dismissed: wicketType === 'run out' && rng() < 0.5 ? 'nonStriker' : 'striker' };
  }
  return { runs: pick(RUN_WEIGHTS, rng), extraType: null, wicket: false };
}

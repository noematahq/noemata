/** Deterministic pseudo-random source. The default implementation is mulberry32 and is not cryptographic. */
export interface Rand {
  /** Uniform float in [0, 1). */
  next(): number;
  /** Uniform unsigned 32-bit integer. The raw stepper output. */
  next32(): number;
  /** Uniform integer in [min, max] (inclusive on both ends). */
  int(min: number, max: number): number;
  /** Uniform pick from a non-empty array. */
  pick<T>(items: readonly T[]): T;
  /** Create an independent RNG seeded from this one. */
  fork(): Rand;
}

interface RandOptions {
  seed?: number | string;
}

const DEFAULT_SEED = 0xdeadbeef;

export function rand(options: RandOptions = {}): Rand {
  return mulberry32(normalizeSeed(options.seed ?? DEFAULT_SEED));
}

function normalizeSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    return seed >>> 0;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(initialState: number): Rand {
  let state = initialState >>> 0;

  function next32(): number {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  function next(): number {
    return next32() / 0x100000000;
  }

  const self: Rand = {
    next,
    next32,
    int(min, max) {
      return Math.floor(next() * (max - min + 1)) + min;
    },
    pick(items) {
      return items[Math.floor(next() * items.length)];
    },
    fork() {
      return mulberry32(next32());
    },
  };
  return self;
}

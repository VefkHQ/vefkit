/**
 * Dependency-free helpers for property tests: a seeded PRNG, stable per-case
 * seeds, and a runner that reports the seed and a shrunken input on failure.
 * Only Node built-ins are used (in fact none are imported here); no test
 * framework is needed beyond the `node:test` file that calls these helpers.
 */

export type Rng = () => number;

/** mulberry32: small, fast and fully deterministic for a given uint32 seed. */
export function makeRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

/** Random integer in [min, max] (max inclusive). */
export function rngInt(r: Rng, min: number, max: number): number {
  return min + Math.floor(r() * (max - min + 1));
}

/** Pick one element of a non-empty list. */
export function rngPick<T>(r: Rng, items: readonly T[]): T {
  return items[Math.floor(r() * items.length)]!;
}

/** Avalanche a (master seed, case index) pair into a stable per-case seed. */
export function caseSeed(master: number, index: number): number {
  let x = (master + Math.imul(index, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/**
 * Seeds for one run. Normally every case runs. Set VEFKIT_PROPERTY_SEED to a
 * seed printed by a failure to replay just that case.
 */
export function runSeeds(master: number, count: number): number[] {
  const override = process.env.VEFKIT_PROPERTY_SEED;
  if (override !== undefined && override.trim() !== "") {
    const seed = Number(override);
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new Error(`VEFKIT_PROPERTY_SEED must be a uint32, got ${JSON.stringify(override)}`);
    }
    return [seed >>> 0];
  }
  const seeds: number[] = [];
  for (let i = 0; i < count; i++) seeds.push(caseSeed(master, i));
  return seeds;
}

export interface Property<T> {
  /** Name used in the failure message. */
  name: string;
  /** Stable seed for the property, so a case can be replayed. */
  masterSeed: number;
  /** Number of cases in a normal run. */
  count: number;
  /**
   * Sizes tried when shrinking a failing case (they are sorted internally).
   * `generate` receives them, or `undefined` for the full-size case.
   */
  sizes: readonly number[];
  /** Build an input from a fresh RNG; `size === undefined` means a full case. */
  generate: (r: Rng, size: number | undefined) => T;
  /** Throw when the input violates the property. */
  verify: (input: T) => void;
  /** Short, bounded description of an input for the failure message. */
  describe: (input: T) => string;
}

/**
 * Run every case of a property. A failing case is retried at smaller sizes
 * with the same seed; the smallest failing input is reported together with the
 * seed needed to replay it.
 */
export function runProperty<T>(p: Property<T>): void {
  const seeds = runSeeds(p.masterSeed, p.count);
  const sizes = [...p.sizes].sort((a, b) => a - b);
  for (const seed of seeds) {
    const input = p.generate(makeRng(seed), undefined);
    try {
      p.verify(input);
    } catch (err) {
      let shrunken = input;
      for (const size of sizes) {
        const candidate = p.generate(makeRng(seed), size);
        try {
          p.verify(candidate);
        } catch {
          shrunken = candidate;
          break;
        }
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        [
          `${p.name} failed for seed ${seed} (0x${seed.toString(16)}); replay with VEFKIT_PROPERTY_SEED=${seed} npm test`,
          `shrunken input: ${p.describe(shrunken)}`,
          `reason: ${reason}`,
        ].join("\n"),
      );
    }
  }
}

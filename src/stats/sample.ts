import { createHash } from "node:crypto";

/** Deterministic generator (mulberry32) seeded from a string. Same seed, same sequence, on every machine. */
export function seededRandom(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates over a copy, driven by seededRandom(seed). */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const random = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const held = out[i] as T;
    out[i] = out[j] as T;
    out[j] = held;
  }
  return out;
}

export interface Stratum<T> {
  key: string;
  population: number;
  sample: T[];
}

/**
 * Either `perStratum` items from every stratum, or `total` items split in proportion to
 * stratum size (at least 1 each, never more than the stratum holds). Strata are returned
 * sorted by key; each stratum is shuffled with its own seed (`<seed>/<key>`), so adding a
 * stratum does not change the sample of another.
 */
export function stratifiedSample<T>(
  items: readonly T[],
  stratumOf: (item: T) => string,
  options: { seed: string; perStratum?: number; total?: number },
): Stratum<T>[] {
  const { perStratum, total } = options;
  if ((perStratum === undefined) === (total === undefined)) {
    throw new Error("stratifiedSample needs exactly one of perStratum or total");
  }
  const size = (perStratum ?? total) as number;
  if (!Number.isInteger(size) || size < 0) throw new RangeError(`sample size must be a non-negative integer, got ${size}`);
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = stratumOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const keys = [...groups.keys()].sort();
  const quota = new Map<string, number>();
  if (perStratum !== undefined) {
    for (const key of keys) quota.set(key, Math.min(perStratum, groups.get(key)!.length));
  } else {
    allocateProportional(keys, groups, total as number, quota);
  }
  return keys.map((key) => {
    const group = groups.get(key)!;
    return { key, population: group.length, sample: seededShuffle(group, `${options.seed}/${key}`).slice(0, quota.get(key) ?? 0) };
  });
}

/** Largest-remainder allocation with a floor of 1 per stratum (when total allows it). */
function allocateProportional<T>(keys: readonly string[], groups: ReadonlyMap<string, T[]>, total: number, quota: Map<string, number>): void {
  const population = keys.reduce((sum, key) => sum + groups.get(key)!.length, 0);
  const target = Math.min(total, population);
  if (target === 0) {
    for (const key of keys) quota.set(key, 0);
    return;
  }
  const floor = target >= keys.length ? 1 : 0;
  const remainders: Array<{ key: string; rest: number }> = [];
  let given = 0;
  for (const key of keys) {
    const size = groups.get(key)!.length;
    const exact = (target * size) / population;
    const whole = Math.min(size, Math.max(floor, Math.floor(exact)));
    quota.set(key, whole);
    given += whole;
    remainders.push({ key, rest: exact - Math.floor(exact) });
  }
  // Ties go to the earlier key, so the result does not depend on Map order.
  remainders.sort((a, b) => b.rest - a.rest || (a.key < b.key ? -1 : 1));
  // Hand out what is left, one at a time, to strata with room. Then take back any overshoot
  // that the floor caused, from the strata with the largest quota.
  while (given < target) {
    const next = remainders.find((row) => quota.get(row.key)! < groups.get(row.key)!.length);
    if (!next) break;
    quota.set(next.key, quota.get(next.key)! + 1);
    given += 1;
    remainders.push(remainders.splice(remainders.indexOf(next), 1)[0]!);
  }
  while (given > target) {
    const largest = [...keys].sort((a, b) => quota.get(b)! - quota.get(a)! || (a < b ? -1 : 1))[0]!;
    if (quota.get(largest)! <= floor) break;
    quota.set(largest, quota.get(largest)! - 1);
    given -= 1;
  }
}

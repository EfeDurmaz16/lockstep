/** A proportion with its Wilson score interval. */
export interface Interval {
  point: number;
  lower: number;
  upper: number;
  n: number;
}

function checkCounts(successes: number, n: number): void {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`n must be a non-negative integer, got ${n}`);
  if (!Number.isInteger(successes) || successes < 0 || successes > n) {
    throw new RangeError(`successes must be an integer from 0 to n (${n}), got ${successes}`);
  }
}

/**
 * Wilson score interval for `successes` out of `n`. n = 0 gives
 * { point: 0, lower: 0, upper: 1, n: 0 }: nothing was observed, so every rate is possible.
 * z defaults to 1.96 (a two-sided 95 percent interval).
 */
export function wilson(successes: number, n: number, z = 1.96): Interval {
  checkCounts(successes, n);
  if (n === 0) return { point: 0, lower: 0, upper: 1, n: 0 };
  const p = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return {
    point: p,
    lower: Math.max(0, centre - half),
    upper: Math.min(1, centre + half),
    n,
  };
}

/** The lower bound of the Wilson interval: the rate a claim may state with confidence. */
export function wilsonLower(successes: number, n: number, z = 1.96): number {
  return wilson(successes, n, z).lower;
}

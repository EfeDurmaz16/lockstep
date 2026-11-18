// Paired, interleaved A/B (design 4.6). Both sides run in the same rounds, in a rotating order, so
// a machine that gets slower during the run slows both. The ratio is the median of per-round
// ratios; low and high are a 95% interval on the mean of the log ratios (Student t, n - 1 degrees
// of freedom), so a ratio is "slower" only when the whole interval is above 1.

export type PerfSide = "base" | "head" | "anchor";
export interface PerfSample {
  side: PerfSide;
  round: number;
  wallS: number;
  rssMb: number;
  exit: number | null;
}
export interface PairedRatio {
  ratio: number;
  low: number;
  high: number;
  /** Rounds with a sample on both sides. */
  n: number;
}

/** Two-sided 97.5% Student t quantiles by degrees of freedom (1 to 30); 1.96 beyond. */
const T975 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];

export function tQuantile(df: number): number {
  if (df < 1) return Number.POSITIVE_INFINITY;
  return T975[df - 1] ?? 1.96;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** b over a, per round, on one measure (wall by default). */
export function pairedRatio(a: readonly PerfSample[], b: readonly PerfSample[], measure: (sample: PerfSample) => number = (sample) => sample.wallS): PairedRatio {
  const ratios: number[] = [];
  for (const left of a) {
    const right = b.find((sample) => sample.round === left.round);
    if (!right) continue;
    const x = measure(left);
    const y = measure(right);
    if (x > 0 && y > 0) ratios.push(y / x);
  }
  if (ratios.length === 0) return { ratio: Number.NaN, low: Number.NaN, high: Number.NaN, n: 0 };
  const logs = ratios.map((ratio) => Math.log(ratio));
  const mean = logs.reduce((sum, value) => sum + value, 0) / logs.length;
  if (logs.length === 1) return { ratio: ratios[0]!, low: ratios[0]!, high: ratios[0]!, n: 1 };
  const variance = logs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (logs.length - 1);
  const half = tQuantile(logs.length - 1) * Math.sqrt(variance / logs.length);
  return { ratio: median(ratios), low: Math.exp(mean - half), high: Math.exp(mean + half), n: ratios.length };
}

/** The side order of one round: rotated by the round number so no side always runs first. */
export function roundOrder<T>(sides: readonly T[], round: number): T[] {
  const shift = round % sides.length;
  return [...sides.slice(shift), ...sides.slice(0, shift)];
}

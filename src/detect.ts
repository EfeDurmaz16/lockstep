export interface DetectionRates {
  n: number;
  full: number;
  partial: number;
  miss: number;
  fullPct: number;
  partialPct: number;
}

export function detectionRates(
  incidents: Array<{ detect_today: string }>,
  n = 70,
): DetectionRates {
  const slice = incidents.slice(0, n);
  const full = slice.filter((row) => row.detect_today === "yes").length;
  const partial = slice.filter((row) => row.detect_today === "partial").length;
  const miss = slice.length - full - partial;
  const pct = (count: number) => (slice.length ? Math.round((count / slice.length) * 100) : 0);
  return {
    n: slice.length,
    full,
    partial,
    miss,
    fullPct: pct(full),
    partialPct: pct(partial),
  };
}

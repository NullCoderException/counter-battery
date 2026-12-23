/** Small aggregation helpers shared by the balance harness reports. */

/** Nearest-rank percentile of an ascending list; `null` when it is empty or lands on +Infinity. */
export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  const v = sorted[idx]!;
  return Number.isFinite(v) ? v : null;
}

/** Percentile of values where `null` means "never happened", which sorts after every number. */
export function percentileOf(values: readonly (number | null)[], p: number): number | null {
  return percentile(
    values.map((v) => v ?? Number.POSITIVE_INFINITY).sort((a, b) => a - b),
    p,
  );
}

export function ratio(a: number, b: number): number {
  return b > 0 ? a / b : 0;
}

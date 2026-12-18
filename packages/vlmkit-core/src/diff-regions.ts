import type { DiffRegion, VrtDiff } from "./types.ts";

export function normalizeVrtDiffRegions(diff: VrtDiff): DiffRegion[] {
  const normalizedPixels = normalizeVrtDiffRegionPixels(diff);
  return diff.regions.map((region, index) => ({
    ...region,
    diffPixelCount: normalizedPixels[index]!,
  }));
}

export function normalizeVrtDiffRegionPixels(diff: VrtDiff): number[] {
  const target = Math.max(0, Math.round(diff.diffPixels));
  const rawWeights = diff.regions.map((region) => Math.max(0, Math.round(region.diffPixelCount)));
  let totalWeight = rawWeights.reduce((sum, weight) => sum + weight, 0);

  if (totalWeight === target) {
    return rawWeights;
  }

  if (totalWeight === 0) {
    // Equal weights spread the count evenly, with spare pixels going to earlier regions.
    rawWeights.fill(1);
    totalWeight = rawWeights.length;
  }

  // Individual counts fit in numbers, but their products can exceed MAX_SAFE_INTEGER.
  const denominator = BigInt(totalWeight);
  const numerators = rawWeights.map((weight) => BigInt(target) * BigInt(weight));
  const normalized = numerators.map((n) => Number(n / denominator));
  let remainder = target - normalized.reduce((sum, value) => sum + value, 0);

  // Compare integer remainders so exact ties retain input order even across different whole shares.
  const byFraction = numerators
    .map((n, index) => ({ index, fraction: Number(n % denominator) }))
    .sort((left, right) => right.fraction - left.fraction);

  for (const entry of byFraction) {
    if (remainder <= 0) break;
    normalized[entry.index]++;
    remainder--;
  }

  return normalized;
}

export function createScopedVrtDiff(diff: VrtDiff, region: DiffRegion): VrtDiff {
  return {
    ...diff,
    diffPixels: region.diffPixelCount,
    diffRatio: region.diffPixelCount / Math.max(diff.totalPixels, 1),
    regions: [region],
    heatmapPath: undefined,
  };
}

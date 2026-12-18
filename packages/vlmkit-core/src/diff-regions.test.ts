import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { createScopedVrtDiff, normalizeVrtDiffRegionPixels, normalizeVrtDiffRegions } from "./diff-regions.ts";
import type { VrtDiff } from "./types.ts";

function diff(diffPixels: number, weights: number[]): VrtDiff {
  return {
    snapshot: { testId: "1", testTitle: "card", projectName: "mobile", screenshotPath: "card.png", status: "changed" },
    totalPixels: 100,
    diffPixels,
    diffRatio: diffPixels / 100,
    heatmapPath: "heatmap.png",
    regions: weights.map((diffPixelCount, x) => ({ x, y: 0, width: 1, height: 10, diffPixelCount })),
  };
}

test("equal remainders award the spare pixel to the earlier region", () => {
  // The exact shares are 1.4, 0.4 and 0.2. The first two tie for the last pixel.
  assert.deepEqual(normalizeVrtDiffRegionPixels(diff(2, [7, 2, 1])), [2, 0, 0]);
  // A 5:1 split at half a pixel each. The first product exceeds Number.MAX_SAFE_INTEGER.
  const large = diff(44_000_001, [220_000_005, 44_000_001]);
  assert.deepEqual(normalizeVrtDiffRegionPixels(large), [36_666_668, 7_333_333]);
});

test("largest remainders win even when a bigger region has a smaller remainder", () => {
  const input = diff(7, [6, 1, 3, 2]);
  const regions = normalizeVrtDiffRegions(input);
  assert.deepEqual(
    regions.map((r) => r.diffPixelCount),
    [3, 1, 2, 1],
  );
  assert.deepEqual(regions[2], { ...input.regions[2], diffPixelCount: 2 });
  assert.deepEqual(input, diff(7, [6, 1, 3, 2]));
});

test("round counts to pixels, ignore negatives, and keep a zero total at zero", () => {
  const pixels = (target: number, weights: number[]) => normalizeVrtDiffRegionPixels(diff(target, weights));
  assert.deepEqual(pixels(3.5, [-2, 1.49, 2.5]), [0, 1, 3]);
  assert.deepEqual(pixels(6, [1.5, 1.4]), [4, 2]);
  assert.deepEqual(pixels(3.49, [1, 2]), [1, 2]);
  assert.deepEqual(pixels(-1, [2, 4]), [0, 0]);
  assert.deepEqual(pixels(0, [2, 4]), [0, 0]);
});

test("without weights, spread pixels evenly and assign extras from the start", () => {
  assert.deepEqual(normalizeVrtDiffRegionPixels(diff(8, [0, 0, 0])), [3, 3, 2]);
  assert.deepEqual(normalizeVrtDiffRegionPixels(diff(1, [0, 0, 0])), [1, 0, 0]);
  assert.deepEqual(normalizeVrtDiffRegions(diff(8, [])), []);
});

test("scope the count to one region, retaining the measured area and dropping the full heatmap", () => {
  const input = diff(7, [2, 5]);
  const region = input.regions[1]!;
  assert.deepEqual(createScopedVrtDiff(input, region), {
    ...input,
    diffPixels: 5,
    diffRatio: 0.05,
    regions: [region],
    heatmapPath: undefined,
  });
  assert.equal(createScopedVrtDiff({ ...input, totalPixels: 0 }, region).diffRatio, 5);
});

import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { diffPalettes } from "./palette-diff.ts";
import type { PaletteColor } from "./palette-extract.ts";

function color(r: number, share: number, g = 0, b = 0): PaletteColor {
  const hex = "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
  return { r, g, b, hex, share, count: share * 1000 };
}

test("a tighter matching radius exposes small gaps on both sides", () => {
  const a = color(10, 1);
  const b = color(18, 1);
  const result = diffPalettes([a], [b], { maxDistance: 7 });
  assert.deepEqual(result.matched, []);
  assert.deepEqual(result.onlyInBaseline, [{ ...a, nearestNeighborDistance: 8 }]);
  assert.deepEqual(result.onlyInVariant, [{ ...b, nearestNeighborDistance: 8 }]);
  assert.equal(diffPalettes([a], [b], { maxDistance: 8 }).matched.length, 1);
});

test("zero thresholds expose even a one-channel step in a rare color", () => {
  const a = color(10, 0.001);
  const b = color(11, 0.001);
  const result = diffPalettes([a], [b], { maxDistance: 0, minReportShare: 0 });
  assert.deepEqual(result.onlyInBaseline, [{ ...a, nearestNeighborDistance: 1 }]);
  assert.deepEqual(result.onlyInVariant, [{ ...b, nearestNeighborDistance: 1 }]);
});

test("the default radius includes 12 and excludes 13 in Euclidean RGB", () => {
  const a = color(10, 0.4, 10, 10);
  const on = color(14, 0.1, 18, 18);
  const beyond = color(13, 0.2, 14, 22);
  const result = diffPalettes([a], [beyond, on]);
  assert.deepEqual(result.matched, [{ baseline: a, variant: on, distance: 12 }]);
  assert.deepEqual(result.onlyInVariant, [{ ...beyond, nearestNeighborDistance: 13 }]);
  assert.equal(diffPalettes([a], [beyond]).matched.length, 0);
});

test("pick the first nearest color, consume it once, and count matched shares separately", () => {
  const baseline = [color(30, 0.5), color(28, 0.25), color(29, 0.25)];
  const variant = [color(26, 0.125), color(34, 0.5), color(100, 0.375)];
  assert.deepEqual(diffPalettes(baseline, variant), {
    matched: [
      { baseline: baseline[0], variant: variant[0], distance: 4 },
      { baseline: baseline[1], variant: variant[1], distance: 6 },
    ],
    onlyInBaseline: [],
    onlyInVariant: [{ ...variant[2], nearestNeighborDistance: 70 }],
    baselineMatchedShare: 0.75,
    variantMatchedShare: 0.625,
  });
  const reverse = diffPalettes(variant, baseline);
  assert.deepEqual(reverse.onlyInVariant, []);
  assert.deepEqual(reverse.onlyInBaseline, [{ ...variant[2], nearestNeighborDistance: 70 }]);
});

test("sort missing colors by share, including the reporting floor on either side", () => {
  const colors = [color(10, 0.005), color(20, 0.004), color(30, 0.5)];
  const expected = [colors[2], colors[0]].map((c) => ({ ...c, nearestNeighborDistance: Infinity }));
  assert.deepEqual(diffPalettes(colors, []).onlyInBaseline, expected);
  assert.deepEqual(diffPalettes([], colors).onlyInVariant, expected);
  const options = { minReportShare: 0.5 };
  assert.deepEqual(diffPalettes(colors, [], options).onlyInBaseline, expected.slice(0, 1));
  assert.deepEqual(diffPalettes([], colors, options).onlyInVariant, expected.slice(0, 1));
});

test("a consumed neighbor exactly at the jitter cutoff is still reported", () => {
  const a = color(20, 0.5);
  const b = color(32, 0.5);
  const missing = [{ ...b, nearestNeighborDistance: 12 }];
  assert.deepEqual(diffPalettes([a, b], [a]).onlyInBaseline, missing);
  assert.deepEqual(diffPalettes([a], [a, b]).onlyInVariant, missing);
});

test("an unbounded radius still needs an available color", () => {
  const a = color(10, 1);
  const result = diffPalettes([a], [], { maxDistance: Infinity });
  assert.deepEqual(result.matched, []);
  assert.deepEqual(result.onlyInBaseline, [{ ...a, nearestNeighborDistance: Infinity }]);
});

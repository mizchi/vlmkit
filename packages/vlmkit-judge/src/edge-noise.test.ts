import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { edgeOnlyDelta } from "./edge-noise.ts";

const image = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8Array(width * height * 4).fill(128),
});

function compare(rows: number[][]) {
  const height = rows.length;
  const width = rows[0]!.length;
  const before = image(width, height);
  const after = image(width, height);
  rows.flat().forEach((change, i) => {
    after.data[4 * i] += change;
  });
  return edgeOnlyDelta(before, after, { x: 0, y: 0, width, height });
}

test("a signed imbalance of exactly one half is not edge noise", () => {
  // Changing just red makes all the channel averages thirds.
  assert.deepEqual(compare([[3, -8, -1]]), { max: 8, edgeOnly: false });
  assert.equal(compare([[30, -80, -9]]).edgeOnly, true);
});

test("a blurred peak of exactly 40% of the raw peak is not edge noise", () => {
  assert.deepEqual(compare([[9, -7, 10]]), { max: 10, edgeOnly: false });
  assert.equal(compare([[90, -72, 100]]).edgeOnly, true);
});

test("only RGB deltas inside the overlap count, with each image's own row stride", () => {
  const a = image(4, 5);
  const b = image(6, 4);
  a.data.set([128, 8, 128, 128], (2 * a.width + 2) * 4);
  b.data.set([128, 128, 248, 0], (2 * b.width + 3) * 4);
  b.data[0] = 0;
  a.data[4 * 4 * a.width] = 0;
  b.data[4 * (2 * b.width + 4)] = 0;
  const region = { x: 2, y: 2, width: 6, height: 6 };
  assert.deepEqual(edgeOnlyDelta(a, b, region), { max: 120, edgeOnly: false });
  assert.deepEqual(edgeOnlyDelta(b, a, region), { max: 120, edgeOnly: false });
  assert.deepEqual(edgeOnlyDelta(a, b, { x: -1, y: -1, width: 2, height: 2 }), { max: 128, edgeOnly: false });
  assert.deepEqual(edgeOnlyDelta(a, b, { ...region, x: 7 }), { max: 0, edgeOnly: false });
  assert.deepEqual(edgeOnlyDelta(a, b, { ...region, y: 7 }), { max: 0, edgeOnly: false });
});

test("equal channel sums retain the peak colour change and ignore alpha", () => {
  const a = image(1, 1);
  const b = image(1, 1);
  b.data.set([130, 135, 119, 0]);
  assert.deepEqual(edgeOnlyDelta(a, b, { x: 0, y: 0, width: 1, height: 1 }), { max: 9, edgeOnly: false });
});

test("balanced edges blur away but a band of solid colour stays visible in a 5 by 5 window", () => {
  const bars = Array.from({ length: 9 }, () => [0, 0, 80, -80, 0, 0, 80, -80, 0]);
  assert.deepEqual(compare(bars), { max: 80, edgeOnly: true });
  const blocks = bars.map(() => [80, 80, 80, 80, 0, -80, -80, -80, -80]);
  assert.equal(compare(blocks).edgeOnly, false);
  assert.equal(compare(blocks[0]!.map((v) => Array(9).fill(v))).edgeOnly, false);
});

test("a corner averages only the pixels available inside the region", () => {
  // Only the upper-right window crosses the threshold. Its mean is +50.
  assert.equal(
    compare([
      [-50, -50, 100, 100],
      [-50, -50, 100, 100],
      [-50, -50, 100, 100],
      [-50, -50, -50, -50],
    ]).edgeOnly,
    false,
  );

  // Four bright pixels fill 4/9 of the lower-right window. The darker pixels are dispersed.
  const rows = Array.from({ length: 9 }, (_, y) =>
    Array.from({ length: 9 }, (_, x) => (x >= 7 && y >= 7 ? 100 : x === 2 && y < 4 ? -100 : 0)),
  );
  assert.equal(compare(rows).edgeOnly, false);
  rows[7]![7] = 0;
  assert.equal(compare(rows).edgeOnly, true);
});

test("the last row still has three rows in its window", () => {
  const rows = [0, 0, 0, -100, 50, 50].map((v) => [v]);
  assert.equal(compare(rows).edgeOnly, true);
});

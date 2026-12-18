import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { clampBox, fitToBudget, toViewBox, viewBoxToOriginal, zoomSize } from "./zoom-geometry.ts";

const view = { width: 25, height: 50 };

test("normalized half pixels reach the same rounding boundary as explicit pixel coordinates", () => {
  const pixels = { x1: 14.5, y1: 3.5, x2: 19.5, y2: 30.5 };
  const box = toViewBox({ x1: 580, y1: 70, x2: 780, y2: 610 }, view, "normalized");
  assert.deepEqual(clampBox(box, view), { ok: true, box: { x1: 15, y1: 4, x2: 20, y2: 31 } });
  assert.deepEqual(box, toViewBox(pixels, view, "pixels"));
});

test("round before checking for zero area and clamp all four edges", () => {
  assert.deepEqual(clampBox({ x1: 2.4, y1: 3.4, x2: 9.4, y2: 19.4 }, view), {
    ok: true,
    box: { x1: 2, y1: 3, x2: 9, y2: 19 },
  });
  assert.deepEqual(clampBox({ x1: -5, y1: -4, x2: 28, y2: 56 }, view), {
    ok: true,
    box: { x1: 0, y1: 0, x2: 25, y2: 50 },
  });
  for (const box of [
    { x1: 1, y1: 5.9, x2: 20, y2: 6.2 },
    { x1: 0, y1: 1, x2: 0, y2: 5 },
    { x1: 26, y1: 3, x2: 30, y2: 6 },
    { x1: 2, y1: 9, x2: 7, y2: 4 },
  ]) {
    const result = clampBox(box, view);
    assert.equal(result.ok, false);
    assert.match(result.reason, /invalid region.*25x50/);
  }
  assert.deepEqual(clampBox({ x1: 0, y1: 0, x2: Infinity, y2: 2 }, view), {
    ok: false,
    reason: "coordinates must be numbers",
  });
});

test("round a crop outward on both axes without growing exact pixel boundaries", () => {
  const box = { x1: 7, y1: 3, x2: 9, y2: 7 };
  assert.deepEqual(viewBoxToOriginal(box, { width: 14, height: 14 }, { width: 122, height: 58 }), {
    x1: 61,
    y1: 12,
    x2: 79,
    y2: 29,
  });
  assert.deepEqual(viewBoxToOriginal(box, { width: 14, height: 14 }, { width: 58, height: 122 }), {
    x1: 29,
    y1: 26,
    x2: 38,
    y2: 61,
  });
  assert.deepEqual(viewBoxToOriginal({ x1: 3, y1: 3, x2: 6, y2: 6 }, view, { width: 30, height: 60 }), {
    x1: 3,
    y1: 3,
    x2: 8,
    y2: 8,
  });
});

test("projection keeps at least one pixel at either edge even for a box beyond the view", () => {
  const original = { width: 100, height: 200 };
  assert.deepEqual(viewBoxToOriginal({ x1: -3, y1: -4, x2: 0, y2: 0 }, view, original), {
    x1: 0,
    y1: 0,
    x2: 1,
    y2: 1,
  });
  assert.deepEqual(viewBoxToOriginal({ x1: 25, y1: 51, x2: 28, y2: 54 }, view, original), {
    x1: 99,
    y1: 199,
    x2: 100,
    y2: 200,
  });
});

test("fit keeps a small image at 1:1 while zoom enlarges it up to either limit", () => {
  const budget = { maxEdge: 100, maxPixels: 4000 };
  assert.deepEqual(fitToBudget(view, budget), view);
  assert.deepEqual(zoomSize(view, budget), { width: 44, height: 89 });
  assert.deepEqual(zoomSize({ width: 17, height: 3 }, budget), { width: 100, height: 17 });
  assert.deepEqual(fitToBudget({ width: 180, height: 90 }, budget), { width: 89, height: 44 });
  assert.deepEqual(fitToBudget({ width: 22, height: 10 }, { maxEdge: 15, maxPixels: 1000 }), { width: 15, height: 6 });
});

test("the default zoom fits both the 1568px edge and 1,150,000px area limits", () => {
  assert.deepEqual(zoomSize({ width: 4, height: 1 }), { width: 1568, height: 392 });
  assert.deepEqual(zoomSize({ width: 23, height: 20 }), { width: 1150, height: 1000 });
  // At this aspect ratio the area limit puts the long edge just below 1222px.
  assert.deepEqual(zoomSize({ width: 87, height: 67 }), { width: 1221, height: 941 });
});

test("a one-pixel minimum on the short edge cannot overdraw the pixel budget", () => {
  const budget = { maxEdge: 1000, maxPixels: 10 };
  assert.deepEqual(fitToBudget({ width: 1000, height: 1 }, budget), { width: 10, height: 1 });
  assert.deepEqual(zoomSize({ width: 1, height: 1000 }, budget), { width: 1, height: 10 });
});

test("both size calculations reject invalid dimensions and budgets too small for one pixel", () => {
  for (const size of [fitToBudget, zoomSize]) {
    assert.throws(() => size({ width: 0, height: 20 }), RangeError);
    assert.throws(() => size({ width: 20, height: NaN }), RangeError);
    assert.throws(() => size(view, { maxEdge: 0, maxPixels: 10 }), RangeError);
    assert.throws(() => size(view, { maxEdge: 10, maxPixels: 0 }), /at least one pixel/);
  }
});

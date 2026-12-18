import { deepStrictEqual, ok, strictEqual } from "node:assert";
import { describe, it } from "vite-plus/test";
import { classifyRegion, kindLabel, kindsCanPair, type ComponentKindInfo } from "./component-classify.ts";

/** Build an RGBA buffer via a per-pixel color function. */
function image(width: number, height: number, colorAt: (x: number, y: number) => [number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colorAt(x, y);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 0xff;
    }
  }
  return data;
}

const full = (w: number, h: number) => ({ top: 0, left: 0, width: w, height: h });

describe("classifyRegion", () => {
  it("includes two-pixel rules on either axis but not a three-pixel square", () => {
    const blank = image(5, 5, () => [0, 0, 0]);
    for (const box of [full(2, 5), full(5, 2)]) {
      deepStrictEqual(classifyRegion(blank, 5, box), { kind: "hairline", confident: true });
    }
    strictEqual(classifyRegion(blank, 5, full(3, 3)).kind, "solid");
  });

  it("preserves single-pixel ink strokes when the region exceeds the sampling budget", () => {
    const data = image(400, 400, (x) => (x % 2 ? [255, 255, 255] : [0, 0, 0]));
    deepStrictEqual(classifyRegion(data, 400, full(400, 400)), { kind: "text", confident: true });
  });

  it("samples a thin ink band in a wide strip without giving it a confident pairing veto", () => {
    // The budget allows nine evenly spaced rows including both ends. Only row 6
    // of the two ink rows falls on that grid, giving 1/9 hard edges.
    const data = image(4800, 12, (x, y) => ((y === 5 || y === 6) && x % 2 ? [0, 0, 0] : [255, 255, 255]));
    deepStrictEqual(classifyRegion(data, 4800, full(4800, 12)), { kind: "text", confident: false });
  });

  it("keeps a component pair when a one-pixel shift moves ink onto the sampled rows", () => {
    const label = (firstRow: number) => {
      const data = image(1000, 80, (x, y) =>
        x % 2 && y >= firstRow && y < firstRow + 20 && (y - firstRow) % 2 === 0 ? [255, 255, 255] : [14, 165, 233],
      );
      return classifyRegion(data, 1000, full(1000, 80));
    };
    ok(kindsCanPair(label(1), label(2)));
  });

  it("separates a solid label from a confident solid at 85% and 92% coverage", () => {
    const block = (coverage: number) => {
      const data = image(10, 10, (x, y) => [y * 10 + x < 100 - coverage ? 16 : 0, 0, 0]);
      return classifyRegion(data, 10, full(10, 10));
    };
    deepStrictEqual(block(84), { kind: "mixed", confident: false });
    deepStrictEqual(block(85), { kind: "solid", confident: false });
    deepStrictEqual(block(91), { kind: "solid", confident: false });
    deepStrictEqual(block(92), { kind: "solid", confident: true });
  });

  it("a second soft edge per 100 adjacent pairs removes solid confidence", () => {
    const block = (second: boolean) => {
      const data = image(101, 3, (x) => [0, x === 0 || (second && x === 100) ? 16 : 0, 0]);
      return classifyRegion(data, 101, full(101, 3));
    };
    deepStrictEqual(block(false), { kind: "solid", confident: true });
    deepStrictEqual(block(true), { kind: "solid", confident: false });
  });

  it("requires a jump greater than 48 in any one channel", () => {
    for (const channel of [0, 1, 2]) {
      const stripes = (jump: number) => {
        const data = image(5, 4, (x) => {
          const rgb: [number, number, number] = [0, 0, 0];
          if (x % 2) rgb[channel] = jump;
          return rgb;
        });
        return classifyRegion(data, 5, full(5, 4));
      };
      strictEqual(stripes(48).kind, "mixed");
      deepStrictEqual(stripes(49), { kind: "text", confident: true });
    }
  });

  it("uses 8 and 13 hard edges per 100 adjacent pairs for text and confidence", () => {
    const strokes = (edges: number, split: boolean) => {
      const data = image(101, 3, (x) => {
        if (split && x >= 50) return [32, 0, 0];
        return [x < edges && (edges - x) % 2 ? 64 : 0, 0, 0];
      });
      return classifyRegion(data, 101, full(101, 3));
    };
    strictEqual(strokes(7, false).kind, "solid");
    strictEqual(strokes(7, true).kind, "mixed");
    for (const split of [true, false]) {
      deepStrictEqual(strokes(8, split), { kind: "text", confident: false });
      deepStrictEqual(strokes(12, split), { kind: "text", confident: false });
      deepStrictEqual(strokes(13, split), { kind: "text", confident: true });
    }
  });

  it("requires both colour diversity and low dominance for an image", () => {
    const swatches = (dominant: number, distinct: number) => {
      // One hundred pixels, with RGB steps small enough to avoid hard edges.
      const data = image(4, 25, (x, y) => {
        const i = y * 4 + x;
        const k = i < dominant ? 0 : 1 + ((i - dominant) % (distinct - 1));
        return [(k % 4) * 16, ((k >> 2) % 4) * 16, (k >> 4) * 16];
      });
      return classifyRegion(data, 4, full(4, 25));
    };
    strictEqual(swatches(49, 23).kind, "mixed");
    strictEqual(swatches(50, 24).kind, "mixed");
    deepStrictEqual(swatches(49, 24), { kind: "image", confident: false });
    deepStrictEqual(swatches(39, 39), { kind: "image", confident: false });
    deepStrictEqual(swatches(40, 40), { kind: "image", confident: false });
    deepStrictEqual(swatches(39, 40), { kind: "image", confident: true });
  });

  it("classifies a 1px rule as hairline", () => {
    const data = image(100, 1, () => [200, 200, 200]);
    strictEqual(classifyRegion(data, 100, full(100, 1)).kind, "hairline");
  });

  it("classifies a uniform block as confident solid", () => {
    const data = image(80, 40, () => [14, 165, 233]);
    const info = classifyRegion(data, 80, full(80, 40));
    strictEqual(info.kind, "solid");
    ok(info.confident);
  });

  it("classifies ink runs on a background as text", () => {
    // 4px-wide "glyph" strokes with 4px gaps on white — high transition
    // density, dominant white background.
    const data = image(200, 16, (x, y) => (y >= 3 && y <= 12 && x % 8 < 3 ? [40, 40, 40] : [255, 255, 255]));
    const info = classifyRegion(data, 200, full(200, 16));
    strictEqual(info.kind, "text");
    ok(info.confident);
  });

  it("classifies an ink-tight crop (no majority background) as text", () => {
    // Extractor bboxes hug the glyphs: ink can outweigh background.
    const data = image(98, 15, (x) => (x % 7 < 4 ? [60, 60, 60] : [255, 255, 255]));
    strictEqual(classifyRegion(data, 98, full(98, 15)).kind, "text");
  });

  it("classifies a many-color gradient as image", () => {
    const data = image(120, 120, (x, y) => [(x * 2) % 256, (y * 2) % 256, ((x + y) * 3) % 256]);
    const info = classifyRegion(data, 120, full(120, 120));
    strictEqual(info.kind, "image");
    ok(info.confident);
  });

  it("classifies a solid block with a small label as non-solid without confident-solid", () => {
    // CTA-like: 85%+ blue with a white word — must not be a CONFIDENT
    // solid (the gate must not fire against its text pairing).
    const data = image(120, 40, (x, y) =>
      y >= 16 && y <= 24 && x >= 20 && x <= 100 && x % 6 < 3 ? [255, 255, 255] : [14, 165, 233],
    );
    const info = classifyRegion(data, 120, full(120, 40));
    ok(!(info.kind === "solid" && info.confident));
  });

  it("respects the bbox (classifies only the region)", () => {
    // Noise everywhere, solid patch in the middle.
    const data = image(100, 100, (x, y) =>
      x >= 30 && x < 70 && y >= 30 && y < 70 ? [10, 10, 10] : [(x * 37) % 256, (y * 91) % 256, 128],
    );
    const info = classifyRegion(data, 100, { top: 30, left: 30, width: 40, height: 40 });
    strictEqual(info.kind, "solid");
  });
});

describe("kindsCanPair", () => {
  const conf = (kind: ComponentKindInfo["kind"]): ComponentKindInfo => ({ kind, confident: true });
  const unsure = (kind: ComponentKindInfo["kind"]): ComponentKindInfo => ({ kind, confident: false });

  it("blocks confident solid vs confident text", () => {
    strictEqual(kindsCanPair(conf("solid"), conf("text")), false);
    strictEqual(kindsCanPair(conf("image"), conf("solid")), false);
  });

  it("allows same kinds and text vs image", () => {
    strictEqual(kindsCanPair(conf("solid"), conf("solid")), true);
    strictEqual(kindsCanPair(conf("text"), conf("image")), true);
    strictEqual(kindsCanPair(conf("solid"), conf("hairline")), true);
  });

  it("labels uncertain kinds but leaves mixed and absent classifications unlabelled", () => {
    strictEqual(kindLabel(unsure("image")), "[image]");
    strictEqual(kindLabel(unsure("mixed")), "");
    strictEqual(kindLabel(), "");
  });

  it("never gates unconfident or missing classifications", () => {
    strictEqual(kindsCanPair(unsure("solid"), conf("text")), true);
    strictEqual(kindsCanPair(undefined, conf("text")), true);
  });
});

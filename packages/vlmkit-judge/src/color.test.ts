import assert from "node:assert/strict";
import { describe, it } from "vite-plus/test";
import {
  blendColor,
  compositeBackground,
  contrastRatio,
  formatRgb,
  luminanceContrast,
  measureTextContrast,
  parseColor,
  relativeLuminance,
  srgbChannelToLinear,
  textContrastFloor,
  toHex,
} from "./color.ts";

const close = (actual: number, expected: number, digits = 2) =>
  assert.equal(Number(actual.toFixed(digits)), expected, `${actual} ≈ ${expected}`);

describe("parseColor", () => {
  it("distinguishes transparent paint from missing or incomplete colour data", () => {
    assert.deepEqual(parseColor(" transparent "), [0, 0, 0, 0]);
    assert.deepEqual(parseColor(" #AbC "), [170, 187, 204, 1]);
    for (const input of [null, undefined, "prefix#abc", "rgb(12 34)", "rgb(1, 2, invalid)"]) {
      assert.equal(parseColor(input), null);
    }
  });

  it("reads the rgb()/rgba() forms a browser serialises, in every separator style", () => {
    assert.deepEqual(parseColor("rgb(1, 2, 3)"), [1, 2, 3, 1]);
    assert.deepEqual(parseColor("rgba(1, 2, 3, 0.5)"), [1, 2, 3, 0.5]);
    assert.deepEqual(parseColor("rgb(1 2 3 / 0.25)"), [1, 2, 3, 0.25]);
    assert.deepEqual(parseColor("rgba(1 2 3 0.25)"), [1, 2, 3, 0.25]);
  });

  it("rejects embedded colours, malformed components and extra channels", () => {
    for (const input of [
      "color-mix(in srgb, rgb(255, 0, 0), blue)",
      "prefix rgb(1,2,3)",
      "rgb(1,2,3) trailing",
      "rgb(12,broken,34,56)",
      "rgb(12,,34,56)",
      "rgba(1,2,3,0.2,5)",
      "rgb(1px 2 3)",
      "rgb(1x2 3 4)",
      "rgb(1 2 3 /)",
      "rgb(1 2 / 0.5)",
      "rgb(1 2 3 4 5)",
      "rgb(1,2,3,/,0.5)",
      "rgb(1 2 3 / 1.01)",
      "rgb(1 2 -1)",
      "rgb(256 0 0)",
      "rgb(1 2 3 / 50% / 20%)",
    ]) {
      assert.equal(parseColor(input), null, input);
    }
  });

  it("maps percentages to channel and alpha ranges before compositing", () => {
    assert.deepEqual(parseColor("rgb(100% 50% 0% / 25%)"), [255, 127.5, 0, 0.25]);
    assert.deepEqual(parseColor("rgba(1, 2, 3, 50%)"), [1, 2, 3, 0.5]);
    assert.deepEqual(parseColor("rgb( 0  255 12.5/.25 )"), [0, 255, 12.5, 0.25]);
  });

  it("accepts signed decimals and exponents without discarding the exponent", () => {
    assert.deepEqual(parseColor("rgb(+1e1 1.25E+02 .5 / 2e-1)"), [10, 125, 0.5, 0.2]);
  });

  it("reads every hex length an engine might write", () => {
    assert.deepEqual(parseColor("#fff"), [255, 255, 255, 1]);
    assert.deepEqual(parseColor("#0008"), [0, 0, 0, 136 / 255]);
    assert.deepEqual(parseColor("#1a73e8"), [26, 115, 232, 1]);
    assert.deepEqual(parseColor("#1a73e880"), [26, 115, 232, 128 / 255]);
  });

  it("refuses colours only a renderer can resolve, instead of guessing", () => {
    for (const s of ["oklch(0.7 0.1 250)", "lab(50 10 10)", "red", "color-mix(in srgb, red, blue)", ""]) {
      assert.equal(parseColor(s), null, s);
    }
  });
});

it("toHex clamps, rounds and zero-pads the three colour channels, dropping alpha", () => {
  assert.equal(toHex([-1, 9.6, 300, 0.4]), "#000aff");
  assert.equal(toHex([4.4, 15.5, 255]), "#0410ff");
});

describe("contrastRatio", () => {
  it("matches WCAG's own reference values", () => {
    close(contrastRatio([0, 0, 0], [255, 255, 255]), 21);
    close(contrastRatio([255, 255, 255], [255, 255, 255]), 1);
    // #777 on white is the textbook near-miss: just under 4.5.
    close(contrastRatio([0x77, 0x77, 0x77], [255, 255, 255]), 4.48);
  });

  it("gives the same contrast for red on blue and blue on red", () => {
    // Pure red and blue have relative luminances of 0.2126 and 0.0722.
    const red = [255, 0, 0] as const;
    const blue = [0, 0, 255] as const;
    const ratio = contrastRatio(red, blue);
    close(ratio, 2.15);
    assert.equal(contrastRatio(blue, red), ratio);
  });
  it("is luminanceContrast over the two relative luminances", () => {
    const a = [30, 90, 200] as const;
    const b = [250, 240, 180] as const;
    assert.equal(contrastRatio(a, b), luminanceContrast(relativeLuminance(a), relativeLuminance(b)));
    assert.equal(luminanceContrast(0.2, 0.7), luminanceContrast(0.7, 0.2));
  });
});

describe("relativeLuminance", () => {
  it("uses the linear branch through 0.03928 and the power curve just above it", () => {
    // Fractional channels after blending can land between the WCAG and IEC breakpoints.
    close(srgbChannelToLinear(10.0164), 0.003040247678, 12);
    close(srgbChannelToLinear(10.1), 0.00306492066, 12);
  });

  it("gives the same answer with IEC's 0.04045 threshold as with WCAG's 0.03928, on every 8-bit channel", () => {
    // Why the copies that used IEC's threshold could be replaced exactly: the two linearisations
    // only disagree for a channel in (0.03928, 0.04045] of 255, i.e. 10.02-10.31, and no 8-bit
    // value lies there. asset-check.ts (IEC) and the WCAG copies were one formula all along.
    const lin = (v: number, threshold: number) => {
      const c = v / 255;
      return c <= threshold ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    for (let v = 0; v <= 255; v++) {
      assert.equal(lin(v, 0.04045), lin(v, 0.03928), `channel ${v}`);
      assert.equal(
        relativeLuminance([v, v, v]),
        0.2126 * lin(v, 0.04045) + 0.7152 * lin(v, 0.04045) + 0.0722 * lin(v, 0.04045),
        `grey ${v}`,
      );
    }
  });
});

describe("compositeBackground", () => {
  it("weights all three foreground channels over a non-white background", () => {
    assert.deepEqual(
      compositeBackground([
        [100, 80, 60, 0.25],
        [20, 40, 100, 1],
      ]),
      [40, 50, 90],
    );
  });

  it("stops at the first opaque layer, as the page's own walk does", () => {
    assert.deepEqual(
      compositeBackground([
        [0, 0, 0, 0.5],
        [0, 0, 255, 1],
        [255, 0, 0, 1],
      ]),
      [0, 0, 127.5],
    );
  });

  it("paints what is left over white", () => {
    assert.deepEqual(compositeBackground([[0, 0, 0, 0.5]]), [127.5, 127.5, 127.5]);
    assert.deepEqual(compositeBackground([]), [255, 255, 255]);
  });
});

describe("textContrastFloor", () => {
  it("is 3 for large text and 4.5 otherwise", () => {
    assert.deepEqual(textContrastFloor(24, 400), { large: true, floor: 3 });
    assert.deepEqual(textContrastFloor(23.99, 400), { large: false, floor: 4.5 });
    assert.deepEqual(textContrastFloor(18.66, 700), { large: true, floor: 3 });
    assert.deepEqual(textContrastFloor(18.66, 699), { large: false, floor: 4.5 });
    assert.deepEqual(textContrastFloor(18.65, 700), { large: false, floor: 4.5 });
    assert.deepEqual(textContrastFloor(18.66, 400), { large: false, floor: 4.5 });
    assert.deepEqual(textContrastFloor(13, 900), { large: false, floor: 4.5 });
  });
});

describe("measureTextContrast", () => {
  it("uses the regular-text floor for 20px text with no specified weight", () => {
    const text = measureTextContrast({ color: [0, 0, 0, 1], backgrounds: [], fontSizePx: 20 });
    assert.equal(text.floor, 4.5);
  });

  it("fades the text by its inherited opacity before measuring", () => {
    const opaque = measureTextContrast({ color: [0, 0, 0, 1], backgrounds: [[255, 255, 255, 1]] });
    const faded = measureTextContrast({ color: [0, 0, 0, 1], backgrounds: [[255, 255, 255, 1]], opacity: 0.3 });
    close(opaque.ratio, 21);
    assert.ok(faded.ratio < 4.5, String(faded.ratio));
    assert.equal(formatRgb(faded.fg), "rgb(179, 179, 179)");
  });

  it("blends the same way as the page's blendColor", () => {
    assert.deepEqual(blendColor([255, 255, 255], [0, 0, 0, 0.25]), [191.25, 191.25, 191.25]);
  });
});

import { PNG } from "pngjs";

export interface JudgeRegion {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Accepts "x,y,WxH" and "x,y,w,h"; also tolerates the kickback shape
 * "(x,y) WxH" so residual lines can be pasted with minimal editing.
 */
export function parseRegionSpec(spec: string): JudgeRegion {
  const normalized = spec.replace(/[()]/g, " ").trim();
  const m = normalized.match(/^(-?\d+)\s*,\s*(-?\d+)[\s,]+(\d+)\s*[x,]\s*(\d+)$/);
  if (!m) throw new Error(`Bad region "${spec}" — expected "x,y,WxH" (e.g. "505,865,98x15")`);
  const [, x, y, w, h] = m;
  return { left: Number(x), top: Number(y), width: Number(w), height: Number(h) };
}

/** Mean per-channel absolute delta over the region (0..255). */
export function measureRegionDelta(
  a: { data: Uint8Array; width: number; height: number },
  b: { data: Uint8Array; width: number; height: number },
  region: JudgeRegion,
): number {
  let sum = 0;
  let n = 0;
  for (let y = region.top; y < region.top + region.height; y++) {
    for (let x = region.left; x < region.left + region.width; x++) {
      if (y < 0 || x < 0 || y >= a.height || y >= b.height || x >= a.width || x >= b.width) continue;
      const i = (y * a.width + x) * 4;
      const j = (y * b.width + x) * 4;
      sum +=
        Math.abs(a.data[i]! - b.data[j]!) +
        Math.abs(a.data[i + 1]! - b.data[j + 1]!) +
        Math.abs(a.data[i + 2]! - b.data[j + 2]!);
      n += 3;
    }
  }
  return n === 0 ? 0 : sum / n;
}

const PAIR_SEPARATOR = 8;

/** Stack the region's crop from A above the crop from B, gray bar between. */
export function buildPairImage(
  a: { data: Uint8Array; width: number; height: number },
  b: { data: Uint8Array; width: number; height: number },
  region: JudgeRegion,
  pad = 8,
): PNG {
  const crop = (src: { data: Uint8Array; width: number; height: number }): PNG => {
    const x1 = Math.max(0, region.left - pad);
    const y1 = Math.max(0, region.top - pad);
    const x2 = Math.min(src.width, region.left + region.width + pad);
    const y2 = Math.min(src.height, region.top + region.height + pad);
    const w = Math.max(1, x2 - x1);
    const h = Math.max(1, y2 - y1);
    const out = new PNG({ width: w, height: h });
    out.data.fill(0xff);
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const si = ((y1 + dy) * src.width + (x1 + dx)) * 4;
        const di = (dy * w + dx) * 4;
        out.data[di] = src.data[si]!;
        out.data[di + 1] = src.data[si + 1]!;
        out.data[di + 2] = src.data[si + 2]!;
        out.data[di + 3] = 0xff;
      }
    }
    return out;
  };
  const ca = crop(a);
  const cb = crop(b);
  const width = Math.max(ca.width, cb.width);
  const pair = new PNG({ width, height: ca.height + PAIR_SEPARATOR + cb.height });
  pair.data.fill(0xff);
  const blit = (src: PNG, yOff: number) => {
    for (let dy = 0; dy < src.height; dy++) {
      src.data.copy(pair.data, (yOff + dy) * width * 4, dy * src.width * 4, (dy + 1) * src.width * 4);
    }
  };
  blit(ca, 0);
  for (let dy = 0; dy < PAIR_SEPARATOR; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const o = ((ca.height + dy) * width + dx) * 4;
      pair.data[o] = 0x80;
      pair.data[o + 1] = 0x80;
      pair.data[o + 2] = 0x80;
      pair.data[o + 3] = 0xff;
    }
  }
  blit(cb, ca.height + PAIR_SEPARATOR);
  return pair;
}

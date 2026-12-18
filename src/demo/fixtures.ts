import { diffA11yTrees, parsePlaywrightA11ySnapshot } from "@mizchi/vlmkit-core/a11y-semantic.ts";
import type { A11yNode } from "@mizchi/vlmkit-core/types.ts";

export type Rect = { x: number; y: number; w: number; h: number; r: number; g: number; b: number };

export function createPng(regions: Rect[]) {
  const width = 320;
  const height = 200;
  const bg = { r: 245, g: 245, b: 250 };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg.r;
    data[i * 4 + 1] = bg.g;
    data[i * 4 + 2] = bg.b;
    data[i * 4 + 3] = 255;
  }
  for (const r of regions) {
    for (let y = r.y; y < Math.min(r.y + r.h, height); y++) {
      for (let x = r.x; x < Math.min(r.x + r.w, width); x++) {
        const i = (y * width + x) * 4;
        data[i] = r.r;
        data[i + 1] = r.g;
        data[i + 2] = r.b;
        data[i + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

export const HEADER: Rect[] = [
  { x: 0, y: 0, w: 320, h: 32, r: 36, g: 41, b: 46 },
  { x: 8, y: 8, w: 60, h: 16, r: 88, g: 166, b: 255 },
  { x: 80, y: 10, w: 30, h: 12, r: 200, g: 200, b: 210 },
  { x: 118, y: 10, w: 30, h: 12, r: 200, g: 200, b: 210 },
  { x: 156, y: 10, w: 30, h: 12, r: 200, g: 200, b: 210 },
];
export const HEADING: Rect[] = [{ x: 40, y: 45, w: 180, h: 20, r: 30, g: 30, b: 30 }];

export function diffTrees(base: A11yNode, snapshot: A11yNode, id = "p") {
  return diffA11yTrees(
    parsePlaywrightA11ySnapshot(id, id, { ...base }),
    parsePlaywrightA11ySnapshot(id, id, { ...snapshot }),
  );
}

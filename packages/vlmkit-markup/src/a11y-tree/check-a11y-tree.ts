/**
 * `vlmkit check a11y tree`: judge a `vlmkit-a11y/1` tree and its frame. No browser.
 *
 * Four rules over one tree, each the question a DOM gate asks of a page, asked of whatever
 * platform wrote the tree:
 *
 *   unlabelled-control   an operable node announced as nothing (WCAG 4.1.2)
 *   unreachable-content  named content past the viewport with nothing that scrolls to it
 *   contrast-below-aa    text under 4.5:1 / 3:1, measured on the frame's pixels (1.4.3)
 *   target-undersized    an operable node under 24 units on its shorter side (2.5.8)
 *
 * The judging is `@mizchi/vlmkit-judge/a11y-tree.ts`; the touch floor is `check a11y
 * touch`'s own policy (`analyzeA11yTouch`), fed the tree's operable nodes, so the two gates
 * cannot disagree about a 24px target.
 */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { decodePng } from "@mizchi/vlmkit-core/png-utils.ts";
import { UsageError } from "@mizchi/vlmkit-core/cli-error.ts";
import { parseA11yTree, type RgbaFrame } from "@mizchi/vlmkit-judge/a11y-tree.ts";
import { touchPolicy } from "../markup-core-a11y-touch.ts";
import type { WcagTouchLevel } from "../touch-policy.ts";
import { judgeA11yTree, type CheckA11yTreeReport } from "./tree-measurement.ts";
export { allowKey, type CheckA11yTreeReport } from "./tree-measurement.ts";

export interface CheckA11yTreeOptions {
  /** The tree file. */
  source: string;
  /** Frame PNG; default: the tree's own `frame`, relative to the tree file. */
  image?: string;
  level?: WcagTouchLevel;
  allow?: string[];
}

export async function runCheckA11yTree(options: CheckA11yTreeOptions): Promise<CheckA11yTreeReport> {
  const treePath = resolve(options.source);
  let text: string;
  try {
    text = await readFile(treePath, "utf8");
  } catch (error) {
    throw new UsageError(`cannot read ${options.source}: ${(error as Error).message}`);
  }
  const tree = parseA11yTree(text);
  const framePath = options.image ? resolve(options.image) : tree.frame ? resolve(dirname(treePath), tree.frame) : null;
  let frame: RgbaFrame | undefined;
  if (framePath) {
    try {
      frame = await decodePng(framePath);
    } catch (error) {
      throw new UsageError(`cannot read the frame ${framePath}: ${(error as Error).message}`);
    }
  }
  return judgeA11yTree(
    tree,
    { source: options.source, framePath, frame, level: options.level, allow: options.allow },
    touchPolicy,
  );
}

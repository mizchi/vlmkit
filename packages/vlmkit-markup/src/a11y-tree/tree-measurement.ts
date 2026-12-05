import {
  isInteractive,
  judgeUnlabelledControls,
  judgeUnreachableContent,
  measurePixelContrast,
  type A11yNode,
  type A11yTree,
  type PixelContrastReport,
  type RgbaFrame,
  type UnlabelledControl,
  type UnreachableContent,
} from "@mizchi/vlmkit-judge/a11y-tree.ts";
import { parseSelectorAllowRules, selectorAllowFilter } from "@mizchi/vlmkit-judge/allow.ts";
import { analyzeTouchSamples, type TouchTargetFinding } from "../a11y-touch-measurement.ts";
import type { TouchPolicy, WcagTouchLevel } from "../touch-policy.ts";

export interface CheckA11yTreeReport {
  source: string;
  platform: string;
  frame: string | null;
  viewport: { width: number; height: number };
  inspected: { nodes: number; interactive: number; text: number };
  unlabelled: UnlabelledControl[];
  unreachable: UnreachableContent[];
  /** Null when there is no frame: contrast was not measured, which the report says. */
  contrast: PixelContrastReport | null;
  touch: {
    level: WcagTouchLevel;
    required: number;
    failures: TouchTargetFinding[];
    /** Under the floor and excused by the criterion's own spacing exception — listed, not dropped. */
    wcagExempt: TouchTargetFinding[];
    /** Under the floor, inside an operable ancestor that meets it — judged as that ancestor. */
    enclosed: Array<{ path: string; name: string; by: string }>;
  };
  allowed: { selector: string; reason: string }[];
  unusedAllow: string[];
}

/** What `--allow` matches against: the node's path and its quoted name. */
export const allowKey = (path: string, name: string | undefined): string => `${path} "${name ?? ""}"`;

export function judgeA11yTree(
  tree: A11yTree,
  evidence: {
    source: string;
    framePath: string | null;
    frame?: RgbaFrame;
    level?: WcagTouchLevel;
    allow?: readonly string[];
  },
  policy: TouchPolicy,
): CheckA11yTreeReport {
  const { source, framePath, frame, level = "AA", allow } = evidence;
  let contrast = frame ? measurePixelContrast(tree, frame) : null;
  const byPath = new Map(tree.nodes.map((n) => [n.path, n]));
  const nameOf = (path: string) => byPath.get(path)?.name;
  const filter = selectorAllowFilter(parseSelectorAllowRules(allow ?? []));
  const keep = (path: string) => filter.keep(allowKey(path, nameOf(path)));

  const operable = tree.nodes.filter(
    (n: A11yNode) => isInteractive(n) && n.states?.disabled !== true && n.states?.hidden !== true,
  );
  // A small control inside an operable ancestor that already meets the floor is not the only
  // target: ofc-app's "Place in Top" button is 17px tall, and the 35px row around it takes the
  // same tap. Listed as enclosed, not judged — the ancestor is judged in its place.
  const floor = policy(level, []).required;
  const minSide = (n: A11yNode) => Math.min(n.rect.width, n.rect.height);
  const enclosing = (n: A11yNode) =>
    operable.find((a) => a !== n && n.path.startsWith(`${a.path}>`) && minSide(a) >= floor);
  const enclosed = operable
    .filter((n) => minSide(n) < floor && enclosing(n))
    .map((n) => ({ path: n.path, name: n.name ?? "", by: enclosing(n)!.path }));
  const judged = operable.filter((n) => !enclosed.some((e) => e.path === n.path));
  const touch = analyzeTouchSamples(
    judged.map((n) => ({
      path: n.path,
      tag: n.role,
      text: n.name ?? "",
      bbox: { x: n.rect.left, y: n.rect.top, width: n.rect.width, height: n.rect.height },
    })),
    level,
    policy,
  );
  const unlabelled = judgeUnlabelledControls(tree).filter((f) => keep(f.path));
  const unreachable = judgeUnreachableContent(tree).filter((f) => keep(f.first.path));
  if (contrast) contrast = { ...contrast, failures: contrast.failures.filter((f) => keep(f.path)) };
  const touchFailures = touch.failures.filter((f) => keep(f.path));

  return {
    source,
    platform: tree.platform ?? "unknown",
    frame: framePath,
    viewport: tree.viewport,
    inspected: {
      nodes: tree.nodes.length,
      interactive: operable.length,
      text: contrast ? contrast.samples.length : 0,
    },
    unlabelled,
    unreachable,
    contrast,
    touch: { level, required: touch.required, failures: touchFailures, wcagExempt: touch.wcagExempt, enclosed },
    allowed: filter.allowed,
    unusedAllow: filter.unused(),
  };
}

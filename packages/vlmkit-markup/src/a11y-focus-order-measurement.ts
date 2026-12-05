import type { FocusOrderClassifier } from "./focus-order-policy.ts";
import type { KeyboardDriver } from "./inspect/keyboard-driver.ts";

export interface FocusStep {
  tabIndex: number;
  path: string;
  tag: string;
  text: string;
  bbox: { x: number; y: number; width: number; height: number };
  /** Author `tabindex` attribute value (null = unset / default). */
  tabindexAttr: string | null;
  /**
   * The element (or an ancestor) is `position: fixed` or `sticky`.
   *
   * A pinned element's `y` is its position on SCREEN, not in the document, so a jump into or out of
   * one is not evidence about reading order. Bootstrap's dashboard example puts a
   * `position: fixed` theme switcher near the top of `<body>` and paints it bottom-right, so it is
   * tabbed first and the step to the navbar read as `[reverse] Focus moved up by 662px` — the same
   * shape as a skip link, which is the idiom this pattern comes from.
   *
   * Optional so a caller that built steps by hand (or an older recorded run) still analyses.
   */
  pinned?: boolean;
}

export interface FocusOrderFinding {
  /** "trap" = same element focused twice in a row. */
  /** "reverse" = focus moved backward (negative Δy or Δx in same row). */
  /** "skip-row" = focus skipped down by > 1 visual row at a time. */
  kind: "trap" | "reverse" | "skip-row";
  fromIndex: number;
  toIndex: number;
  message: string;
}

export interface FocusOrderEvidence {
  source: string;
  viewport: { width: number; height: number };
  steps: FocusStep[];
  findings: FocusOrderFinding[];
}

export function focusFindingSeverity({ kind }: FocusOrderFinding): "warn" | "suspect" {
  return kind === "skip-row" ? "warn" : "suspect";
}

export const FOCUS_ORDER_VIEWPORT = { width: 1280, height: 720 } as const;
export const FOCUS_ORDER_MAX_STEPS = 64;
export const FOCUS_ORDER_STATIC_STYLES =
  "*, *::before, *::after { transition: none !important; animation: none !important; }";

export const A11Y_FOCUS_ORDER_SAMPLE_SCRIPT = `
(function focused() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  function shortPath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && parts.length < 5) {
      let p = cur.tagName.toLowerCase();
      if (cur.id) p += "#" + cur.id;
      else if (cur.className && typeof cur.className === "string") {
        const cls = cur.className.trim().split(/\\s+/).slice(0, 2).join(".");
        if (cls) p += "." + cls;
      }
      parts.unshift(p);
      cur = cur.parentElement;
    }
    return parts.join(">");
  }
  const r = el.getBoundingClientRect();
  const text = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || "").trim().slice(0, 60);
  // Whether this element is pinned to the viewport. A fixed or sticky element's y says where it is
  // on screen, which has no relationship to where it sits in the document — so comparing it
  // against an in-flow element's y is comparing two different coordinate spaces.
  let pinned = false;
  for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
    const pos = getComputedStyle(p).position;
    if (pos === "fixed" || pos === "sticky") { pinned = true; break; }
  }
  // Where the element sits in the DOCUMENT, not on the screen. Each Tab scrolls the next element
  // into view, so two successive viewport positions are taken in two different scroll states and a
  // move down a long page reads as a move up: five agents building five different pages reported
  // the same "[reverse] Focus moved up by 424px" for forward moves (2026-09-23). The window's
  // scroll and every scrolled ancestor's are added back, so a list in its own scroller compares in
  // its content's coordinates. A pinned element keeps its screen position; the analyzer already
  // declines to read order across one.
  let sx = 0, sy = 0;
  if (!pinned) {
    sx = window.scrollX; sy = window.scrollY;
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      sx += p.scrollLeft; sy += p.scrollTop;
    }
  }
  return {
    path: shortPath(el),
    tag: el.tagName.toLowerCase(),
    text,
    bbox: { x: r.x + sx, y: r.y + sy, width: r.width, height: r.height },
    tabindexAttr: el.getAttribute("tabindex"),
    pinned,
  };
})()
`;

export type FocusOrderSample = Omit<FocusStep, "tabIndex">;

export interface FocusOrderDriver extends KeyboardDriver {
  sampleFocus(): Promise<FocusOrderSample | null>;
}

export async function collectFocusSteps(driver: FocusOrderDriver, maxSteps: number): Promise<FocusStep[]> {
  const steps: FocusStep[] = [];
  let firstFingerprint: string | null = null;
  for (let i = 0; i < maxSteps; i++) {
    await driver.press("Tab");
    const sample = await driver.sampleFocus();
    if (!sample) break;
    // Cycle detection: path + bbox together. Path alone aliases
    // sibling elements (3 buttons all serialize to "button"), which
    // would false-cycle on the first sibling jump. Bbox makes the
    // fingerprint position-aware.
    const fp = `${sample.path}@${sample.bbox.x.toFixed(0)},${sample.bbox.y.toFixed(0)}`;
    if (firstFingerprint === null) firstFingerprint = fp;
    else if (fp === firstFingerprint && i > 0) break;
    steps.push({ tabIndex: i, ...sample });
  }
  return steps;
}

/**
 * Detect focus-order findings from a captured step sequence. Pure
 * post-process — extracted from `runFocusOrder`. Heuristics are
 * deliberately conservative (24 px / 40 px / 16 px thresholds) to
 * avoid false positives on normal layouts. See the comments inside
 * `runFocusOrder` for the rationale.
 */
export function analyzeFocusOrderSteps(steps: FocusStep[], classify: FocusOrderClassifier): FocusOrderFinding[] {
  const findings: FocusOrderFinding[] = [];
  for (let i = 1; i < steps.length; i++) {
    const prev = steps[i - 1]!;
    const cur = steps[i]!;
    const transition = classify({
      samePath: prev.path === cur.path,
      prev: { x: prev.bbox.x, y: prev.bbox.y, width: prev.bbox.width },
      cur: { x: cur.bbox.x, y: cur.bbox.y },
    });
    if (transition === "ok" || transition === "column-advance") continue;
    // A `reverse` across a viewport-pinned element is not evidence: one of the two `y` values is a
    // screen position and the other a document position. `trap` and `skip-row` are unaffected —
    // a trap is about identity, and a skip-row into a pinned bar is still worth naming.
    // Not silent: the formatter counts the pinned steps from the same list and says the policy
    // applied, because "0 findings" and "1 finding we chose not to make" are different statements.
    if (transition !== "trap" && (prev.pinned || cur.pinned)) continue;
    const dy = cur.bbox.y - prev.bbox.y;
    if (transition === "trap") {
      findings.push({
        kind: "trap",
        fromIndex: i - 1,
        toIndex: i,
        message: `Focus stayed on the same element (\`${cur.path}\`) across two Tab presses.`,
      });
    } else if (transition === "reverse-left") {
      findings.push({
        kind: "reverse",
        fromIndex: i - 1,
        toIndex: i,
        message: `Focus moved left within the same row (from \`${prev.path}\` at x=${prev.bbox.x.toFixed(0)} to \`${cur.path}\` at x=${cur.bbox.x.toFixed(0)}). Visual order is L-to-R; check \`tabindex\` or DOM order.`,
      });
    } else if (transition === "reverse-up") {
      findings.push({
        kind: "reverse",
        fromIndex: i - 1,
        toIndex: i,
        message: `Focus moved up by ${(-dy).toFixed(0)}px (from \`${prev.path}\` at y=${prev.bbox.y.toFixed(0)} to \`${cur.path}\` at y=${cur.bbox.y.toFixed(0)}). Visual order is top-to-bottom; check \`tabindex\` or DOM order.`,
      });
    } else if (transition === "skip-row") {
      findings.push({
        kind: "skip-row",
        fromIndex: i - 1,
        toIndex: i,
        message: `Focus jumped down by ${dy.toFixed(0)}px (from \`${prev.path}\` to \`${cur.path}\`). Confirm no focusable element was unintentionally skipped.`,
      });
    }
  }
  return findings;
}

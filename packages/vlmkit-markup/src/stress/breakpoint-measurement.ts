import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";
export { extractBreakpoints } from "@mizchi/vlmkit-capture/viewport-discovery.ts";

/** Discrete computed properties compared across boundary widths. */
export interface ElementStyleSample {
  selector: string;
  hidden: boolean;
  display: string;
  position: string;
  float: string;
  flexDirection: string;
  flexWrap: string;
  /** Number of explicit grid column tracks (0 when not a grid). */
  gridColumnCount: number;
  order: string;
  textAlign: string;
}

export interface WidthSample {
  width: number;
  horizontalOverflow: number;
  elements: ElementStyleSample[];
}

export interface BoundaryViolation {
  selector: string;
  property: string;
  below: string;
  at: string;
  above: string;
}

export interface BoundaryGap {
  selector: string;
  /** "hidden-only-at" = vanishes exactly at B; "visible-only-at" = exists only at B. */
  kind: "hidden-only-at" | "visible-only-at";
}

export interface BreakpointResult {
  value: number;
  raw: string[];
  samples: { width: number; horizontalOverflow: number }[];
  spikes: BoundaryViolation[];
  gaps: BoundaryGap[];
}

export type BreakpointCheckIssueKind =
  /**
   * A URL that redirected somewhere meaningful — almost always a login wall.
   * Measured 2026-08-02: pointed at an auth-walled route with no session, this
   * gate reported `status: ok` for the login page while naming the requested
   * URL as its source. Reported as a suspect issue so the pass cannot be silent.
   */
  "redirected" | "boundary-spike" | "boundary-gap" | "overflow-at-boundary" | "sweep-overflow";

export interface BreakpointCheckIssue {
  kind: BreakpointCheckIssueKind;
  severity: "warn" | "suspect";
  message: string;
  selector?: string;
  breakpoint?: number;
}

export interface SweepOverflowRange {
  from: number;
  to: number;
  maxOverflow: number;
}

export interface SweepResult {
  min: number;
  max: number;
  step: number;
  sampledWidths: number;
  overflowRanges: SweepOverflowRange[];
}

/**
 * Collapse per-width overflow samples into contiguous ranges. The declared
 * B±1 checks can never see a width in the middle of a regime — the classic
 * miss is a fixed-width child that only overflows at, say, 830-870px,
 * between two healthy breakpoints.
 */
export function collapseSweepOverflow(
  samples: { width: number; horizontalOverflow: number }[],
  minOverflow = 1,
): SweepOverflowRange[] {
  const ranges: SweepOverflowRange[] = [];
  let open: SweepOverflowRange | null = null;
  for (const s of [...samples].sort((a, b) => a.width - b.width)) {
    if (s.horizontalOverflow >= minOverflow) {
      if (open) {
        open.to = s.width;
        open.maxOverflow = Math.max(open.maxOverflow, s.horizontalOverflow);
      } else {
        open = { from: s.width, to: s.width, maxOverflow: s.horizontalOverflow };
      }
    } else if (open) {
      ranges.push(open);
      open = null;
    }
  }
  if (open) ranges.push(open);
  return ranges;
}

export function deriveSweepIssues(sweep: SweepResult): BreakpointCheckIssue[] {
  return sweep.overflowRanges.map((r) => ({
    kind: "sweep-overflow" as const,
    severity: "warn" as const,
    message: `Horizontal overflow at ${r.from === r.to ? `${r.from}px` : `${r.from}-${r.to}px`} (up to ${r.maxOverflow}px past the viewport) — a width between declared breakpoints that the B±1 checks never render. Look for a fixed-width element inside that regime.`,
  }));
}

/**
 * Extract width breakpoints written in media-query range syntax —
 * `(width >= 768px)`, `(48rem < width)`, `(400px <= width <= 700px)` —
 * which the legacy `extractBreakpoints` (min-/max-width forms only) cannot
 * see. rem/em are converted at 16px; strict inequalities shift by 1px so
 * the returned value is a width that belongs to the adjacent regime.
 */
export function extractRangeSyntaxBreakpoints(css: string): { value: number; raw: string }[] {
  const found = new Map<number, string>();
  const toPx = (num: string, unit: string): number =>
    Math.round(parseFloat(num) * (unit === "rem" || unit === "em" ? 16 : 1));
  const add = (value: number, raw: string) => {
    if (Number.isFinite(value) && value > 0 && !found.has(value)) found.set(value, raw.trim());
  };
  for (const mediaMatch of css.matchAll(/@media\s+([^{]+)\{/gi)) {
    const condition = mediaMatch[1]!;
    for (const m of condition.matchAll(/\(\s*width\s*:\s*([\d.]+)(px|rem|em)\s*\)/gi)) {
      add(toPx(m[1]!, m[2]!.toLowerCase()), m[0]!);
    }
    // width-first: (width >= 768px)
    for (const m of condition.matchAll(/\(\s*width\s*(<=|>=|<|>|=)\s*([\d.]+)(px|rem|em)\s*\)/gi)) {
      const v = toPx(m[2]!, m[3]!.toLowerCase());
      const op = m[1]!;
      add(op === ">" ? v + 1 : op === "<" ? v - 1 : v, m[0]!);
    }
    // value-first, optionally a double range: (400px <= width <= 700px)
    for (const m of condition.matchAll(
      /\(\s*([\d.]+)(px|rem|em)\s*(<=|>=|<|>)\s*width(?:\s*(<=|>=|<|>)\s*([\d.]+)(px|rem|em))?\s*\)/g,
    )) {
      const left = toPx(m[1]!, m[2]!);
      const leftOp = m[3]!;
      add(leftOp === "<" ? left + 1 : leftOp === ">" ? left - 1 : left, m[0]!);
      if (m[4] && m[5] && m[6]) {
        const right = toPx(m[5]!, m[6]!);
        const rightOp = m[4]!;
        add(rightOp === "<" ? right - 1 : rightOp === ">" ? right + 1 : right, m[0]!);
      }
    }
  }
  return [...found.entries()].map(([value, raw]) => ({ value, raw })).sort((a, b) => a.value - b.value);
}

const DISCRETE_PROPS = ["display", "position", "float", "flexDirection", "flexWrap", "order", "textAlign"] as const;

/**
 * Boundary invariant on three same-page renders at B−1 / B / B+1: every
 * discrete property at B must match one of its neighbors. Elements are
 * matched across widths by selector; elements missing from a width's
 * sample set are treated as absent (not compared).
 */
export function analyzeBoundary(
  below: WidthSample,
  at: WidthSample,
  above: WidthSample,
): { spikes: BoundaryViolation[]; gaps: BoundaryGap[] } {
  const byselector = (sample: WidthSample) => new Map(sample.elements.map((e) => [e.selector, e]));
  const belowMap = byselector(below);
  const aboveMap = byselector(above);
  const spikes: BoundaryViolation[] = [];
  const gaps: BoundaryGap[] = [];

  for (const el of at.elements) {
    const b = belowMap.get(el.selector);
    const a = aboveMap.get(el.selector);
    if (!b || !a) continue;

    if (el.hidden && !b.hidden && !a.hidden) {
      gaps.push({ selector: el.selector, kind: "hidden-only-at" });
      continue;
    }
    if (!el.hidden && b.hidden && a.hidden) {
      gaps.push({ selector: el.selector, kind: "visible-only-at" });
      continue;
    }
    // A hidden element's other computed properties are meaningless.
    if (el.hidden) continue;

    for (const prop of DISCRETE_PROPS) {
      const atValue = el[prop];
      if (atValue !== b[prop] && atValue !== a[prop]) {
        spikes.push({ selector: el.selector, property: prop, below: b[prop], at: atValue, above: a[prop] });
      }
    }
    if (el.gridColumnCount !== b.gridColumnCount && el.gridColumnCount !== a.gridColumnCount) {
      spikes.push({
        selector: el.selector,
        property: "gridColumnCount",
        below: String(b.gridColumnCount),
        at: String(el.gridColumnCount),
        above: String(a.gridColumnCount),
      });
    }
  }
  return { spikes, gaps };
}

export function deriveBreakpointIssues(results: BreakpointResult[]): BreakpointCheckIssue[] {
  const issues: BreakpointCheckIssue[] = [];
  for (const result of results) {
    for (const spike of result.spikes) {
      issues.push({
        kind: "boundary-spike",
        severity: "suspect",
        selector: spike.selector,
        breakpoint: result.value,
        message: `${spike.selector} ${spike.property} is \`${spike.at}\` at exactly ${result.value}px but \`${spike.below}\` below and \`${spike.above}\` above — the media queries around ${result.value}px overlap or leave a 1px gap (check for max-width: ${result.value - 1}px vs min-width: ${result.value + 1}px off-by-ones).`,
      });
    }
    for (const gap of result.gaps) {
      issues.push({
        kind: "boundary-gap",
        severity: "suspect",
        selector: gap.selector,
        breakpoint: result.value,
        message:
          gap.kind === "hidden-only-at"
            ? `${gap.selector} disappears at exactly ${result.value}px but is visible at ${result.value - 1}px and ${result.value + 1}px — both hide rules apply (or neither show rule does) on the boundary itself.`
            : `${gap.selector} is visible only at exactly ${result.value}px — the boundary width falls outside both adjacent regimes' hide rules.`,
      });
    }
    for (const sample of result.samples) {
      if (sample.horizontalOverflow > 1) {
        issues.push({
          kind: "overflow-at-boundary",
          severity: "warn",
          breakpoint: result.value,
          message: `The page scrolls horizontally by ${sample.horizontalOverflow}px at ${sample.width}px — layout breaks right at the ${result.value}px boundary.`,
        });
      }
    }
  }
  return issues;
}

export const collectStylesScript = (maxElements: number) => `((maxElements) => {
  ${STABLE_SELECTOR_JS}
  const doc = document.scrollingElement || document.documentElement;
  const elements = [];
  for (const el of Array.from(document.querySelectorAll("body, body *")).slice(0, maxElements)) {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const hidden = style.display === "none" || style.visibility === "hidden"
      || (rect.width === 0 && rect.height === 0);
    const gridColumnCount = style.display.includes("grid") && style.gridTemplateColumns !== "none"
      ? style.gridTemplateColumns.split(" ").length
      : 0;
    elements.push({
      selector: stableSelector(el),
      hidden,
      display: style.display,
      position: style.position,
      float: style.float,
      flexDirection: style.flexDirection,
      flexWrap: style.flexWrap,
      gridColumnCount,
      order: style.order,
      textAlign: style.textAlign,
    });
  }
  return {
    horizontalOverflow: Math.max(0, doc.scrollWidth - window.innerWidth),
    elements,
  };
})(${maxElements})`;

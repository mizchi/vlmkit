export interface LayoutRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface LayoutRule {
  selector: string;
  /** Viewport width this rule is checked at. */
  at: number;
  /** Expected width (px) of the first visible match, ± tolerance. */
  width?: number;
  /** Tolerance for `width` (default 1px). */
  tolerance?: number;
  minWidth?: number;
  maxWidth?: number;
  /**
   * Minimum height (px) of EVERY visible match — unlike the width
   * assertions (first match), this checks all matches because its use
   * case is touch-target rules like "every button >= 48px tall".
   */
  minHeight?: number;
  /** Modal number of matches per visual row (tops clustered within 8px). */
  perRow?: number;
  /** First match spans >= 95% of the viewport width. */
  fullWidth?: boolean;
  /** Every match ends above every match of this selector. */
  above?: string;
  /** Number of visible matches. */
  count?: number;
  /** Whether at least one visible match exists. */
  visible?: boolean;
}

export interface LayoutContract {
  rules: LayoutRule[];
}

export interface LayoutCheck {
  name: string;
  expected: string;
  measured: string;
  passed: boolean;
}

export interface LayoutRuleResult {
  rule: LayoutRule;
  viewport: number;
  checks: LayoutCheck[];
  passed: boolean;
}

export interface LayoutReport {
  source: string;
  results: LayoutRuleResult[];
  passed: number;
  total: number;
  done: boolean;
  /**
   * Set when the URL redirected — almost always a login wall. Measured
   * 2026-08-02: against an auth-walled route this gate reported
   * `VIOLATED: count expected 2, measured 0`, which reads as "your markup is
   * wrong" when the real cause is that the session expired.
   */
  redirected?: string;
  /**
   * Selectors in the contract that are not valid CSS, so the browser refused them.
   * Absent when there are none. A rule naming one measured nothing, and since "matched
   * nothing" satisfies `visible: false`, a typo used to pass the gate.
   */
  invalidSelectors?: string[];
}

/** Cluster row tops (±8px) and return the modal row size. */
export function modalRowSize(rects: LayoutRect[]): number {
  if (rects.length === 0) return 0;
  const sorted = [...rects].sort((a, b) => a.top - b.top);
  const rows: number[] = [];
  let rowTop = sorted[0]!.top;
  let size = 0;
  for (const r of sorted) {
    if (Math.abs(r.top - rowTop) <= 8) {
      size++;
    } else {
      rows.push(size);
      rowTop = r.top;
      size = 1;
    }
  }
  rows.push(size);
  const counts = new Map<number, number>();
  for (const s of rows) counts.set(s, (counts.get(s) ?? 0) + 1);
  let best = 0,
    bestN = 0;
  for (const [s, n] of counts)
    if (n > bestN || (n === bestN && s > best)) {
      best = s;
      bestN = n;
    }
  return best;
}

export interface LayoutMeasurement {
  viewport: number;
  rects: LayoutRect[];
  aboveRects?: LayoutRect[];
}

export function evaluateLayoutRule(rule: LayoutRule, m: LayoutMeasurement): LayoutRuleResult {
  const checks: LayoutCheck[] = [];
  const first = m.rects[0];
  const push = (name: string, expected: string, measured: string, passed: boolean) =>
    checks.push({ name, expected, measured, passed });

  if (rule.visible !== undefined) {
    push("visible", String(rule.visible), String(m.rects.length > 0), m.rects.length > 0 === rule.visible);
  }
  if (rule.count !== undefined) {
    push("count", String(rule.count), String(m.rects.length), m.rects.length === rule.count);
  }
  if (rule.width !== undefined) {
    const tol = rule.tolerance ?? 1;
    push(
      "width",
      `${rule.width}±${tol}px`,
      first ? `${Math.round(first.width)}px` : "(no match)",
      !!first && Math.abs(first.width - rule.width) <= tol,
    );
  }
  if (rule.minWidth !== undefined) {
    push(
      "minWidth",
      `>=${rule.minWidth}px`,
      first ? `${Math.round(first.width)}px` : "(no match)",
      !!first && first.width >= rule.minWidth,
    );
  }
  if (rule.maxWidth !== undefined) {
    push(
      "maxWidth",
      `<=${rule.maxWidth}px`,
      first ? `${Math.round(first.width)}px` : "(no match)",
      !!first && first.width <= rule.maxWidth,
    );
  }
  if (rule.minHeight !== undefined) {
    const shortest = m.rects.length > 0 ? m.rects.reduce((a, b) => (b.height < a.height ? b : a)) : undefined;
    push(
      "minHeight",
      `every match >=${rule.minHeight}px`,
      shortest ? `shortest ${Math.round(shortest.height)}px of ${m.rects.length}` : "(no match)",
      !!shortest && shortest.height >= rule.minHeight,
    );
  }
  if (rule.fullWidth) {
    push(
      "fullWidth",
      `>=${Math.round(m.viewport * 0.95)}px (95% of ${m.viewport})`,
      first ? `${Math.round(first.width)}px` : "(no match)",
      !!first && first.width >= m.viewport * 0.95,
    );
  }
  if (rule.perRow !== undefined) {
    const modal = modalRowSize(m.rects);
    push("perRow", String(rule.perRow), String(modal), modal === rule.perRow);
  }
  if (rule.above !== undefined) {
    const others = m.aboveRects ?? [];
    const maxBottom = m.rects.length ? Math.max(...m.rects.map((r) => r.top + r.height)) : Number.POSITIVE_INFINITY;
    const minTop = others.length ? Math.min(...others.map((r) => r.top)) : Number.NEGATIVE_INFINITY;
    push(
      "above",
      `every ${rule.selector} ends above every ${rule.above}`,
      m.rects.length === 0
        ? "(no match)"
        : others.length === 0
          ? `(no match for ${rule.above})`
          : `bottom ${Math.round(maxBottom)} vs top ${Math.round(minTop)}`,
      m.rects.length > 0 && others.length > 0 && maxBottom <= minTop + 4,
    );
  }
  if (checks.length === 0) {
    push("(no assertion)", "at least one assertion field", "none", false);
  }
  return { rule, viewport: m.viewport, checks, passed: checks.every((c) => c.passed) };
}

const DEFAULT_HEIGHTS: Record<number, number> = { 1280: 800, 768: 900, 375: 700 };

export function layoutViewportHeight(width: number): number {
  return DEFAULT_HEIGHTS[width] ?? 800;
}

// A real function (not a string): page.evaluate(fn, arg) passes the
// argument; a string body would be evaluated as an expression and never
// receive `selectors` (same lesson as flow-verify's assertions).
export function collectLayoutRects(selectors: string[]): { rects: Record<string, LayoutRect[]>; invalid: string[] } {
  const out: Record<string, LayoutRect[]> = Object.create(null);
  // `querySelectorAll` throws on one thing only: a selector that is not valid CSS.
  // Swallowing that left an invalid selector indistinguishable from one that matched
  // nothing, and "matched nothing" SATISFIES a `visible: false` rule — so a typo in the
  // contract passed the gate. Collected and reported instead.
  const invalid: string[] = [];
  for (const sel of selectors) {
    const rects: LayoutRect[] = [];
    let list: Element[] = [];
    try {
      list = Array.from(document.querySelectorAll(sel));
    } catch {
      invalid.push(sel);
    }
    for (const el of list) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      rects.push({ left: r.left + scrollX, top: r.top + scrollY, width: r.width, height: r.height });
    }
    out[sel] = rects;
  }
  return { rects: out, invalid };
}

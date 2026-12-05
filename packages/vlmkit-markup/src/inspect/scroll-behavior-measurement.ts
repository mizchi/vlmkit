import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";

export interface StickyFixedSample {
  selector: string;
  position: "sticky" | "fixed";
  /** Computed `top` in px; null when `auto`. */
  stickyTopPx: number | null;
  /** Viewport-relative bbox before the page scroll. */
  before: { x: number; y: number; width: number; height: number };
  /** Viewport-relative bbox after the page scroll. */
  after: { x: number; y: number; width: number; height: number };
  /** Document-relative top at rest (before scroll). */
  documentTop: number;
}

export interface SnapSample {
  selector: string;
  axis: "x" | "y";
  strictness: string;
  /** Scroll offset the container settled at after the programmatic scroll. */
  settledOffset: number;
  /** Snap-aligned candidate offsets derived from the children. */
  candidateOffsets: number[];
  /** Maximum reachable scroll offset (scrollSize - clientSize). */
  maxOffset: number;
  childCount: number;
}

export interface ScrollBehaviorInput {
  source: string;
  /** How far the page was actually scrolled (px). 0 = page doesn't scroll. */
  pageScrolled: number;
  stickyFixed: StickyFixedSample[];
  snaps: SnapSample[];
}

export type ScrollBehaviorIssueKind =
  /**
   * A URL that redirected somewhere meaningful — almost always a login wall.
   * Measured 2026-08-02: pointed at an auth-walled route with no session, this
   * gate reported `status: ok` for the login page while naming the requested
   * URL as its source. Reported as a suspect issue so the pass cannot be silent.
   */
  "redirected" | "fixed-drifts" | "sticky-not-sticking" | "snap-not-snapping";

export interface ScrollBehaviorIssue {
  kind: ScrollBehaviorIssueKind;
  severity: "warn" | "suspect";
  selector: string;
  message: string;
}

export interface ScrollBehaviorReport extends ScrollBehaviorInput {
  /** Sticky elements the scroll engaged (scrolled past their rest position). */
  engagedSticky: number;
  issues: ScrollBehaviorIssue[];
}

export function analyzeScrollBehavior(
  input: ScrollBehaviorInput,
  options: { tolerance?: number; snapTolerance?: number } = {},
): ScrollBehaviorReport {
  const tolerance = options.tolerance ?? 2;
  const snapTolerance = options.snapTolerance ?? 3;
  const issues: ScrollBehaviorIssue[] = [];
  let engagedSticky = 0;

  for (const s of input.stickyFixed) {
    if (s.position === "fixed") {
      if (input.pageScrolled <= 0) continue;
      const dx = Math.abs(s.after.x - s.before.x);
      const dy = Math.abs(s.after.y - s.before.y);
      if (dx > tolerance || dy > tolerance) {
        issues.push({
          kind: "fixed-drifts",
          severity: "suspect",
          selector: s.selector,
          message: `${s.selector} is position: fixed but its viewport position moved (${s.before.x},${s.before.y}) -> (${s.after.x},${s.after.y}) while the page scrolled ${input.pageScrolled}px — a transformed ancestor creates a new containing block and silently demotes fixed to absolute.`,
        });
      }
      continue;
    }
    // Sticky: engaged when the page scrolled past the element's rest
    // position minus its stick offset — only then must it hold `top`.
    if (s.stickyTopPx === null) continue;
    const engageAt = s.documentTop - s.stickyTopPx;
    if (input.pageScrolled <= engageAt + tolerance) continue;
    engagedSticky++;
    if (Math.abs(s.after.y - s.stickyTopPx) > tolerance) {
      issues.push({
        kind: "sticky-not-sticking",
        severity: "suspect",
        selector: s.selector,
        message: `${s.selector} is position: sticky (top: ${s.stickyTopPx}px) and the scroll engaged it, but it sits at viewport y=${s.after.y} — usually an overflow: hidden/auto ancestor or a too-short parent (sticky can never leave its parent's box).`,
      });
    }
  }

  for (const snap of input.snaps) {
    if (snap.strictness === "proximity") continue; // proximity may legitimately not snap
    if (snap.childCount === 0) {
      issues.push({
        kind: "snap-not-snapping",
        severity: "warn",
        selector: snap.selector,
        message: `${snap.selector} declares scroll-snap-type ${snap.axis} ${snap.strictness} but NO child declares scroll-snap-align — the container never snaps (settled at an arbitrary ${snap.settledOffset}px).`,
      });
      continue;
    }
    const aligned =
      snap.candidateOffsets.some((o) => Math.abs(o - snap.settledOffset) <= snapTolerance) ||
      Math.abs(snap.settledOffset - snap.maxOffset) <= snapTolerance;
    if (!aligned) {
      issues.push({
        kind: "snap-not-snapping",
        severity: "warn",
        selector: snap.selector,
        message: `${snap.selector} declares scroll-snap-type ${snap.axis} ${snap.strictness} but settled at offset ${snap.settledOffset}px, aligned to no child snap edge (nearest candidates: ${snap.candidateOffsets.slice(0, 5).join(", ")}px) — children may be missing scroll-snap-align.`,
      });
    }
  }

  return { ...input, engagedSticky, issues };
}

export const scrollBehaviorScript = (maxElements: number) => `(async () => {
  ${STABLE_SELECTOR_JS}
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const box = (el) => {
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
  };

  // Inventory sticky/fixed + snap containers.
  const stickyFixed = [];
  const snapEls = [];
  for (const el of Array.from(document.querySelectorAll("*"))) {
    const style = getComputedStyle(el);
    if ((style.position === "sticky" || style.position === "fixed")) {
      // Its layout box, not its transformed one: a reading bar at scaleX(0) at the top of the page
      // dropped out of the list (round 12).
      const b = el.getBoundingClientRect();
      const laidOut = (el instanceof HTMLElement ? el.offsetWidth > 0 && el.offsetHeight > 0 : false) || (b.width > 0 && b.height > 0);
      if (laidOut && stickyFixed.length < ${maxElements}) {
        const topPx = Number.parseFloat(style.top);
        stickyFixed.push({
          el,
          selector: stableSelector(el),
          position: style.position,
          stickyTopPx: Number.isFinite(topPx) ? topPx : null,
          before: box(el),
          documentTop: Math.round(b.y + window.scrollY),
        });
      }
    }
    const snapType = style.scrollSnapType;
    if (snapType && snapType !== "none" && snapEls.length < ${maxElements}) {
      const axis = /x/.test(snapType) ? "x" : "y";
      const strictness = /mandatory/.test(snapType) ? "mandatory" : /proximity/.test(snapType) ? "proximity" : "mandatory";
      const scrollable = axis === "x" ? el.scrollWidth > el.clientWidth + 2 : el.scrollHeight > el.clientHeight + 2;
      if (scrollable) snapEls.push({ el, selector: stableSelector(el), axis, strictness });
    }
  }

  // Drive the page scroll and re-measure sticky/fixed.
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const pageScrolled = Math.min(maxScroll, Math.round(window.innerHeight * 1.5));
  if (pageScrolled > 0) {
    window.scrollTo(0, pageScrolled);
    await raf2();
  }
  for (const s of stickyFixed) s.after = box(s.el);
  if (pageScrolled > 0) {
    window.scrollTo(0, 0);
    await raf2();
  }

  // Drive each snap container: scroll ~40% of the client size, settle,
  // record where it landed and the child-aligned candidate offsets.
  const snaps = [];
  for (const { el, selector, axis, strictness } of snapEls) {
    const client = axis === "x" ? el.clientWidth : el.clientHeight;
    const target = Math.round(client * 0.4);
    if (axis === "x") el.scrollTo({ left: target }); else el.scrollTo({ top: target });
    // Settle: wait until the offset is stable across frames (snap animates).
    let last = -1;
    for (let i = 0; i < 60; i++) {
      await raf2();
      const now = axis === "x" ? el.scrollLeft : el.scrollTop;
      if (now === last) break;
      last = now;
    }
    const settledOffset = Math.round(axis === "x" ? el.scrollLeft : el.scrollTop);
    const maxOffset = Math.round(axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight);
    const candidateOffsets = [];
    const cRect = el.getBoundingClientRect();
    for (const child of Array.from(el.children)) {
      const align = getComputedStyle(child).scrollSnapAlign;
      if (!align || align === "none") continue;
      const chRect = child.getBoundingClientRect();
      const current = axis === "x" ? el.scrollLeft : el.scrollTop;
      const childStart = axis === "x" ? chRect.left - cRect.left + current : chRect.top - cRect.top + current;
      const childSize = axis === "x" ? chRect.width : chRect.height;
      if (/center/.test(align)) candidateOffsets.push(Math.round(childStart - (client - childSize) / 2));
      else if (/end/.test(align)) candidateOffsets.push(Math.round(childStart - client + childSize));
      else candidateOffsets.push(Math.round(childStart));
    }
    if (axis === "x") el.scrollTo({ left: 0 }); else el.scrollTo({ top: 0 });
    snaps.push({ selector, axis, strictness, settledOffset, candidateOffsets, maxOffset, childCount: candidateOffsets.length });
  }

  return {
    pageScrolled,
    stickyFixed: stickyFixed.map(({ el, ...rest }) => rest),
    snaps,
  };
})()`;

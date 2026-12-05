import type { TouchPolicy, WcagTouchLevel } from "./touch-policy.ts";

/**
 * A WCAG exception that excuses an undersized target, when one applies.
 *
 * - `inline` — the target is in a sentence and sized by the line (2.5.5 and 2.5.8).
 * - `spacing` — a 24px circle on it clears every neighbour (2.5.8, so AA only).
 *
 * The criteria's other three exceptions (Equivalent, User-agent control, Essential) need
 * intent rather than measurement, and are declared with `--allow "<selector>;<reason>"`.
 */
export type TouchWcagException = "inline" | "spacing";

export interface TouchTargetFinding {
  path: string;
  tag: string;
  text: string;
  bbox: { x: number; y: number; width: number; height: number };
  /** Minimum of width and height — the limiting dimension. */
  minSide: number;
  required: number;
  /** Another below-floor target's center within 24 px. Annotation; never a cause. */
  cluster: boolean;
  /** Set only on an exempted target. Absent means this is a real failure. */
  exception?: TouchWcagException;
}

export interface TouchAnalysis {
  /** The level's floor in px. */
  required: number;
  /** Undersized, and no exception applies. */
  failures: TouchTargetFinding[];
  /**
   * Undersized but excused by the criterion itself. LISTED, never merely subtracted —
   * the property every exemption in this repo has, and the reason an earlier version of
   * this gate refused to apply the spacing exception at all.
   */
  wcagExempt: TouchTargetFinding[];
  /** Distinct rendered targets measured. */
  inspectedCount: number;
}

export const A11Y_TOUCH_SAMPLE_SCRIPT = `
(function a11yTouch() {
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
  const selectors = [
    "button",
    "a[href]",
    "input:not([type='hidden'])",
    "select",
    "textarea",
    "summary",
    "[role='button']",
    "[role='link']",
    "[tabindex]:not([tabindex='-1'])",
  ].join(",");
  // Whether the target sits in running text: the nearest non-inline ancestor holds text
  // that is not inside this target. That is WCAG's "in a sentence" — and it is checked by
  // walking the block's OWN child nodes rather than subtracting textContent, because a
  // target with no text of its own (an icon link) makes the subtraction return the whole
  // block and every icon in a text block would read as prose.
  function inSentence(el) {
    let block = el.parentElement;
    while (block && getComputedStyle(block).display.indexOf("inline") === 0) {
      block = block.parentElement;
    }
    if (!block) return false;
    let other = 0;
    for (const node of block.childNodes) {
      if (node === el) continue;
      if (node.nodeType === 1 && node.contains(el)) continue;
      other += (node.textContent || "").trim().length;
    }
    return other > 0;
  }
  const out = [];
  const seen = new Set();
  for (const el of document.querySelectorAll(selectors)) {
    if (seen.has(el)) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.5) continue;
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim().slice(0, 60);
    out.push({
      path: shortPath(el),
      tag: el.tagName.toLowerCase(),
      text,
      bbox: { x: r.x, y: r.y, width: r.width, height: r.height },
      // For the Inline exception. Only a bare \`inline\` box is sized by the line —
      // \`inline-block\` and \`inline-flex\` carry their own height and can be grown.
      display: cs.display,
      inSentence: inSentence(el),
    });
    if (out.length > 400) break;
  }
  return out;
})()
`;

export interface A11yTouchRawSample {
  path: string;
  tag: string;
  text: string;
  bbox: { x: number; y: number; width: number; height: number };
  /**
   * Computed `display`. Optional: a caller that built samples by hand — or a run recorded
   * before this field existed — gets no Inline exemption rather than a wrong one, which is
   * the conservative direction (it keeps findings, same as `FocusStep.pinned`).
   */
  display?: string;
  /** Whether the nearest block ancestor holds text outside this target. See above. */
  inSentence?: boolean;
}

/**
 * Build the list of touch-target failures from raw samples. Pure
 * post-process so the `vlmkit diff-pr` CI gate can reuse it on its
 * own Playwright page without spinning up a new browser.
 */
/**
 * Identity for one rendered target.
 *
 * NOT the generated CSS path alone. That path is not unique among identical
 * siblings — three `<button>`s in one `<div class="z">` all render as
 * `main>div.z>button` — so keying on it collapsed a whole toolbar into one
 * element. Found in v7 while checking an agent's report about `--level AA`:
 * same pixels, same geometry, and the verdict moved with the markup.
 *
 *   distinct classes -> inspected 3 | failures 3 | clustered 3
 *   identical markup -> inspected 1 | failures 1 | clustered 0
 *
 * Two things went wrong at once. Coverage was understated, and cluster
 * detection — which compares each target against the OTHERS — had nothing left
 * to compare against, so the single most common clustered case (a row of
 * identical icon buttons) could never report a cluster.
 *
 * Position closes it: two elements at the same path in different places on the
 * page are different elements, and one element sampled twice is at the same
 * place both times, which is what the dedupe was for.
 */
function targetKey(sample: A11yTouchRawSample): string {
  return `${sample.path}@${Math.round(sample.bbox.x)},${Math.round(sample.bbox.y)}`;
}

/**
 * Every distinct rendered target's verdict, with the criteria's own exceptions applied.
 *
 * ONE implementation. `runA11yTouch` used to re-implement the dedupe, the cluster
 * arithmetic and the finding construction inline — the CLI path and the `vlmkit diff-pr`
 * path could therefore disagree about WCAG on one page, which is exactly what happened to
 * `check a11y contrast` (see `a11y-contrast.ts`). The inline copy existed because the
 * exported version spent an O(n²) boundary call per pair; `touchPolicy` crosses once, so
 * the reason is gone and so is the copy.
 */
export function analyzeTouchSamples(
  samples: readonly A11yTouchRawSample[],
  level: WcagTouchLevel,
  policy: TouchPolicy,
): TouchAnalysis {
  const byPath = new Map<string, A11yTouchRawSample>();
  for (const s of samples) {
    const key = targetKey(s);
    if (!byPath.has(key)) byPath.set(key, s);
  }
  const elements = [...byPath.values()];
  const { required, verdicts } = policy(
    level,
    elements.map((e) => ({
      rect: e.bbox,
      display: e.display ?? "",
      inSentence: e.inSentence === true,
    })),
  );

  const failures: TouchTargetFinding[] = [];
  const exempted: TouchTargetFinding[] = [];
  for (const v of verdicts) {
    if (!v.undersized) continue;
    const e = elements[v.targetPosition]!;
    const finding: TouchTargetFinding = {
      path: e.path,
      tag: e.tag,
      text: e.text,
      bbox: e.bbox,
      minSide: Math.round(v.minSide),
      required,
      cluster: v.clustered,
      ...(v.exception ? { exception: v.exception as TouchWcagException } : {}),
    };
    (v.exception ? exempted : failures).push(finding);
  }
  const bySize = (a: TouchTargetFinding, b: TouchTargetFinding) => a.minSide - b.minSide;
  failures.sort(bySize);
  exempted.sort(bySize);
  return { required, failures, wcagExempt: exempted, inspectedCount: elements.length };
}

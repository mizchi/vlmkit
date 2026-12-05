export interface MotionComputedSample {
  selector: string;
  tagName: string;
  animationName: string;
  animationDuration: string;
  animationDelay: string;
  animationPlayState: string;
  /** `animation-iteration-count`, comma-separated per animation; absent in older captures. */
  animationIterationCount?: string;
  transitionProperty: string;
  transitionDuration: string;
  transitionDelay: string;
  /** `animation-timeline` when not auto: the animation runs on a scroll or view timeline. */
  animationTimeline?: string;
  /** Its background-image is a gradient: a transition on background then steps (round 11). */
  gradientBackground?: boolean;
}

export type MotionIssueKind = "missing-reduced-motion" | "unreadable-stylesheet" | "running-animation";

export interface MotionIssue {
  kind: MotionIssueKind;
  severity: "warn" | "suspect";
  message: string;
  selector?: string;
}

export interface MotionDetectionInput {
  source: string;
  cssText: string;
  /**
   * Stylesheets that could not be read at all, by the page or by the caller.
   * Non-empty means "no rule found" is not a claim this gate is entitled to make.
   */
  unreadableStylesheets?: string[];
  samples: MotionComputedSample[];
}

export interface MotionDetectionReport {
  source: string;
  hasReducedMotionRule: boolean;
  sampleCount: number;
  activeAnimationCount: number;
  activeTransitionCount: number;
  runningAnimationCount: number;
  pausedAnimationCount: number;
  samples: MotionComputedSample[];
  issues: MotionIssue[];
}

function cssTimeToMs(value: string): number {
  const v = value.trim().toLowerCase();
  if (!v) return 0;
  const n = Number.parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  if (v.endsWith("ms")) return n;
  if (v.endsWith("s")) return n * 1000;
  return 0;
}

export function parseCssTimeList(value: string): number[] {
  return value.split(",").map(cssTimeToMs);
}

function maxCssTime(value: string): number {
  return Math.max(0, ...parseCssTimeList(value));
}

function hasActiveAnimation(sample: MotionComputedSample): boolean {
  return (
    sample.animationName.trim() !== "none" &&
    sample.animationName.trim() !== "" &&
    // On a scroll timeline its duration is the scroll's, not a time: a reading bar read
    // "active animations: 0" (round 12).
    (maxCssTime(sample.animationDuration) > 0 || sample.animationTimeline !== undefined)
  );
}

function hasActiveTransition(sample: MotionComputedSample): boolean {
  return (
    sample.transitionProperty.trim() !== "none" &&
    sample.transitionProperty.trim() !== "" &&
    maxCssTime(sample.transitionDuration) > 0
  );
}

export function analyzeMotionSamples(input: MotionDetectionInput): MotionDetectionReport {
  // Either form honours the preference: motion taken away under `reduce`, or motion given only
  // under `no-preference` (a correct page read missing-reduced-motion for the second, round 17).
  const hasReducedMotionRule = /@media[^{]*prefers-reduced-motion\s*:\s*(reduce|no-preference)/i.test(input.cssText);
  const activeAnimationSamples = input.samples.filter(hasActiveAnimation);
  const activeTransitionSamples = input.samples.filter(hasActiveTransition);
  // Only an animation that never ends is "non-settling": a finite entrance running at load
  // settles, and `check animation` measures when (four 500ms entrances warned before).
  const runningAnimationSamples = activeAnimationSamples.filter((sample) => {
    const states = sample.animationPlayState.split(",").map((x) => x.trim());
    const counts = (sample.animationIterationCount ?? "infinite").split(",").map((x) => x.trim());
    return states.some((state, i) => state === "running" && (counts[i] ?? counts[counts.length - 1]) === "infinite");
  });
  const pausedAnimationSamples = activeAnimationSamples.filter((sample) =>
    sample.animationPlayState.split(",").some((state) => state.trim() === "paused"),
  );

  const unreadable = input.unreadableStylesheets ?? [];
  const issues: MotionIssue[] = [];
  const active = activeAnimationSamples.length > 0 || activeTransitionSamples.length > 0;
  // Declared but not active at load: a menu's @keyframes that a click's class applies, a :hover
  // transition. The page has motion all the same, and it read "No motion issues detected" (round 9).
  const latent =
    !active &&
    (/@keyframes\b/i.test(input.cssText) ||
      /\banimation(?:-name)?\s*:\s*(?!none\b|initial\b|unset\b)[a-z-]/i.test(input.cssText) ||
      /\btransition(?:-duration)?\s*:\s*(?!none\b|0m?s\b|initial\b|unset\b)[\w.]/i.test(input.cssText));
  if (!hasReducedMotionRule && latent && unreadable.length === 0) {
    issues.push({
      kind: "missing-reduced-motion",
      severity: "suspect",
      message:
        "The stylesheet declares animations or transitions — none active at load (a class, :hover or a script applies them, or an @media that does not match — `check animation` names one that never can) — but no `prefers-reduced-motion` rule was found (`reduce` taking motion away, or `no-preference` giving it only to those who have not asked).",
    });
  }
  if (!hasReducedMotionRule && active) {
    // With an unread stylesheet in the page, absence of the rule is unproven. Say
    // that instead of asserting it: `check animation` reads the *behaviour* under
    // emulation and does not depend on CSS text, so a dogfood run got
    // `missing-reduced-motion` from here and `reduced-motion: honored` from there
    // on one file, with no way to tell which to trust.
    issues.push(
      unreadable.length === 0
        ? {
            kind: "missing-reduced-motion",
            severity: "suspect",
            message:
              "Active animation or transition declarations exist, but no `prefers-reduced-motion` rule was found (`reduce` taking motion away, or `no-preference` giving it only to those who have not asked).",
          }
        : {
            kind: "unreadable-stylesheet",
            severity: "warn",
            message:
              `Active animation or transition declarations exist and no \`prefers-reduced-motion: reduce\` rule was found` +
              ` in the CSS this gate could read — but ${unreadable.length} stylesheet(s) could not be read` +
              ` (${unreadable.slice(0, 3).join(", ")}), so the rule may be in one of them.` +
              ` \`check animation\` measures the behaviour under emulation instead and does not depend on CSS text.`,
          },
    );
  }

  for (const sample of runningAnimationSamples.slice(0, 10)) {
    issues.push({
      kind: "running-animation",
      severity: "warn",
      selector: sample.selector,
      message: `${sample.selector} has a running animation that never ends: \`${sample.animationName}\` (${sample.animationDuration}, infinite).`,
    });
  }

  return {
    source: input.source,
    hasReducedMotionRule,
    sampleCount: input.samples.length,
    activeAnimationCount: activeAnimationSamples.length,
    activeTransitionCount: activeTransitionSamples.length,
    runningAnimationCount: runningAnimationSamples.length,
    pausedAnimationCount: pausedAnimationSamples.length,
    samples: input.samples,
    issues,
  };
}

export function collectMotionSamples(limit: number) {
  // The one copy of `stableSelector` that is not `STABLE_SELECTOR_JS`, because this
  // gate passes a real typed arrow to `page.evaluate` rather than assembling a script
  // string. It must agree with the shared one, and `selector-uniqueness.test.ts` is
  // what holds it there — it asserts the property on this gate's output, not on source.
  function stableSelector(el: Element): string {
    const id = el.getAttribute("id");
    if (id) return `#${CSS.escape(id)}`;
    const className = Array.from(el.classList)
      .slice(0, 3)
      .map((c) => `.${CSS.escape(c)}`)
      .join("");
    if (className) {
      const classSelector = `${el.tagName.toLowerCase()}${className}`;
      if (document.querySelectorAll(classSelector).length === 1) return classSelector;
    }
    const parent = el.parentElement;
    if (!parent) return el.tagName.toLowerCase();
    const siblings = Array.from(parent.children).filter((item) => item.tagName === el.tagName);
    const nth = siblings.indexOf(el) + 1;
    // The recursive prefix. Without it this returned `p:nth-of-type(1)` — the first
    // `<p>` of every parent on the page — so a finding named nothing in particular.
    return `${stableSelector(parent)} > ${el.tagName.toLowerCase()}:nth-of-type(${nth})`;
  }

  function cssTimeToMsInPage(value: string): number {
    const v = value.trim().toLowerCase();
    if (!v) return 0;
    const n = Number.parseFloat(v);
    if (!Number.isFinite(n)) return 0;
    if (v.endsWith("ms")) return n;
    if (v.endsWith("s")) return n * 1000;
    return 0;
  }

  function maxTimeInPage(value: string): number {
    return Math.max(0, ...value.split(",").map(cssTimeToMsInPage));
  }

  const cssText: string[] = [];
  const unreadable: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) cssText.push(rule.cssText || "");
    } catch {
      // NOT merely "cross-origin; skip". Reading `cssRules` of a linked
      // stylesheet throws `SecurityError` for a `file://` document too, because
      // Chromium gives every file an opaque origin — so on the most common way
      // this gate is invoked, a local HTML file, every linked sheet lands here.
      // Swallowing it and then reporting "no `prefers-reduced-motion` rule was
      // found" asserts something the page never got to look at. The href goes
      // back to the caller, which reads it another way.
      if (sheet.href) unreadable.push(sheet.href);
    }
  }

  const samples: MotionComputedSample[] = [];
  for (const el of Array.from(document.querySelectorAll("*"))) {
    const style = getComputedStyle(el);
    const sample: MotionComputedSample = {
      selector: stableSelector(el),
      tagName: el.tagName,
      animationName: style.animationName,
      animationDuration: style.animationDuration,
      animationDelay: style.animationDelay,
      animationPlayState: style.animationPlayState,
      animationIterationCount: style.animationIterationCount,
      transitionProperty: style.transitionProperty,
      transitionDuration: style.transitionDuration,
      transitionDelay: style.transitionDelay,
      ...(/gradient\(/.test(style.backgroundImage) ? { gradientBackground: true } : {}),
      ...(style.animationTimeline && !/^(auto|none)$/.test(style.animationTimeline.trim())
        ? { animationTimeline: style.animationTimeline }
        : {}),
    };
    const hasAnimation =
      sample.animationName.trim() !== "none" &&
      (maxTimeInPage(sample.animationDuration) > 0 || sample.animationTimeline !== undefined);
    const hasTransition = sample.transitionProperty.trim() !== "none" && maxTimeInPage(sample.transitionDuration) > 0;
    if (hasAnimation || hasTransition) samples.push(sample);
    if (samples.length >= limit) break;
  }
  return { cssText: cssText.join("\n"), unreadable, samples };
}

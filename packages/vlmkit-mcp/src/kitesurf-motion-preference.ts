import type { KitesurfPage } from "./kitesurf-flow.ts";

type Preference = "no-preference" | "reduce";
export type MotionPreferenceMode = "native" | "css";

function readMotionStyles(selector: string | null, limit: number) {
  const elements = document.querySelectorAll(selector ?? "body *");
  if (selector && elements.length === 0) throw new Error("Animation selector matched no element");
  const styles = [];
  let truncated = elements.length > 2000;
  for (let index = 0; index < Math.min(elements.length, 2000); index++) {
    const element = elements[index]!;
    const style = getComputedStyle(element);
    const hasTime = (timing: string | undefined) =>
      (timing ?? "").split(",").some((item) => Number.parseFloat(item) > 0);
    const animates = Boolean(style.animationName && style.animationName !== "none" && hasTime(style.animationDuration));
    const transitions = Boolean(
      style.transitionProperty && style.transitionProperty !== "none" && hasTime(style.transitionDuration),
    );
    if (!animates && !transitions) continue;
    if (styles.length === limit) {
      truncated = true;
      break;
    }
    styles.push({
      index,
      target: element.id ? `#${element.id}`.slice(0, 200) : element.localName,
      animation: animates
        ? { name: style.animationName, duration: style.animationDuration, playState: style.animationPlayState }
        : null,
      transition: transitions ? { property: style.transitionProperty, duration: style.transitionDuration } : null,
    });
  }
  return { styles, truncated };
}

type MotionStyles = ReturnType<typeof readMotionStyles>;

function compareMotionStyles(baseline: MotionStyles, reduced: MotionStyles) {
  if (baseline.truncated || reduced.truncated) return {};
  const before = new Map(baseline.styles.map((style) => [style.index, style]));
  const after = new Map(reduced.styles.map((style) => [style.index, style]));
  const changes = [];
  for (const index of new Set([...before.keys(), ...after.keys()])) {
    const from = before.get(index);
    const to = after.get(index);
    const element = from ?? to!;
    const animation = { before: from?.animation ?? null, after: to?.animation ?? null };
    const transition = { before: from?.transition ?? null, after: to?.transition ?? null };
    const animationChanged = JSON.stringify(animation.before) !== JSON.stringify(animation.after);
    const transitionChanged = JSON.stringify(transition.before) !== JSON.stringify(transition.after);
    if (animationChanged || transitionChanged) {
      changes.push({
        index,
        target: element.target,
        ...(animationChanged ? { animation } : {}),
        ...(transitionChanged ? { transition } : {}),
      });
    }
  }
  return { changes, changeScope: "positive-duration-computed-css" };
}

function readPreference() {
  const node = document.createElement("style");
  node.textContent =
    "@media (prefers-reduced-motion: reduce) { :root { --vlmkit-reduced-motion-check: active !important; } }";
  document.head.append(node);
  try {
    return {
      reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
      noPreference: matchMedia("(prefers-reduced-motion: no-preference)").matches,
      css:
        getComputedStyle(document.documentElement).getPropertyValue("--vlmkit-reduced-motion-check").trim() ===
        "active",
    };
  } finally {
    node.remove();
  }
}

function compareCssPreference(read: () => ReturnType<typeof readMotionStyles>) {
  const pattern = /\(\s*prefers-reduced-motion(?:\s*:\s*(reduce|no-preference))?\s*\)/gi;
  const patches = new Map<MediaList, string>();
  const seen = new Set<CSSStyleSheet>();
  let unreadableSheets = 0;
  let failedWrites = 0;
  const add = (media?: MediaList) => {
    if (media && media.mediaText.replace(pattern, "") !== media.mediaText) patches.set(media, media.mediaText);
  };
  const visit = (sheet: CSSStyleSheet) => {
    if (seen.has(sheet)) return;
    seen.add(sheet);
    try {
      add(sheet.media);
      visitRules(Array.from(sheet.cssRules));
    } catch {
      unreadableSheets++;
    }
  };
  const visitRules = (rules: CSSRule[]) => {
    for (const rule of rules as (CSSGroupingRule & { media?: MediaList; styleSheet?: CSSStyleSheet })[]) {
      add(rule.media);
      if (rule.cssRules) visitRules(Array.from(rule.cssRules));
      if (rule.styleSheet) visit(rule.styleSheet);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) visit(sheet);
  const force = (preference: Preference) => {
    for (const [media, original] of patches) {
      const overridden = original.replace(pattern, (_, value: Preference | undefined) =>
        (value?.toLowerCase() ?? "reduce") === preference ? "(min-width: 0px)" : "(max-width: 0px)",
      );
      try {
        media.mediaText = overridden;
        if (media.mediaText.replace(pattern, "") !== media.mediaText) failedWrites++;
      } catch {
        failedWrites++;
      }
    }
  };
  try {
    force("no-preference");
    const baseline = read();
    force("reduce");
    return { baseline, reduced: read(), mediaLists: patches.size, failedWrites, unreadableSheets };
  } finally {
    for (const [media, original] of patches) {
      try {
        media.mediaText = original;
      } catch {
        // The capture is confined to an ephemeral page, but restoration may fail on a readonly list.
      }
    }
  }
}

export async function inspectMotionPreference(page: KitesurfPage, mode: MotionPreferenceMode, selector?: string) {
  const read = `() => (${readMotionStyles.toString()})(${JSON.stringify(selector ?? null)}, 60)`;
  if (mode === "css") {
    const evidence = await page.evaluate<ReturnType<typeof compareCssPreference>>(
      `(${compareCssPreference.toString()})(${read})`,
    );
    const { baseline, reduced, mediaLists, failedWrites, unreadableSheets } = evidence;
    return {
      mode,
      coverage: "document-css-media",
      ...evidence,
      ...(mediaLists && !failedWrites ? compareMotionStyles(baseline, reduced) : {}),
      verdict:
        !mediaLists || failedWrites >= 2 * mediaLists
          ? "not-judged"
          : failedWrites || unreadableSheets || baseline.truncated || reduced.truncated
            ? "partial"
            : "measured",
      ...(!mediaLists ? { reason: "No readable CSS media condition for prefers-reduced-motion was found" } : {}),
    };
  }

  const sample = async (value: Preference) => {
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
    return page.evaluate<{
      observed: ReturnType<typeof readPreference>;
      styles: ReturnType<typeof readMotionStyles>;
    }>(
      `new Promise(resolve => requestAnimationFrame(() => resolve({
      observed: (${readPreference.toString()})(), styles: (${read})()
    })))`,
      true,
    );
  };
  try {
    const baseline = await sample("no-preference");
    const reduced = await sample("reduce");
    const applied =
      baseline.observed.noPreference &&
      !baseline.observed.reduce &&
      !baseline.observed.css &&
      reduced.observed.reduce &&
      !reduced.observed.noPreference &&
      reduced.observed.css;
    return {
      mode,
      coverage: "browser-media",
      baseline,
      reduced,
      ...(applied ? compareMotionStyles(baseline.styles, reduced.styles) : {}),
      verdict: applied
        ? baseline.styles.truncated || reduced.styles.truncated
          ? "partial"
          : "measured"
        : "not-judged",
      ...(!applied ? { reason: "Kitesurf did not switch both matchMedia and CSS to the requested preference" } : {}),
    };
  } catch (error) {
    return {
      mode,
      coverage: "browser-media",
      verdict: "not-judged",
      reason: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    };
  } finally {
    await page.send("Emulation.setEmulatedMedia", { features: [] }).catch(() => undefined);
  }
}

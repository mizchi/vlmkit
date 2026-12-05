import type { PngData } from "@mizchi/vlmkit-core/png-utils.ts";

/**
 * How a page expresses dark mode. Not a preference — a fact about its CSS, measured.
 *
 * Flipping `prefers-color-scheme` is the only strategy this gate exercised for its first year,
 * and it is not the common one. Measured on vite.dev: `prefers-color-scheme` appears ZERO times
 * in its stylesheets while `.dark` appears 47, including `:root.dark`. The gate reported
 * `theme pixel delta: 0.0% (page barely responds to color scheme)` and
 * `unthemed components: 8 of 8` for a site with a working theme toggle — a false claim about
 * the majority strategy (Tailwind `darkMode: "class"`, VitePress, next-themes, Docusaurus's
 * `data-theme`).
 */
export type ThemeStrategy = "media" | "class" | "attribute" | "none";

export interface ThemeStrategyDetection {
  strategy: ThemeStrategy;
  /** `prefers-color-scheme: dark` rule count found in readable stylesheets. */
  mediaRules: number;
  /** The root class or attribute the dark render applied, when not `media`. */
  darkSelector?: string;
  /** Stylesheets the browser refused to expose (cross-origin) — the blind spot in the count. */
  unreadableSheets: number;
}

/**
 * Read the page's own CSS and report which dark-mode strategy it uses.
 *
 * Counting rules rather than trusting one match: a single stray `.dark` in a vendor reset must
 * not outvote a page built on the media query. Class candidates are checked against what is
 * actually in the stylesheets, so a page with no dark styling at all still reports `none` and
 * gets today's advice.
 */
export const DETECT_THEME_STRATEGY = `(() => {
  // Written without a single regex built from a string, and with no nested quote characters.
  // The first version used new RegExp("...\\\\s...") inside this template literal and shipped a
  // broken script twice over: the backslashes collapsed, so the emitted pattern was
  // [s,>+~] (matching a literal "s") and the attribute test did not even parse. Plain string
  // work is longer here and cannot be silently mangled by one more layer of escaping.
  const CLASS_CANDIDATES = ["dark", "dark-mode", "theme-dark", "dark-theme"];
  const ATTR_CANDIDATES = ["data-theme", "data-mode", "data-color-scheme", "data-bs-theme"];
  const DELIMS = [" ", ">", "+", "~", ":", "[", ".", ""];
  // A selector themes the PAGE when the class sits on the root (or on nothing, i.e. a bare
  // descendant scope). A component called .dark-badge says nothing about the strategy, which is
  // why this is prefix-plus-delimiter rather than a substring test.
  const themesPage = (selector, cls) => selector.split(",").some((part) => {
    const p = part.trim();
    for (const prefix of ["." + cls, "html." + cls, ":root." + cls, "body." + cls]) {
      if (!p.startsWith(prefix)) continue;
      if (DELIMS.indexOf(p.charAt(prefix.length)) !== -1) return true;
    }
    return false;
  });
  const namesDarkAttr = (selector, attr) => selector.split(",").some((part) => {
    const p = part.trim();
    const at = p.indexOf("[" + attr);
    if (at === -1) return false;
    const close = p.indexOf("]", at);
    return close !== -1 && p.slice(at, close).indexOf("dark") !== -1;
  });
  let mediaRules = 0, unreadable = 0;
  const classHits = new Map(), attrHits = new Map();
  const walk = (rules) => {
    for (const rule of rules) {
      const condition = String(rule.conditionText || (rule.media && rule.media.mediaText) || "");
      if (condition && condition.split(" ").join("").indexOf("prefers-color-scheme:dark") !== -1) {
        mediaRules += rule.cssRules ? rule.cssRules.length : 1;
      }
      const sel = rule.selectorText;
      if (sel) {
        for (const c of CLASS_CANDIDATES) {
          if (themesPage(sel, c)) classHits.set(c, (classHits.get(c) || 0) + 1);
        }
        for (const a of ATTR_CANDIDATES) {
          if (namesDarkAttr(sel, a)) attrHits.set(a + "=dark", (attrHits.get(a + "=dark") || 0) + 1);
        }
      }
      if (rule.cssRules) walk(rule.cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try { walk(Array.from(sheet.cssRules)); } catch (e) { unreadable++; }
  }
  const best = (m) => Array.from(m.entries()).sort((a, b) => b[1] - a[1])[0];
  const topClass = best(classHits), topAttr = best(attrHits);
  const classCount = topClass ? topClass[1] : 0;
  const attrCount = topAttr ? topAttr[1] : 0;
  // Counting rules rather than trusting one match: a stray .dark in a vendor reset must not
  // outvote a page built on the media query, and a page can carry both.
  if (mediaRules > 0 && mediaRules >= classCount && mediaRules >= attrCount) {
    return { strategy: "media", mediaRules: mediaRules, unreadableSheets: unreadable };
  }
  if (classCount > 0 && classCount >= attrCount) {
    return { strategy: "class", mediaRules: mediaRules, darkSelector: topClass[0], unreadableSheets: unreadable };
  }
  if (attrCount > 0) {
    return { strategy: "attribute", mediaRules: mediaRules, darkSelector: topAttr[0], unreadableSheets: unreadable };
  }
  return { strategy: "none", mediaRules: mediaRules, unreadableSheets: unreadable };
})()`;

export const THEME_INERT_DELTA = 0.02;

export function measureThemePixelDelta(light: PngData, dark: PngData): number {
  if (light.width !== dark.width || light.height !== dark.height)
    throw new Error("Theme screenshots have different dimensions");
  let changedPixels = 0;
  for (let i = 0; i < light.data.length; i += 4) {
    const delta =
      Math.abs(light.data[i]! - dark.data[i]!) +
      Math.abs(light.data[i + 1]! - dark.data[i + 1]!) +
      Math.abs(light.data[i + 2]! - dark.data[i + 2]!);
    if (delta >= 24) changedPixels++;
  }
  return changedPixels / (light.width * light.height);
}

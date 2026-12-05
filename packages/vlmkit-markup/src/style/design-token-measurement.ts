export interface DesignTokenConfig {
  radius?: number[];
  spacing?: number[];
  zIndex?: number[];
  /** Max number of distinct non-trivial box-shadow values across the page. */
  shadowTiers?: number;
  /** Tolerance in px for "on the scale" (default 0.5). */
  tolerance?: number;
}

const DEFAULT_CONFIG: Required<Omit<DesignTokenConfig, "tolerance">> & { tolerance: number } = {
  radius: [0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 48, 999],
  spacing: [0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96],
  zIndex: [0, 1, 10, 100, 1000, 9999],
  shadowTiers: 5,
  tolerance: 0.5,
};

export interface ScaleViolation {
  property: "border-radius" | "padding" | "margin" | "z-index";
  path: string;
  tag: string;
  /** Actual computed value as a number (px or unit-less for z-index). */
  value: number;
  /** Closest in-scale value. */
  nearest: number;
  /** Per-side suffix for padding/margin diagnostics — top/right/bottom/left. */
  side?: "top" | "right" | "bottom" | "left";
}

export interface ShadowFinding {
  /** Distinct shadow values found on the page. */
  distinctShadows: string[];
  allowedTiers: number;
}

export interface DesignTokenAnalysis {
  source: string;
  /** Echo of `--strict`: the severity the gate's findings were emitted at. */
  strict?: boolean;
  viewport: { width: number; height: number };
  config: Required<DesignTokenConfig>;
  inspectedCount: number;
  violations: ScaleViolation[];
  shadow: ShadowFinding;
}

export const SAMPLE_SCRIPT = `
(function sample() {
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
  function px(v) {
    const n = parseFloat(v);
    return isFinite(n) ? n : 0;
  }
  /*
   * Is this margin the used value of "auto"?
   *
   * getComputedStyle RESOLVES auto margins to pixels: a centred block reports
   * "margin-left: 144px" and a flex item with margin-left:auto reported 1048.12px on the
   * solitaire toolbar. Compared against a spacing scale those read as enormous violations,
   * and they fired on the three most ordinary layout idioms there are - margin:0 auto,
   * max-width centring, and auto as a flex spacer. An auto margin is a layout instruction,
   * not a spacing token, and has no business in this report.
   *
   * Typed OM answers exactly rather than by guess: computedStyleMap() keeps auto as a
   * CSSKeywordValue where getComputedStyle has already thrown it away. Absent (non-Chromium),
   * every margin is kept, so the gate degrades to its old noisier self rather than to silence.
   */
  function autoMargins(el) {
    const flags = { top: false, right: false, bottom: false, left: false };
    if (typeof el.computedStyleMap !== "function") return flags;
    try {
      const map = el.computedStyleMap();
      for (const side of ["top", "right", "bottom", "left"]) {
        const v = map.get("margin-" + side);
        if (v && String(v) === "auto") flags[side] = true;
      }
    } catch (_) { /* Typed OM present but refused this property; keep every margin. */ }
    return flags;
  }
  const out = [];
  const allEls = document.body.querySelectorAll("*");
  let n = 0;
  for (const el of allEls) {
    if (n > 800) break;
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    /*
     * The sr-only / visually-hidden box: 2px or less on BOTH axes. Same threshold and same
     * reasoning as the srOnlyShaped predicate in integrity-check, which already exempts these
     * from its clipped-text rule. A 1x1 box that exists for a screen reader has no design to
     * conform to, and the idiom reaches the scale by way of margin:-1px, so it reported three
     * violations per live region.
     */
    if (r.width <= 2 && r.height <= 2) continue;
    n++;
    out.push({
      path: shortPath(el),
      tag: el.tagName.toLowerCase(),
      borderRadius: {
        tl: px(cs.borderTopLeftRadius),
        tr: px(cs.borderTopRightRadius),
        br: px(cs.borderBottomRightRadius),
        bl: px(cs.borderBottomLeftRadius),
      },
      padding: {
        top: px(cs.paddingTop), right: px(cs.paddingRight),
        bottom: px(cs.paddingBottom), left: px(cs.paddingLeft),
      },
      margin: {
        top: px(cs.marginTop), right: px(cs.marginRight),
        bottom: px(cs.marginBottom), left: px(cs.marginLeft),
      },
      marginAuto: autoMargins(el),
      zIndex: cs.zIndex,
      boxShadow: cs.boxShadow,
    });
  }
  return out;
})()
`;

export interface DesignTokenSample {
  path: string;
  tag: string;
  borderRadius: { tl: number; tr: number; br: number; bl: number };
  padding: { top: number; right: number; bottom: number; left: number };
  margin: { top: number; right: number; bottom: number; left: number };
  /**
   * Which margins were specified `auto`, which `getComputedStyle` has already resolved to px.
   * Optional so a sample captured before this field existed still parses; absent reads as "no
   * margin was auto", which keeps every margin in the report rather than silently dropping some.
   */
  marginAuto?: { top: boolean; right: boolean; bottom: boolean; left: boolean };
  zIndex: string;
  boxShadow: string;
}

function nearestOnScale(value: number, scale: number[]): number {
  let best = scale[0]!;
  let bestDist = Math.abs(value - best);
  for (const s of scale) {
    const d = Math.abs(value - s);
    if (d < bestDist) {
      best = s;
      bestDist = d;
    }
  }
  return best;
}

function isOnScale(value: number, scale: number[], tolerance: number): boolean {
  for (const s of scale) {
    if (Math.abs(value - s) <= tolerance) return true;
  }
  return false;
}

/** Normalize a box-shadow string for grouping. Replaces explicit colors
 * with their hex equivalents so `rgb(0,0,0)` and `#000000` collapse. */
function normalizeShadow(s: string): string {
  if (!s || s === "none") return "none";
  // Collapse whitespace, replace rgb() with hex.
  return s.replace(/\s+/g, " ").replace(/rgba?\(([^)]+)\)/g, (_, body: string) => {
    const parts = body.split(",").map((x: string) => parseFloat(x.trim()));
    const [r, g, b, a] = parts;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return body;
    const h = (n: number) => Math.round(n).toString(16).padStart(2, "0");
    const hex = `#${h(r as number)}${h(g as number)}${h(b as number)}`;
    return a !== undefined && a !== 1 ? `${hex}@${a}` : hex;
  });
}

export function judgeDesignTokens(
  samples: readonly DesignTokenSample[],
  options: { source: string; viewport: DesignTokenAnalysis["viewport"]; config?: DesignTokenConfig; strict?: boolean },
): DesignTokenAnalysis {
  const config: Required<DesignTokenConfig> = {
    ...DEFAULT_CONFIG,
    ...options.config,
  };

  // Per-element scale checks. Dedupe by path (same element captured
  // once even if reported by multiple text nodes).
  const byPath = new Map<string, DesignTokenSample>();
  for (const s of samples) if (!byPath.has(s.path)) byPath.set(s.path, s);

  const violations: ScaleViolation[] = [];
  const distinctShadows = new Set<string>();
  for (const s of byPath.values()) {
    // border-radius — check each corner.
    for (const corner of ["tl", "tr", "br", "bl"] as const) {
      const v = s.borderRadius[corner];
      if (v === 0) continue;
      if (!isOnScale(v, config.radius, config.tolerance)) {
        violations.push({
          property: "border-radius",
          path: s.path,
          tag: s.tag,
          value: v,
          nearest: nearestOnScale(v, config.radius),
        });
        break; // one report per element is enough
      }
    }
    // padding + margin per side.
    for (const prop of ["padding", "margin"] as const) {
      for (const side of ["top", "right", "bottom", "left"] as const) {
        const v = s[prop][side];
        if (v === 0) continue;
        // An `auto` margin is a layout instruction, not a spacing token — see `autoMargins`.
        if (prop === "margin" && s.marginAuto?.[side]) continue;
        if (!isOnScale(v, config.spacing, config.tolerance)) {
          violations.push({
            property: prop,
            path: s.path,
            tag: s.tag,
            value: v,
            nearest: nearestOnScale(v, config.spacing),
            side,
          });
        }
      }
    }
    // z-index (only when not "auto").
    if (s.zIndex && s.zIndex !== "auto") {
      const v = parseInt(s.zIndex, 10);
      if (Number.isFinite(v) && !isOnScale(v, config.zIndex, config.tolerance)) {
        violations.push({
          property: "z-index",
          path: s.path,
          tag: s.tag,
          value: v,
          nearest: nearestOnScale(v, config.zIndex),
        });
      }
    }
    // box-shadow — collect distinct normalized values.
    const sh = normalizeShadow(s.boxShadow);
    if (sh !== "none") distinctShadows.add(sh);
  }

  // Sort violations: by property then by largest delta.
  violations.sort((a, b) => {
    if (a.property !== b.property) return a.property.localeCompare(b.property);
    return Math.abs(b.value - b.nearest) - Math.abs(a.value - a.nearest);
  });

  const shadow: ShadowFinding = {
    distinctShadows: [...distinctShadows].sort(),
    allowedTiers: config.shadowTiers,
  };

  return {
    source: options.source,
    viewport: options.viewport,
    config,
    inspectedCount: byPath.size,
    violations,
    shadow,
    ...(options.strict ? { strict: true } : {}),
  };
}

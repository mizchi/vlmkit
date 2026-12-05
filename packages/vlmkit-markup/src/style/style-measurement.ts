import { CONTRAST_BACKGROUND_JS } from "../contrast-background.ts";
import { STYLE_SAMPLING_JS } from "./style-sampling.ts";

/**
 * Collect every visible layout box.
 *
 * `leaf` is computed after the walk because it needs descendants: a box carries
 * text of its own only if none of its collected descendants does. That
 * distinction is what makes the body-size estimate the size of actual
 * paragraphs rather than of every wrapper that inherits one.
 */
export const COLLECT_COMPOSITION = `(() => {
  ${STYLE_SAMPLING_JS}
  const boxes = [];
  const indexOf = new Map();
  for (const el of document.querySelectorAll("body *")) {
    // An SVG's internals are drawing instructions, not layout boxes.
    if (el.closest("svg")) continue;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    // display:contents has no box, so it must not become a grouping parent.
    if (cs.display === "contents") continue;
    let parent = -1;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (indexOf.has(p)) { parent = indexOf.get(p); break; }
    }
    const i = boxes.length;
    indexOf.set(el, i);
    const tag = el.tagName.toLowerCase();
    boxes.push({
      i, parent, selector: path(el), tag,
      heading: /^h[1-6]$/.test(tag) ? Number(tag.slice(1)) : 0,
      x: Math.round(r.x * 10) / 10,
      y: Math.round((r.y + window.scrollY) * 10) / 10,
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
      position: cs.position,
      fontSize: px(cs.fontSize),
      fontWeight: Number(cs.fontWeight) || 400,
      bg: cs.backgroundColor,
      border: px(cs.borderTopWidth),
      radius: px(cs.borderTopLeftRadius),
      textLen: (el.textContent || "").trim().length,
      leaf: false,
    });
  }
  const hasTextDescendant = new Array(boxes.length).fill(false);
  for (const b of boxes) {
    if (b.textLen === 0) continue;
    for (let p = b.parent; p >= 0; p = boxes[p].parent) hasTextDescendant[p] = true;
  }
  for (const b of boxes) b.leaf = b.textLen > 0 && !hasTextDescendant[b.i];
  return { boxes, viewport: { width: window.innerWidth, height: window.innerHeight } };
})()`;

/**
 * Collect role-grouped style signatures and spacing usage.
 *
 * Role inference is deliberately narrow: an explicit `role`, or a tag whose
 * semantics are unambiguous. `input`, `select` and `textarea` are kept as
 * SEPARATE roles — grouping them as one "field" role produced a false drift
 * signal in the study, because the browser styles them differently by design.
 *
 * Non-resting states (disabled, pressed, expanded, current, selected,
 * checked) are excluded: a pressed button legitimately differs from an
 * unpressed one. Measured impact — this alone took the S19 fixture from 6
 * apparent signatures to 3 real ones.
 */
export const COLLECT_DESIGN_SAMPLES = `(() => {
  const excludedSelectors = [];
  const exclusions = excludedSelectors.map((selector) => {
    try {
      return { selector, matches: document.querySelectorAll(selector).length, elements: 0 };
    } catch (error) {
      throw new Error('invalid --exclude selector "' + selector + '": ' + error.message);
    }
  });
  ${STYLE_SAMPLING_JS}
  const STATE = ":disabled,[aria-disabled=true],[aria-pressed=true],[aria-expanded=true],[aria-current],[aria-selected=true],:checked";
  // Text the browser paints that the DOM does not expose as a child text node:
  // input[type=button] paints its \`value\`, a text input paints its value and
  // placeholder, a select paints the chosen option. textContent is "" for all
  // three, so a textContent-only test would drop the font comparison from
  // exactly the elements whose entire box is text.
  const IMPLICIT_TEXT = "input,select,textarea";
  // <title>/<desc> inside an SVG are tooltip and a11y metadata, never painted.
  // MapLibre's zoom buttons carry <title>Zoom in</title>, which would otherwise
  // make every icon-only control read as text-bearing and defeat the whole fix.
  const UNPAINTED_TEXT = "script,style,template,title,desc,metadata";
  const paintsText = (el) => {
    if (el.matches && el.matches(IMPLICIT_TEXT)) return true;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      if (node.parentElement && node.parentElement.closest(UNPAINTED_TEXT)) continue;
      return true;
    }
    // An icon-FONT glyph lives in generated content and scales with font-size,
    // so \`content: "\\f00c"\` makes the font observable even with no child text.
    // A url()/gradient \`content\` is an image and does not.
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(el, pseudo).content;
      if (!content || content === "none" || content === "normal") continue;
      if (/^(url|image|image-set|linear-gradient|radial-gradient|conic-gradient|element)\\(/.test(content)) continue;
      if (/^["']\\s*["']$/.test(content)) continue;
      return true;
    }
    return false;
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim();
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      return /^(button|submit|reset)$/.test(t) ? "button" : "input:" + t;
    }
    if (tag === "select" || tag === "textarea") return tag;
    if (/^h[1-6]$/.test(tag)) return tag;
    return null;
  };
  const samples = [], spacing = [];
  // Tally the skipped elements BY TAG. \`skipped: 28\` alone is uninterpretable —
  // v6's adopting agent could not tell whether 28 of 30 meant "the page is
  // ordinary layout markup" or "the measurement broke". \`div x24, p x3\` answers
  // it at a glance, and answers it with the page's own markup rather than prose.
  const skippedTags = {};
  let skipped = 0, statefulSkipped = 0, excludedElements = 0;
  for (const el of document.querySelectorAll("body *")) {
    // The FIRST matching selector owns the element, so the per-selector counts
    // sum to \`excludedElements\` even when two exclusions nest. A report whose
    // rows disagree with its own total is worse than no rows.
    const owner = excludedSelectors.findIndex((selector) => el.closest(selector));
    if (owner >= 0) {
      exclusions[owner].elements++;
      excludedElements++;
      continue;
    }
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const cs = getComputedStyle(el);
    for (const prop of ["paddingTop","paddingBottom","paddingLeft","paddingRight","marginTop","marginBottom","rowGap","columnGap"]) {
      const v = px(cs[prop]);
      if (v > 0) spacing.push({ selector: path(el), property: prop, value: v });
    }
    const role = roleOf(el);
    if (!role) {
      skipped++;
      const tag = el.tagName.toLowerCase();
      skippedTags[tag] = (skippedTags[tag] || 0) + 1;
      continue;
    }
    if (el.matches && el.matches(STATE)) { statefulSkipped++; continue; }
    // Rendered height is deliberately NOT in the signature: a button that is
    // taller only because its label wrapped is not a design inconsistency.
    //
    // The style FACTS, not the signature: the judge's designSample() joins them
    // (box and font halves, so a text-free element compares on the box alone),
    // which is what lets a scene from another renderer be compared the same way.
    samples.push({
      role,
      selector: path(el),
      padding: [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)],
      radius: px(cs.borderTopLeftRadius),
      borderWidth: px(cs.borderTopWidth),
      background: cs.backgroundColor,
      fontSize: px(cs.fontSize),
      fontWeight: cs.fontWeight,
      textFree: !paintsText(el),
    });
  }
  return { samples, spacing, skipped, skippedTags, statefulSkipped, exclusions, excludedElements };
})()`;

export function buildDesignSampleScript(excludeSelectors: readonly string[] = []): string {
  return COLLECT_DESIGN_SAMPLES.replace(
    "const excludedSelectors = [];",
    () => `const excludedSelectors = ${JSON.stringify([...excludeSelectors]).replaceAll("<", "\\u003c")};`,
  );
}

/**
 * Collect every visible box's colours with the role its element plays.
 *
 * Interpolates `CONTRAST_BACKGROUND_JS`, so a gradient behind something stays
 * `composite: true` — a refusal, not a guess — and `lab()` / `oklch()` resolve
 * through the browser's own rasterisation.
 *
 * Contains no backticks and no interpolation of its own beyond that one
 * fragment, for the reason its header gives.
 */
export const COLLECT_COLOR_ROLES = `(() => {
  ${CONTRAST_BACKGROUND_JS}
  ${STYLE_SAMPLING_JS}

  const hex = (c) => "#" + c.slice(0, 3).map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")).join("");
  const SKIP_TAGS = new Set(["script", "style", "head", "meta", "link", "title", "noscript", "template", "br", "wbr"]);
  // Colour's own answer to "is this on the page", because the shared visible() is
  // shaped for geometry: it skips an off-screen content-visibility: auto section,
  // and a footer drawn that way is still paint the page has. What colour must not
  // count is content that is never painted until someone opens it. A closed
  // details element is exactly that, and checkVisibility says so whatever it is
  // asked, while its descendants still report a size, because asking for one
  // forces layout. Reading only the size put 5615 collapsed elements into
  // css-tricks' palette and made its comment boxes the page's largest surface.
  const painted = (el) => {
    const shown = typeof el.checkVisibility === "function"
      ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      : visible(el);
    if (!shown || inheritedOpacity(el) < 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };
  const ownText = (el) => {
    let n = 0;
    for (const node of el.childNodes) if (node.nodeType === 3) n += (node.nodeValue || "").trim().length;
    return n;
  };
  const SIDES = ["Top", "Right", "Bottom", "Left"];
  const drawnBorders = (cs) => {
    const out = [];
    for (const side of SIDES) {
      const w = parseFloat(cs["border" + side + "Width"]) || 0;
      const style = cs["border" + side + "Style"];
      if (w <= 0 || style === "none" || style === "hidden") continue;
      const c = parseColor(cs["border" + side + "Color"]);
      if (!c || c[3] <= 0.05) continue;
      out.push({ side: side.toLowerCase(), w: w, color: c });
    }
    return out;
  };

  // --- palette -------------------------------------------------------------
  const tally = { surfaces: new Map(), ink: new Map(), marks: new Map(), interactive: new Map() };
  const add = (into, h, area, sample) => {
    const e = into.get(h) || { hex: h, area: 0, count: 0, samples: [] };
    e.area += area; e.count++;
    if (e.samples.length < 3) e.samples.push(sample);
    into.set(h, e);
  };
  const unreadable = new Map();
  const noteUnreadable = (property, value, sample) => {
    const e = unreadable.get(property) || { property: property, count: 0, samples: [] };
    e.count++;
    if (e.samples.length < 2 && e.samples.indexOf(value) === -1) e.samples.push(value);
    unreadable.set(property, e);
  };

  const INTERACTIVE_SEL = "a[href], button, input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [role=option], [contenteditable=true]";
  const isInteractive = (el) => el.matches(INTERACTIVE_SEL) && !(el.tagName === "A" && !el.hasAttribute("href"));

  let boxes = 0;
  for (const el of document.querySelectorAll("*")) {
    const tag = el.tagName.toLowerCase();
    if (SKIP_TAGS.has(tag)) continue;
    if (el.closest("svg") && tag !== "svg") continue;
    if (!painted(el)) continue;
    boxes++;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const area = Math.round(r.width * r.height);
    const sel = path(el);

    const bg = parseColor(cs.backgroundColor);
    if (bg === null && cs.backgroundColor) noteUnreadable("background-color", cs.backgroundColor, sel);
    if (bg && bg[3] > 0.05) add(tally.surfaces, hex(bg), area, sel);

    if (ownText(el) > 0) {
      const fg = parseColor(cs.color);
      if (fg === null) noteUnreadable("color", cs.color, sel);
      else {
        const behind = resolveTextBackground(el);
        add(tally.ink, hex(blendColor(behind.bg, fg)), area, sel);
      }
    }
    for (const b of drawnBorders(cs)) {
      const along = b.side === "top" || b.side === "bottom" ? r.width : r.height;
      add(tally.marks, hex(b.color), Math.round(b.w * along), sel);
    }
  }

  // --- controls (WCAG 1.4.11) ---------------------------------------------
  // Only controls whose EXTENT is the affordance. A checkbox, radio, colour
  // swatch or range is drawn by the platform and a submit button carries its own
  // label, so none of those is a field whose boundary is the only thing saying
  // where to type.
  const OPAQUE_INPUT_TYPES = new Set(["hidden", "submit", "button", "reset", "image", "color", "range", "checkbox", "radio", "file"]);
  const controls = [], controlsSkipped = [];
  for (const el of document.querySelectorAll("input, textarea, select, [contenteditable=true]")) {
    if (!painted(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && OPAQUE_INPUT_TYPES.has((el.getAttribute("type") || "text").toLowerCase())) continue;
    const sel = path(el);
    const behind = resolveTextBackground(el.parentElement || el);
    if (behind.composite) { controlsSkipped.push({ selector: sel, reason: "background-image behind the control" }); continue; }
    const cs = getComputedStyle(el);
    const own = parseColor(cs.backgroundColor);
    // An outline only stands in for a boundary when it is actually painted. A
    // reset that writes a 1px solid TRANSPARENT outline — to reserve the space a
    // focus ring will need — would otherwise suppress a real finding, which is
    // the same class of hole as counting a zero-width border-color.
    const outlineW = parseFloat(cs.outlineWidth) || 0;
    const outlineColor = parseColor(cs.outlineColor);
    const outlinePainted = outlineW > 0
      && cs.outlineStyle !== "none" && cs.outlineStyle !== "hidden"
      && !!outlineColor && outlineColor[3] > 0.05;
    // Resolved colours, not ratios: the judge's controlBoundary() does the arithmetic,
    // so a control from any renderer is measured by the same code as this one.
    controls.push({
      selector: sel, tag: tag, on: behind.bg,
      fill: own && own[3] > 0.05 ? own : null,
      borders: drawnBorders(cs).map((b) => b.color),
      hasShadow: (cs.boxShadow || "none") !== "none",
      hasOutline: outlinePainted,
    });
  }

  // --- links in a prose flow (WCAG 1.4.1 / G183) --------------------------
  const flows = new Set();
  for (const a of document.querySelectorAll("a[href]")) if (a.parentElement) flows.add(a.parentElement);
  const links = [];
  for (const flow of flows) {
    if (!painted(flow)) continue;
    const kids = [];
    for (const c of flow.children) if (c.matches("a[href]") && painted(c)) kids.push(c);
    if (kids.length === 0) continue;
    const flowCs = getComputedStyle(flow);
    const bodyInk = parseColor(flowCs.color);
    if (!bodyInk) continue;
    const behind = resolveTextBackground(flow);
    const prose = ownText(flow);
    for (const a of kids) {
      const cs = getComputedStyle(a);
      const linkInk = parseColor(cs.color);
      if (!linkInk) continue;
      const bordered = drawnBorders(cs).length > 0;
      const fill = parseColor(cs.backgroundColor);
      // The two inks and the surface under them; the judge's linkCue() composites and
      // compares. A background image behind the flow is shipped as null — refused, not
      // guessed — exactly as the ratio used to be.
      links.push({
        selector: path(a), flow: path(flow), proseChars: prose,
        link: linkInk, body: bodyInk,
        behind: behind.composite ? null : behind.bg,
        underlined: (cs.textDecorationLine || "").indexOf("underline") !== -1,
        weightStep: Math.abs((Number(cs.fontWeight) || 400) - (Number(flowCs.fontWeight) || 400)),
        hasFill: !!(fill && fill[3] > 0.05),
        hasBorder: bordered,
      });
    }
  }

  // Interactive ink: once per control, and read off the CONTROL rather than off
  // the boxes inside it. Counting every ink-bearing descendant instead made
  // css-tricks' nav — every link wrapping a span — outvote the page's real link
  // colour, 404 white to 410 blue, because each nav link counted twice.
  for (const el of document.querySelectorAll(INTERACTIVE_SEL)) {
    if (!isInteractive(el) || !painted(el)) continue;
    const cs = getComputedStyle(el);
    const fg = parseColor(cs.color);
    if (!fg) continue;
    const r = el.getBoundingClientRect();
    const behind = resolveTextBackground(el);
    add(tally.interactive, hex(blendColor(behind.bg, fg)), Math.round(r.width * r.height), path(el));
  }

  const rank = (m) => [...m.values()].sort((a, b) => b.area - a.area);
  const pageBehind = resolveTextBackground(document.body || document.documentElement);
  return {
    palette: { surfaces: rank(tally.surfaces), ink: rank(tally.ink), marks: rank(tally.marks) },
    baseHex: hex(pageBehind.bg),
    interactiveInk: rank(tally.interactive),
    controls: controls, controlsSkipped: controlsSkipped, links: links,
    unreadable: [...unreadable.values()],
    boxes: boxes,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
})()`;

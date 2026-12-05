import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";
import { CONTRAST_BACKGROUND_JS } from "../contrast-background.ts";

import type { IntegrityFinding } from "@mizchi/vlmkit-judge/integrity.ts";

export const DEFAULT_INTEGRITY_VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 768, height: 900 },
  { width: 375, height: 700 },
];

export function integrityViewport(width: number) {
  return DEFAULT_INTEGRITY_VIEWPORTS.find((viewport) => viewport.width === width) ?? { width, height: 800 };
}

export function integrityFindingKey(f: IntegrityFinding): string {
  const extra =
    f.kind === "js-error"
      ? String(f.evidence?.text ?? f.message)
      : f.kind === "failed-stylesheet" || f.kind === "broken-font" || f.kind === "broken-image"
        ? String(f.evidence?.url ?? f.evidence?.src ?? f.evidence?.family ?? "")
        : "";
  return `${f.kind}|${f.selector ?? ""}|${extra}`;
}

// ---------------------------------------------------------------------------
// In-page collectors

/** Text blocks with the stacking metadata the collision exemptions need. */
export const COLLECT_OCCLUSIONS = `(() => {
  ${STABLE_SELECTOR_JS}
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const alphaOf = (color) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(color || "");
    if (!m) return 0;
    const p = m[1].split(",").map((s) => parseFloat(s));
    return p.length >= 4 ? p[3] : 1;
  };
  const OPAQUE_TAGS = new Set(["IMG", "CANVAS", "VIDEO", "SVG", "PICTURE"]);
  // Effective opacity: CSS opacity multiplies down the ancestor chain, and an
  // element that paints nothing cannot occlude anything. Found on a real
  // authenticated app (2026-08-01 Swag Labs audit): the styled-select pattern
  // puts a native <select> with opacity 0.001 over a visible span, and its
  // background-color alpha is 1 — so an alpha-only test called a deliberately
  // invisible overlay an opaque occluder.
  const effectiveOpacity = (el) => {
    let o = 1;
    for (let p = el; p && p.nodeType === 1; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.visibility === "hidden" || cs.display === "none") return 0;
      const v = parseFloat(cs.opacity);
      if (Number.isFinite(v)) o *= v;
      if (o < 0.05) return o;
    }
    return o;
  };
  const paintsOpaquely = (el) => {
    if (effectiveOpacity(el) < 0.5) return false;
    if (OPAQUE_TAGS.has(el.tagName)) return true;
    const cs = getComputedStyle(el);
    if ((cs.backgroundImage || "none") !== "none") return true;
    return alphaOf(cs.backgroundColor) >= 0.5;
  };
  const out = [];
  // Force hit-testing back on so pointer-events:none overlays are visible
  // to elementFromPoint (see the note above). Removed in the finally.
  const peOverride = document.createElement("style");
  peOverride.textContent = "*, *::before, *::after { pointer-events: auto !important; }";
  document.head.appendChild(peOverride);
  try {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (!(node.nodeValue || "").trim()) continue;
    const el = node.parentElement;
    if (!el || SKIP.has(el.tagName)) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
    // Transparent through an ancestor: content still waiting under its skeleton is not painted, so
    // nothing covers it (a loading card's content read occluded-text "held 0-1650ms", authoring v1).
    if (effectiveOpacity(el) < 0.05) continue;
    // The far side of a flip card: turned away with backface-visibility: hidden, it is not painted,
    // so nothing covers it (an answer face read "painted over by" its question, round 9).
    const normalZ = (e) => {
      let M = new DOMMatrix();
      for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
        const tf = getComputedStyle(n).transform;
        if (tf && tf !== "none") M = new DOMMatrix(tf).multiply(M);
      }
      return M.m33;
    };
    let facesAwayHidden = false;
    for (let p = el; p && p !== document.documentElement && !facesAwayHidden; p = p.parentElement) {
      if (getComputedStyle(p).backfaceVisibility === "hidden" && normalZ(p) < -0.01) facesAwayHidden = true;
    }
    if (facesAwayHidden) continue;
    const facesAway = normalZ(el) < -0.01;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width >= 4 && r.height >= 4);
    if (rects.length === 0) continue;
    // Occlusion is only meaningful where the glyphs are actually painted.
    // Text clipped away by its own / an ancestor's overflow box (sr-only,
    // Kellum image replacement, text-indent tricks) is the invisible-text
    // probes' business — hit-testing those points would blame whatever
    // happens to be painted there. Clamp sampling to the ancestor clip.
    let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      const clipsX = pcs.overflowX !== "visible";
      const clipsY = pcs.overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      const b = p.getBoundingClientRect();
      if (clipsX) { clip.left = Math.max(clip.left, b.left); clip.right = Math.min(clip.right, b.right); }
      if (clipsY) { clip.top = Math.max(clip.top, b.top); clip.bottom = Math.min(clip.bottom, b.bottom); }
    }
    if (clip.right - clip.left < 4 || clip.bottom - clip.top < 4) continue;
    let sampled = 0;
    let occluded = 0;
    const hits = new Map();
    for (const r of rects.slice(0, 3)) {
      const y = r.top + r.height / 2;
      if (y < clip.top || y >= clip.bottom) continue;
      for (const fx of [0.125, 0.375, 0.625, 0.875]) {
        const x = r.left + r.width * fx;
        if (x < clip.left || x >= clip.right) continue;
        sampled++;
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
        if (!paintsOpaquely(hit)) continue;
        occluded++;
        hits.set(hit, (hits.get(hit) || 0) + 1);
      }
    }
    if (sampled >= 3 && occluded >= 2 && occluded / sampled >= 0.5) {
      let top = null;
      for (const [h, n] of hits) if (!top || n > top[1]) top = [h, n];
      let pinnedEscapable = false;
      if (top) {
        let pinned = null;
        for (let p = top[0]; p && p !== document.body; p = p.parentElement) {
          const pos = getComputedStyle(p).position;
          if (pos === "fixed" || pos === "sticky") { pinned = p; break; }
        }
        if (pinned) {
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight);
          const textBottom = rects[0].bottom;
          const barTop = pinned.getBoundingClientRect().top;
          pinnedEscapable = maxScroll >= textBottom - barTop;
        }
      }
      out.push({
        selector: stableSelector(el),
        text: (node.nodeValue || "").replace(/\\s+/g, " ").trim().slice(0, 60),
        occluder: top ? stableSelector(top[0]) : "?",
        coverage: occluded / sampled,
        sampled,
        ariaHidden: !!el.closest('[aria-hidden="true"]'),
        pinnedEscapable,
        ...(facesAway ? { facesAway: true } : {}),
      });
    }
  }
  return out;
  } finally {
    peOverride.remove();
  }
})()`;

export const COLLECT_INTEGRITY_TEXT = `(() => {
  // Glyph ink is smaller than the line box it sits in. Measure the slack so
  // the collision test can compare ink bands instead of boxes: a designed
  // negative-leading or pull-up overlaps boxes while the glyphs keep a clear
  // gap (measured 2px on the kicker/heading idiom, which the box test
  // reported as a collision).
  const inkCtx = (() => { try { return document.createElement("canvas").getContext("2d"); } catch { return null; } })();
  const inkInsetOf = (el, text) => {
    if (!inkCtx || !text) return 0;
    try {
      const cs = getComputedStyle(el);
      inkCtx.font = [cs.fontStyle, cs.fontWeight, cs.fontSize, cs.fontFamily].filter(Boolean).join(" ");
      const m = inkCtx.measureText(text.slice(0, 200));
      const ink = (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0);
      if (!(ink > 0)) return 0;
      const fontSize = parseFloat(cs.fontSize) || 0;
      const lh = cs.lineHeight === "normal" ? fontSize * 1.2 : (parseFloat(cs.lineHeight) || fontSize);
      // Never claim more slack than the box has, never negative (tight
      // leading makes lh < ink, i.e. zero slack rather than anti-slack).
      return Math.max(0, Math.min((lh - ink) / 2, fontSize * 0.5));
    } catch { return 0; }
  };
  ${STABLE_SELECTOR_JS}
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const buckets = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const raw = node.nodeValue || "";
    if (!raw.trim()) continue;
    const el = node.parentElement;
    if (!el || SKIP.has(el.tagName)) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
    // Self-style checks miss content-visibility skipping, which is how a
    // CLOSED <details> hides its subtree: the descendants keep layout boxes
    // (measured 184x56 at y=9137 inside MDN's collapsed sidebar) while being
    // invisible. Stacked hidden items overlap perfectly, so they read as
    // collisions. checkVisibility() is the only reliable test for it.
    if (typeof el.checkVisibility === "function"
      && !el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue;
    let block = el;
    while (block && block !== document.body) {
      const d = getComputedStyle(block).display;
      if (d !== "inline" && d !== "contents") break;
      block = block.parentElement;
    }
    if (!block) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    if (rects.length === 0) continue;
    // The clip clamp. COLLECT_OCCLUSIONS computes the same intersection for the same
    // reason — glyphs are only painted inside every clipping ancestor — and this collector
    // not doing it is what made a masked "fade out" section collide with the section below.
    // Includes overflow auto/scroll, matching that collector: content scrolled out of a
    // scrollport is not painted where its box says either. The cost is a genuine collision
    // hidden inside a scrollport going unreported, which is the right side of the trade for a
    // fail-severity rule — a false fail on a real page is what makes a gate get turned off.
    let clipL = -Infinity, clipT = -Infinity, clipR = Infinity, clipB = Infinity;
    // Which ancestor owns each binding edge. Naming merely the nearest clipping ancestor sent
    // the reader to the wrong element: on vite.dev the innermost testimonial card also has
    // non-visible overflow, while the edge that actually cut the text is the masked wall
    // 800px up. The exemption names the element whose edge did the cutting.
    let ownerL = null, ownerT = null, ownerR = null, ownerB = null;
    for (let p = block; p && p !== document.documentElement; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      const clipsX = pcs.overflowX !== "visible";
      const clipsY = pcs.overflowY !== "visible";
      if (!clipsX && !clipsY) continue;
      const pb = p.getBoundingClientRect();
      if (clipsX) {
        if (pb.left + scrollX > clipL) { clipL = pb.left + scrollX; ownerL = p; }
        if (pb.right + scrollX < clipR) { clipR = pb.right + scrollX; ownerR = p; }
      }
      if (clipsY) {
        if (pb.top + scrollY > clipT) { clipT = pb.top + scrollY; ownerT = p; }
        if (pb.bottom + scrollY < clipB) { clipB = pb.bottom + scrollY; ownerB = p; }
      }
    }
    let b = buckets.get(block);
    if (!b) {
      let overlay = false;
      let zIndex = 0;
      let zFound = false;
      let ariaHidden = false;
      for (let p = block; p && p !== document.documentElement; p = p.parentElement) {
        const ps = getComputedStyle(p);
        if (ps.position === "absolute" || ps.position === "fixed") overlay = true;
        if (!zFound && ps.zIndex !== "auto") { zIndex = Number(ps.zIndex) || 0; zFound = true; }
        if (p.getAttribute && p.getAttribute("aria-hidden") === "true") ariaHidden = true;
      }
      b = { el: block, parts: [], x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity,
        ux1: Infinity, uy1: Infinity, ux2: -Infinity, uy2: -Infinity,
        overlay, zIndex, ariaHidden, clip: { l: clipL, t: clipT, r: clipR, b: clipB },
        owners: { l: ownerL, t: ownerT, r: ownerR, b: ownerB } };
      buckets.set(block, b);
    }
    b.parts.push(raw);
    for (const r of rects) {
      const x1 = r.left + scrollX, y1 = r.top + scrollY, x2 = r.right + scrollX, y2 = r.bottom + scrollY;
      // Unclipped box first: it is what decides whether a clipped-away block would have been
      // reported, which is the exemption the Node side prints.
      b.ux1 = Math.min(b.ux1, x1);
      b.uy1 = Math.min(b.uy1, y1);
      b.ux2 = Math.max(b.ux2, x2);
      b.uy2 = Math.max(b.uy2, y2);
      const vx1 = Math.max(x1, clipL), vy1 = Math.max(y1, clipT);
      const vx2 = Math.min(x2, clipR), vy2 = Math.min(y2, clipB);
      // A rect can be clipped to nothing while its siblings survive — a paragraph straddling
      // the fade line — so this is per-rect rather than per-block.
      if (vx2 - vx1 <= 0 || vy2 - vy1 <= 0) continue;
      b.x1 = Math.min(b.x1, vx1);
      b.y1 = Math.min(b.y1, vy1);
      b.x2 = Math.max(b.x2, vx2);
      b.y2 = Math.max(b.y2, vy2);
    }
  }
  return Array.from(buckets.values())
    .map((b) => {
      const clippedAway = !(b.x2 - b.x1 > 1 && b.y2 - b.y1 > 1);
      const uw = Math.round(b.ux2 - b.ux1), uh = Math.round(b.uy2 - b.uy1);
      const clipped = clippedAway
        || Math.round(b.x2 - b.x1) !== uw || Math.round(b.y2 - b.y1) !== uh;
      // The binding edge: how far past each clip boundary the pre-clip box reaches. The
      // largest overrun is the edge a reader has to go and look at.
      const overruns = [
        { px: b.clip.t - b.uy1, el: b.owners.t },
        { px: b.uy2 - b.clip.b, el: b.owners.b },
        { px: b.clip.l - b.ux1, el: b.owners.l },
        { px: b.ux2 - b.clip.r, el: b.owners.r },
      ].filter((o) => o.el && Number.isFinite(o.px) && o.px > 0).sort((x, y) => y.px - x.px);
      const clipper = overruns.length > 0 ? overruns[0].el : null;
      return {
        selector: stableSelector(b.el),
        text: b.parts.join(" ").replace(/\\s+/g, " ").trim(),
        // A clipped-away block reports its pre-clip box: the Node side needs a box to decide
        // whether it would have collided, and zero-size rows would just be dropped by the
        // filter below with nothing said about them.
        x: Math.round(clippedAway ? b.ux1 : b.x1),
        y: Math.round(clippedAway ? b.uy1 : b.y1),
        width: clippedAway ? uw : Math.round(b.x2 - b.x1),
        height: clippedAway ? uh : Math.round(b.y2 - b.y1),
        overlay: b.overlay,
        zIndex: b.zIndex,
        ariaHidden: b.ariaHidden,
        inkInset: inkInsetOf(b.el, b.parts.join(" ")),
        ...(clipped ? { unclipped: { x: Math.round(b.ux1), y: Math.round(b.uy1), width: uw, height: uh } } : {}),
        ...(clipped && clipper ? { clippedBy: stableSelector(clipper) } : {}),
        ...(clippedAway ? { clippedAway: true } : {}),
      };
    })
    .filter((t) => t.text.length > 0 && t.width > 1 && t.height > 1)
    .sort((a, b) => a.y - b.y || a.x - b.x);
})()`;

export const COLLECT_CLIP_CANDIDATES = `(() => {
  ${STABLE_SELECTOR_JS}
  const CLIPPING = /^(hidden|clip)$/;
  const out = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    let direct = "";
    for (const n of el.childNodes) if (n.nodeType === 3) direct += n.nodeValue || "";
    if (!direct.trim()) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const clipX = CLIPPING.test(style.overflowX) ? Math.max(0, el.scrollWidth - el.clientWidth) : 0;
    const lineH = parseFloat(style.lineHeight) || 16;
    const clipY = CLIPPING.test(style.overflowY) ? Math.max(0, el.scrollHeight - el.clientHeight) : 0;
    if (clipX < 4 && clipY < Math.max(4, lineH * 0.6)) continue;
    // How much of the element's own text actually stays visible inside
    // its box — the partial-cut vs fully-hidden discriminator.
    const box = el.getBoundingClientRect();
    let textVisibleArea = 0;
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !(n.nodeValue || "").trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        const ix = Math.min(r.right, box.right) - Math.max(r.left, box.left);
        const iy = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
        if (ix > 0 && iy > 0) textVisibleArea += ix * iy;
      }
    }
    let replacement = style.backgroundImage !== "none";
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(el, pseudo).content;
      if (content && content !== "none" && content !== "normal" && content !== '""') replacement = true;
    }
    out.push({
      selector: stableSelector(el),
      text: direct.replace(/\\s+/g, " ").trim().slice(0, 80),
      clipX,
      clipY,
      textOverflow: style.textOverflow,
      lineClamp: style.webkitLineClamp || "none",
      textVisibleArea: Math.round(textVisibleArea),
      srOnlyShaped: el.clientWidth <= 2 && el.clientHeight <= 2,
      replacement,
    });
  }
  return out;
})()`;

export const COLLECT_COLLAPSE_CANDIDATES = `(() => {
  ${STABLE_SELECTOR_JS}
  const out = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    if (el.children.length === 0) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.display === "contents" || style.display.startsWith("inline")) continue;
    if (style.visibility === "hidden") continue;
    const rect = el.getBoundingClientRect();
    if (rect.height > 4 || rect.width <= 0) continue;
    let tallest = 0;
    let anyInFlow = false;
    for (const child of el.children) {
      const cs = getComputedStyle(child);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const ch = child.getBoundingClientRect().height;
      if (ch < 24) continue;
      if (ch > tallest) tallest = ch;
      if (cs.position !== "absolute" && cs.position !== "fixed") anyInFlow = true;
    }
    if (tallest === 0) continue;
    out.push({
      selector: stableSelector(el),
      height: Math.round(rect.height),
      tallestChild: Math.round(tallest),
      anyInFlowChild: anyInFlow,
      overflowHidden: /^(hidden|clip)$/.test(style.overflowY),
    });
  }
  return out;
})()`;

export const COLLECT_RESOURCES = `(() => {
  ${STABLE_SELECTOR_JS}
  const brokenImages = [];
  for (const img of Array.from(document.images)) {
    const src = img.getAttribute("src") || "";
    if (!src || src.startsWith("data:")) continue;
    if (img.complete && img.naturalWidth === 0) {
      brokenImages.push({ selector: stableSelector(img), src });
    }
  }
  let brokenFonts = [];
  try {
    brokenFonts = Array.from(document.fonts).filter((f) => f.status === "error").map((f) => f.family);
  } catch { brokenFonts = []; }
  return { brokenImages, brokenFonts: Array.from(new Set(brokenFonts)) };
})()`;

export const COLLECT_PROTRUSIONS = `(() => {
  ${STABLE_SELECTOR_JS}
  const out = [];
  const hasAlpha = (bg) => {
    const m = (bg || "").match(/rgba?\\(([^)]+)\\)/);
    if (!m) return false;
    const parts = m[1].split(",").map(parseFloat);
    return (parts[3] === undefined ? 1 : parts[3]) > 0;
  };
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    if (out.length >= 60) break;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    if (style.overflowX !== "visible" && style.overflowY !== "visible") continue; // clipping is A5/A7's domain
    const bordered = ["Top", "Right", "Bottom", "Left"].some((s) =>
      parseFloat(style["border" + s + "Width"]) > 0 && style["border" + s + "Style"] !== "none");
    const painted = bordered || hasAlpha(style.backgroundColor) || style.backgroundImage !== "none";
    if (!painted) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 16) continue;
    const box = {
      left: rect.left + parseFloat(style.borderLeftWidth),
      right: rect.right - parseFloat(style.borderRightWidth),
      top: rect.top + parseFloat(style.borderTopWidth),
      bottom: rect.bottom - parseFloat(style.borderBottomWidth),
    };
    for (const child of Array.from(el.children)) {
      const cs = getComputedStyle(child);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const cr = child.getBoundingClientRect();
      if (cr.width <= 0 || cr.height <= 0) continue;
      const overX = Math.max(cr.right - box.right, box.left - cr.left);
      const overY = Math.max(cr.bottom - box.bottom, box.top - cr.top);
      const over = Math.max(overX, overY);
      if (over < 4) continue;
      out.push({
        parent: stableSelector(el),
        child: stableSelector(child),
        amount: Math.round(over),
        positioned: cs.position === "absolute" || cs.position === "fixed",
        negBreakout: parseFloat(cs.marginLeft) < 0 || parseFloat(cs.marginRight) < 0,
        axis: overX >= overY ? "horizontal" : "vertical",
      });
    }
    let direct = "";
    for (const n of el.childNodes) if (n.nodeType === 3) direct += n.nodeValue || "";
    if (direct.trim() && el.scrollWidth - el.clientWidth >= 4 && style.overflowX === "visible") {
      out.push({
        parent: stableSelector(el),
        child: "(text)",
        amount: el.scrollWidth - el.clientWidth,
        positioned: false,
        negBreakout: false,
        axis: "horizontal",
      });
    }
  }
  return out;
})()`;

export const COLLECT_TEXT_CONTRAST = `(() => {
  ${STABLE_SELECTOR_JS}
  ${CONTRAST_BACKGROUND_JS}
  // Samples, not candidates: this script resolves what only the page knows — which text is
  // painted, its colour, the background layers behind it, its inherited opacity — and ships
  // it. Compositing, the ratio, the WCAG floor and the 60-candidate cap are the judge's
  // (textContrastCandidates in @mizchi/vlmkit-judge/integrity.ts), so a scene from any other
  // renderer is measured by the same code.
  const samples = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    let direct = "";
    for (const n of el.childNodes) if (n.nodeType === 3) direct += n.nodeValue || "";
    if (!direct.trim()) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) continue;
    // Text fully hidden behind clipping overflow (image replacement,
    // Kellum, text-indent) is AT-only — its paint contrast is meaningless.
    if (/^(hidden|clip)$/.test(style.overflowX) || /^(hidden|clip)$/.test(style.overflowY)) {
      let visibleArea = 0;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !(n.nodeValue || "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          const ix = Math.min(r.right, rect.right) - Math.max(r.left, rect.left);
          const iy = Math.min(r.bottom, rect.bottom) - Math.max(r.top, rect.top);
          if (ix > 0 && iy > 0) visibleArea += ix * iy;
        }
      }
      if (visibleArea < 4) continue;
    }
    // Same rule one level up: a clipping ancestor whose box the element
    // does not intersect (collapsed dropdown: height-0 overflow-hidden
    // list; text-indent pushed past a clipping parent) hides the text.
    let clippedByAncestor = false;
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const ps = getComputedStyle(p);
      if (!/^(hidden|clip)$/.test(ps.overflowX) && !/^(hidden|clip)$/.test(ps.overflowY)) continue;
      const pr = p.getBoundingClientRect();
      const ix = Math.min(rect.right, pr.right) - Math.max(rect.left, pr.left);
      const iy = Math.min(rect.bottom, pr.bottom) - Math.max(rect.top, pr.top);
      if (ix < 2 || iy < 2) { clippedByAncestor = true; break; }
    }
    if (clippedByAncestor) continue;
    // Shared with check a11y contrast via CONTRAST_BACKGROUND_JS. It used to be inline here and
    // reimplemented, differently and worse, in the other gate — which reported the inverse of
    // the truth on a gradient. One resolution, one answer.
    const selector = stableSelector(el);
    const text = direct.replace(/\\s+/g, " ").trim().slice(0, 60);
    const resolved = textBackgroundLayers(el);
    if (resolved.composite) { samples.push({ selector: selector, text: text, composite: true }); continue; }
    // WCAG's floor depends on the text's size, and this used to be a flat 3:1 —
    // which is the LARGE-text floor applied to everything. A dogfood agent found
    // what that means in practice: 13px body text at 3.03:1 is a WCAG AA failure,
    // \`check a11y contrast\` reports it as "3.03:1 (need 4.5)", and this gate said
    // CLEAN and exited 0. The judge applies the floor; the size and weight it needs are
    // resolved here.
    samples.push({
      selector: selector,
      text: text,
      color: parseColor(style.color) || [0, 0, 0, 1],
      backgrounds: resolved.layers,
      opacity: inheritedOpacity(el),
      // The outermost ancestor that is itself (nearly) transparent: under it the text is
      // composited away, and the colours read "white on white" for text declared #1b2430
      // (motion-repair round 3). Named so the finding points at the opacity, not the colours.
      ...(() => {
        let by = null;
        for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const po = parseFloat(getComputedStyle(p).opacity);
          if (Number.isFinite(po) && po < 0.05) by = p;
        }
        // Wholly below the fold, transparent, and set to fade: a scroll reveal still waiting for
        // its scroll. A correct reveal page failed here on every section (motion-repair round 8).
        const owner = by || (parseFloat(getComputedStyle(el).opacity) < 0.05 ? el : null);
        let revealPending = false;
        if (owner) {
          const os = getComputedStyle(owner);
          const r = owner.getBoundingClientRect();
          const props = os.transitionProperty.split(",").map((x) => x.trim());
          const durs = os.transitionDuration.split(",").map((x) => parseFloat(x) || 0);
          const fades = props.some((x, i) => (x === "opacity" || x === "all") && (durs[i % durs.length] || 0) > 0);
          revealPending = r.top >= innerHeight && (fades || os.animationName !== "none");
        }
        return { ...(by ? { transparentBy: stableSelector(by) } : {}), ...(revealPending ? { revealPending: true } : {}) };
      })(),
      fontSizePx: parseFloat(style.fontSize) || 16,
      fontWeight: parseFloat(style.fontWeight) || (/bold/i.test(style.fontWeight) ? 700 : 400),
      disabled: el.closest("[disabled], [aria-disabled='true']") != null,
      shadowed: style.textShadow !== "none",
    });
  }
  return { samples };
})()`;

export const COLLECT_ALIGN_GROUPS = `(() => {
  ${STABLE_SELECTOR_JS}
  const groups = [];
  for (const parent of Array.from(document.querySelectorAll("body *"))) {
    if (groups.length >= 40) break;
    if (parent.children.length < 3) continue;
    const byTag = new Map();
    for (const child of Array.from(parent.children)) {
      const cs = getComputedStyle(child);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (cs.position === "absolute" || cs.position === "fixed") continue;
      const r = child.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) continue;
      const key = child.tagName;
      if (!byTag.has(key)) byTag.set(key, []);
      byTag.get(key).push({
        selector: stableSelector(child),
        left: r.left,
        right: r.right,
        centerX: (r.left + r.right) / 2,
        top: r.top,
      });
    }
    for (const children of byTag.values()) {
      if (children.length >= 3) groups.push({ parent: stableSelector(parent), children });
    }
  }
  return groups;
})()`;

export const COLLECT_STYLE_FINGERPRINT = `(() => {
  const links = Array.from(document.querySelectorAll('link[rel~="stylesheet" i]'));
  return {
    declaredStylesheets: links.length,
    declaredHrefs: links.map((l) => l.href),
    // Placeholder: link.sheet is non-null even for a 404, so the runner
    // overwrites this from the wire-observed stylesheet failures.
    loadedStylesheets: links.length,
    styleElements: document.querySelectorAll("style").length,
    inlineStyleAttrs: document.querySelectorAll("[style]").length,
  };
})()`;

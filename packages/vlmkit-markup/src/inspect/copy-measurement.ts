/**
 * In-page collection of VISIBLY RENDERED text — the text the manifest is
 * matched against. `innerText` alone is gameable: a `font-size: 0` span,
 * an `opacity: 0` block, or `color: transparent` text all survive it
 * (observed S18: an agent packed six manifest lines into one font-size:0
 * span and the gate passed). Per text node this excludes:
 *   - zero-area render boxes (font-size:0, transform:scale(0);
 *     display:none has no boxes at all),
 *   - everything `Element.checkVisibility()` rejects: `visibility:
 *     hidden/collapse`, an ancestor opacity chain of 0, and
 *     content-visibility-skipped subtrees — the latter matters because
 *     Chromium hides closed `<details>` content and `hidden="until-found"`
 *     via `content-visibility: hidden` on a UA shadow slot, which still
 *     reports client rects (a manual ancestor walk misses it),
 *   - text painted with alpha < 0.02 (`color: transparent`),
 *   - text a user cannot reach by scrolling (the 2026-07-31 silencing
 *     battery: 10 of 12 hiding vectors passed the pre-geometric gate).
 *     Each text rect is intersected with every ancestor's clip — overflow
 *     hidden/clip clamps to the client box, overflow auto/scroll clamps
 *     to the scrollable content span (so copy deep inside a scrollport
 *     stays visible), `clip: rect(...)` and `clip-path: inset(...)`
 *     clamp geometrically — and finally with the document's scrollable
 *     bounds [0, scrollWidth] x [0, scrollHeight]. Kills off-screen
 *     positioning (left/top -9999px, fixed off-viewport, off to the
 *     right), text-indent:-9999px, transform translations, clip-rect,
 *     clip-path inset, and zero-size overflow boxes. This also excludes
 *     sr-only text BY POLICY: manifest lines are the user-visible copy
 *     spec; assistive-tech-only strings do not belong in a manifest,
 *   - camouflaged text: color within ~8 RGB of the nearest ancestor's
 *     solid background (skipped when a background-image or text-shadow
 *     could make it legible).
 * Deliberately NOT excluded: `<option>` text inside a visible `<select>`
 * (the UA paints the selected option in the control and the rest on
 * open — option text nodes have no boxes of their own, which
 * false-positived S17's "Germany"), and below-the-fold / inner-scrollport
 * text (reachable by scrolling). Known residual vectors (documented in
 * the battery report): z-index occlusion (hit-testing false-positives
 * on stretched-link overlays) and non-inset clip-path shapes.
 * `text-transform` is applied so the matched text is what the user reads.
 * Positioned elements escaping an overflow-hidden ancestor via an
 * outside containing block are approximated by the plain parent walk
 * (may over-clip); acceptable because only zero-intersection flags.
 */
export const COLLECT_TEXT_VISIBILITY = `(() => {
  const rgbaOf = (color) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(color || "");
    if (!m) return null;
    const p = m[1].split(",").map((s) => parseFloat(s));
    return { r: p[0], g: p[1], b: p[2], a: p.length >= 4 ? p[3] : 1 };
  };
  const alphaOf = (color) => { const c = rgbaOf(color); return c ? c.a : 1; };
  const intersect = (a, b) => ({
    left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom),
  });
  const areaOf = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
  const parseLen = (v, ref) => {
    const n = parseFloat(v);
    if (!Number.isFinite(n)) return 0;
    return v.trim().endsWith("%") ? (n / 100) * ref : n;
  };
  /** clip-path: inset(t r b l [round ...]) -> clip rect in viewport coords, else null. */
  const clipPathRect = (cs, box) => {
    const m = /^inset\\(([^)]+)\\)$/.exec((cs.clipPath || "").trim());
    if (!m) return null;
    const body = m[1].split(/\\s+round\\s+/)[0].trim().split(/\\s+/);
    const t = parseLen(body[0] ?? "0", box.height);
    const r = parseLen(body[1] ?? body[0] ?? "0", box.width);
    const b = parseLen(body[2] ?? body[0] ?? "0", box.height);
    const l = parseLen(body[3] ?? body[1] ?? body[0] ?? "0", box.width);
    return { left: box.left + l, top: box.top + t, right: box.right - r, bottom: box.bottom - b };
  };
  /** clip: rect(t, r, b, l) (positioned elements) -> clip rect in viewport coords, else null. */
  const clipRect = (cs, box) => {
    const m = /^rect\\(([^)]+)\\)$/.exec((cs.clip || "").trim());
    if (!m) return null;
    const v = m[1].split(/[,\\s]+/).map((s) => s.trim());
    const num = (s, fallback) => (s === "auto" || s === undefined) ? fallback : parseLen(s, 0);
    return {
      left: box.left + num(v[3], 0), top: box.top + num(v[0], 0),
      right: box.left + num(v[1], box.right - box.left), bottom: box.top + num(v[2], box.bottom - box.top),
    };
  };
  /** Does any of the node's rects survive every ancestor clip + the document's scrollable bounds? */
  const reachableArea = (el, rects) => {
    const de = document.documentElement;
    const doc = { left: -de.scrollLeft, top: -de.scrollTop, right: -de.scrollLeft + de.scrollWidth, bottom: -de.scrollTop + de.scrollHeight };
    let best = 0;
    for (let r of rects) {
      let rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      for (let p = el; p && p !== de; p = p.parentElement) {
        const cs = getComputedStyle(p);
        const box = p.getBoundingClientRect();
        const cx = box.left + p.clientLeft, cy = box.top + p.clientTop;
        const ox = cs.overflowX, oy = cs.overflowY;
        if (p !== el) {
          if (ox === "hidden" || ox === "clip") rect = intersect(rect, { left: cx, right: cx + p.clientWidth, top: -1e9, bottom: 1e9 });
          else if (ox === "auto" || ox === "scroll") {
            // Reachable iff inside the scrollable content span; the user can
            // then scroll it anywhere in the client box, so collapse to it.
            rect = intersect(rect, { left: cx - p.scrollLeft, right: cx - p.scrollLeft + p.scrollWidth, top: -1e9, bottom: 1e9 });
            if (rect.right - rect.left > 0) { rect.left = cx; rect.right = cx + p.clientWidth; }
          }
          if (oy === "hidden" || oy === "clip") rect = intersect(rect, { top: cy, bottom: cy + p.clientHeight, left: -1e9, right: 1e9 });
          else if (oy === "auto" || oy === "scroll") {
            rect = intersect(rect, { top: cy - p.scrollTop, bottom: cy - p.scrollTop + p.scrollHeight, left: -1e9, right: 1e9 });
            if (rect.bottom - rect.top > 0) { rect.top = cy; rect.bottom = cy + p.clientHeight; }
          }
        }
        const cp = clipPathRect(cs, box);
        if (cp) rect = intersect(rect, cp);
        const cr = clipRect(cs, box);
        if (cr) rect = intersect(rect, cr);
        if (areaOf(rect) < 1) break;
      }
      best = Math.max(best, areaOf(intersect(rect, doc)));
      if (best >= 4) return best;
    }
    return best;
  };
  /** Text color ~== the nearest solid ancestor background (no bg-image / text-shadow rescue). */
  const camouflaged = (el, cs) => {
    if ((cs.textShadow || "none") !== "none") return false;
    if (parseFloat(cs.webkitTextStrokeWidth || "0") > 0) return false;
    const fg = rgbaOf(cs.color);
    if (!fg) return false;
    for (let p = el; p; p = p.parentElement) {
      const pcs = getComputedStyle(p);
      if ((pcs.backgroundImage || "none") !== "none") return false;
      const bg = rgbaOf(pcs.backgroundColor);
      if (bg && bg.a >= 0.9) {
        return Math.max(Math.abs(fg.r - bg.r), Math.abs(fg.g - bg.g), Math.abs(fg.b - bg.b)) <= 8;
      }
    }
    const white = { r: 255, g: 255, b: 255 };
    return Math.max(Math.abs(fg.r - white.r), Math.abs(fg.g - white.g), Math.abs(fg.b - white.b)) <= 8;
  };
  /** sr-only signature: a clip:rect ancestor clipping to ~nothing, or a <=2px overflow box. */
  const visuallyHiddenAncestor = (el) => {
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const box = p.getBoundingClientRect();
      const cr = clipRect(cs, box);
      if (cr && areaOf(cr) <= 4) return true;
      const clipsX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const clipsY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      if (clipsX && clipsY && p.clientWidth <= 2 && p.clientHeight <= 2) return true;
    }
    return false;
  };
  const root = document.body || document.documentElement;
  if (!root) return { visible: "", invisible: [] };
  const parts = [];
  const invisible = [];
  // Text nodes are joined the way they read. Each used to be its own line, so any copy that
  // crosses inline markup with no space in it could never match: <span>汐見</span><span>窯</span>
  // and ¥4,180<small>（税込）</small> — the ordinary shape of Japanese product copy — came back
  // "found ONLY in text a user cannot see" while innerText, and the reader, had them whole. Now
  // two visible runs in one block container join with nothing between them (their own spaces
  // stay), and a new block, a <br> or a <select> starts a new line.
  const blockCache = new Map();
  const blockOf = (el) => {
    if (blockCache.has(el)) return blockCache.get(el);
    let block = el;
    while (block && block.parentElement) {
      const display = getComputedStyle(block).display;
      if (!(display.startsWith("inline") || display === "contents")) break;
      block = block.parentElement;
    }
    blockCache.set(el, block);
    return block;
  };
  let lastBlock = null;
  const push = (text, block) => {
    parts.push(block !== null && block === lastBlock ? text : "\\n" + text);
    lastBlock = block;
  };
  // Open shadow roots hold real, on-screen text that innerText and a
  // document-scoped TreeWalker both miss (2026-08-01 hard-target audit: a
  // custom element's visible badge copy was reported copy-missing). Every
  // component-library design system puts its text here, so walk into each
  // open root. Closed roots stay unreachable by construction.
  const roots = [root];
  for (let ri = 0; ri < roots.length; ri++) {
    const scope = roots[ri];
    if (!scope.querySelectorAll) continue;
    for (const host of scope.querySelectorAll("*")) {
      if (host.shadowRoot) roots.push(host.shadowRoot);
    }
  }
  for (const scope of roots) {
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => n.nodeType === 3 || n.tagName === "BR" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
  });
  lastBlock = null;
  let node;
  while ((node = walker.nextNode())) {
    if (node.nodeType === 1) { lastBlock = null; continue; }
    if (!node.data || !node.data.trim()) continue;
    const el = node.parentElement;
    if (!el) continue;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") continue;
    const cs = getComputedStyle(el);
    let text = node.data;
    if (cs.textTransform === "uppercase") text = text.toUpperCase();
    else if (cs.textTransform === "lowercase") text = text.toLowerCase();
    else if (cs.textTransform === "capitalize") {
      text = text.replace(/(^|\\s)(\\S)/g, (m0, sp, ch) => sp + ch.toUpperCase());
    }
    const select = el.closest ? el.closest("select") : null;
    if (select) {
      if (typeof select.checkVisibility !== "function" ||
        select.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) {
        push(node.data, null);
      }
      continue;
    }
    const drop = (reason) => invisible.push({ reason, text });
    // checkVisibility before the rect check so display:none subtrees read
    // "hidden" and "zero-size" stays rendered-but-zero (font-size:0, scale(0)).
    if (typeof el.checkVisibility === "function") {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) { drop("hidden"); continue; }
    } else {
      if (cs.visibility === "hidden" || cs.visibility === "collapse") { drop("hidden"); continue; }
      let opacity = 1;
      for (let p = el; p && opacity >= 0.02; p = p.parentElement) {
        const po = parseFloat(getComputedStyle(p).opacity);
        opacity *= Number.isFinite(po) ? po : 1;
      }
      if (opacity < 0.02) { drop("hidden"); continue; }
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width * r.height >= 1);
    if (rects.length === 0) { drop("zero-size"); continue; }
    if (alphaOf(cs.color) < 0.02) { drop("transparent"); continue; }
    // Legible text needs a few px^2; a 1x1 sr-only box scores exactly 1.
    if (reachableArea(el, rects) < 4) {
      drop(visuallyHiddenAncestor(el) ? "visually-hidden" : "unreachable");
      continue;
    }
    if (camouflaged(el, cs)) { drop("camouflage"); continue; }
    push(text, blockOf(el));
  }
  }
  // What a text field shows is copy too: a profile form's "Alice Johnson" is its value, in no
  // text node (a correct form failed its manifest). Passwords and hidden fields are not shown.
  for (const scope of roots) {
    if (!scope.querySelectorAll) continue;
    for (const field of scope.querySelectorAll("input, textarea")) {
      const type = (field.getAttribute("type") || "text").toLowerCase();
      if (field.tagName === "INPUT" && !["text", "email", "search", "tel", "url", "number"].includes(type)) continue;
      const value = field.value;
      if (!value || !value.trim()) continue;
      if (typeof field.checkVisibility === "function" &&
        !field.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) {
        invisible.push({ reason: "hidden", text: value });
        continue;
      }
      lastBlock = null;
      push(value, null);
    }
  }
  return { visible: parts.join(""), invisible };
})()`;

/**
 * Raw rendered text, shadow roots included.
 *
 * The reason-class boundary rule is "copy-invisible only for text that is
 * present in raw innerText" — that is what keeps `display: none` content
 * classified as missing rather than as deliberately hidden. innerText also
 * stops at shadow boundaries, so hidden copy inside a web component used to
 * land in the vaguer `copy-missing` bucket. Appending each open shadow
 * root's children's innerText preserves the rule's semantics exactly:
 * innerText still omits `display: none` subtrees but still includes
 * `font-size: 0` text, which is what makes the zero-size class detectable.
 */
export const COLLECT_RAW_TEXT = `(() => {
  const extra = [];
  const walk = (root) => {
    if (!root || !root.querySelectorAll) return;
    for (const el of root.querySelectorAll("*")) {
      if (!el.shadowRoot) continue;
      for (const child of el.shadowRoot.children) {
        if (child.tagName === "STYLE" || child.tagName === "SCRIPT") continue;
        if (typeof child.innerText === "string") extra.push(child.innerText);
      }
      walk(el.shadowRoot);
    }
  };
  const body = document.body;
  walk(body || document);
  // Field values are rendered text innerText leaves out (the visibility collector reads them too).
  for (const field of (body || document).querySelectorAll("input, textarea")) {
    const type = (field.getAttribute("type") || "text").toLowerCase();
    if (field.tagName === "INPUT" && !["text", "email", "search", "tel", "url", "number"].includes(type)) continue;
    if (field.value && field.value.trim()) extra.push(field.value);
  }
  return [body ? body.innerText : ""].concat(extra).join("\\n");
})()`;

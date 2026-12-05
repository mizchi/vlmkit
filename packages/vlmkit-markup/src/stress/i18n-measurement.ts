export interface OverflowingElement {
  /** A short DOM path like `main>section>div.card>button`. */
  path: string;
  tag: string;
  text: string;
  /** "horizontal-overflow" | "vertical-wrap" | "extends-beyond-parent" */
  kind: "horizontal-overflow" | "vertical-wrap" | "extends-beyond-parent";
  before: { width: number; height: number; clientWidth: number; scrollWidth: number };
  after: { width: number; height: number; clientWidth: number; scrollWidth: number };
}

// Browser-side text inflator. Lives as a script string so we can
// `page.evaluate` it without bundling.
export const INFLATE_SCRIPT = `
(function inflateAll(factor) {
  const walk = (node) => {
    if (node.nodeType === 3) {
      const text = node.nodeValue || "";
      const out = text.split(/(\\s+)/).map((tok) => {
        if (/^\\s+$/.test(tok) || tok === "") return tok;
        const target = Math.ceil(tok.length * factor);
        const extra = Math.max(0, target - tok.length);
        return tok + "X".repeat(extra);
      }).join("");
      node.nodeValue = out;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") return;
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  walk(document.body);
})
`;

export const SAMPLE_SCRIPT = `
(function sample() {
  const out = [];
  const elements = document.body.querySelectorAll("*");
  elements.forEach((el, i) => {
    if (i > 800) return; // cap
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const text = (el.textContent || "").trim().slice(0, 60);
    if (!text) return;
    const path = (() => {
      let cur = el;
      const parts = [];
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
    })();
    let parentRight = Infinity;
    if (el.parentElement) {
      const pr = el.parentElement.getBoundingClientRect();
      parentRight = pr.right;
    }
    out.push({
      path,
      tag: el.tagName.toLowerCase(),
      text,
      width: r.width,
      height: r.height,
      right: r.right,
      parentRight,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth,
    });
  });
  return out;
})()
`;

export interface ElementSample {
  path: string;
  tag: string;
  text: string;
  width: number;
  height: number;
  right: number;
  parentRight: number;
  clientWidth: number;
  scrollWidth: number;
}

export function judgeInflatedText(
  before: ElementSample[],
  after: ElementSample[],
  wrapThreshold: number,
): OverflowingElement[] {
  // Pair before/after by path. Detect overflow / wrap.
  const beforeByPath = new Map(before.map((b) => [b.path, b]));
  const overflowing: OverflowingElement[] = [];
  for (const a of after) {
    const b = beforeByPath.get(a.path);
    if (!b) continue;

    // Horizontal overflow: content extends past the box.
    if (a.scrollWidth > a.clientWidth + 1) {
      overflowing.push({
        path: a.path,
        tag: a.tag,
        text: a.text,
        kind: "horizontal-overflow",
        before: { width: b.width, height: b.height, clientWidth: b.clientWidth, scrollWidth: b.scrollWidth },
        after: { width: a.width, height: a.height, clientWidth: a.clientWidth, scrollWidth: a.scrollWidth },
      });
      continue;
    }
    // Beyond parent right edge.
    if (a.right > a.parentRight + 1 && a.right - a.parentRight > b.right - b.parentRight + 2) {
      overflowing.push({
        path: a.path,
        tag: a.tag,
        text: a.text,
        kind: "extends-beyond-parent",
        before: { width: b.width, height: b.height, clientWidth: b.clientWidth, scrollWidth: b.scrollWidth },
        after: { width: a.width, height: a.height, clientWidth: a.clientWidth, scrollWidth: a.scrollWidth },
      });
      continue;
    }
    // Vertical wrap: height grew much more than expected. Only flag
    // when the height delta is significant in absolute terms too
    // (avoid 4px → 6px lines flagged as 50% growth).
    if (b.height > 0 && a.height - b.height >= 12 && a.height >= b.height * (1 + wrapThreshold)) {
      overflowing.push({
        path: a.path,
        tag: a.tag,
        text: a.text,
        kind: "vertical-wrap",
        before: { width: b.width, height: b.height, clientWidth: b.clientWidth, scrollWidth: b.scrollWidth },
        after: { width: a.width, height: a.height, clientWidth: a.clientWidth, scrollWidth: a.scrollWidth },
      });
    }
  }

  // Dedupe by parent path — the wrap usually shows up on every
  // ancestor too; we want the innermost element only.
  const seenAncestors = new Set<string>();
  const sorted = [...overflowing].sort((x, y) => x.path.length - y.path.length);
  const filtered: OverflowingElement[] = [];
  for (const o of sorted.reverse()) {
    if (seenAncestors.has(o.path)) continue;
    filtered.push(o);
    // Mark all ancestors as seen so we don't double-report wrap.
    let p = o.path;
    while (p.includes(">")) {
      p = p.slice(0, p.lastIndexOf(">"));
      seenAncestors.add(p);
    }
  }
  filtered.sort((x, y) => {
    // Most actionable first: horizontal-overflow > extends-beyond > wrap
    const rank = { "horizontal-overflow": 0, "extends-beyond-parent": 1, "vertical-wrap": 2 };
    return rank[x.kind] - rank[y.kind];
  });
  return filtered;
}

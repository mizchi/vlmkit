import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";

export const COLLECT_STARVED_TEXT = `(() => {
  ${STABLE_SELECTOR_JS}
  const out = [];
  const vw = window.innerWidth;
  const INLINE = /^inline(?!-block|-flex|-grid|-table)/;
  const WORD = /[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Nd}]/u;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "svg", "SVG", "MATH", "TEXTAREA", "INPUT", "SELECT", "OPTION"]);
  const range = document.createRange();
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    if (out.length >= 400) break;
    if (SKIP.has(el.tagName) || el.closest("svg")) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.display === "contents" || INLINE.test(style.display)) continue;
    if (style.visibility !== "visible" || parseFloat(style.opacity) === 0) continue;
    if (style.writingMode && style.writingMode !== "horizontal-tb") continue;
    // Text reached through inline descendants only: a nested block measures itself.
    const nodes = [];
    let brs = 0;
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          if (child.nodeValue && child.nodeValue.trim()) nodes.push(child);
        } else if (child.nodeType === 1) {
          if (child.tagName === "BR") { brs++; continue; }
          if (SKIP.has(child.tagName)) continue;
          const cs = getComputedStyle(child);
          if (cs.display === "none") continue;
          if (INLINE.test(cs.display) || cs.display === "contents") walk(child);
        }
      }
    };
    walk(el);
    if (nodes.length === 0) continue;
    const text = nodes.map((n) => n.nodeValue).join("").replace(/\\s+/g, " ").trim();
    const chars = Array.from(text).length;
    if (chars < 3) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) continue;
    if (rect.right <= 0 || rect.left >= vw) continue;
    const fontSize = parseFloat(style.fontSize) || 16;
    const lineTops = [];
    const tolerance = fontSize * 0.5;
    for (const n of nodes) {
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 0.5 || r.height < 0.5) continue;
        const mid = r.top + r.height / 2;
        if (!lineTops.some((t) => Math.abs(t - mid) < tolerance)) lineTops.push(mid);
      }
    }
    const lines = lineTops.length;
    if (lines < 2) continue;
    const preserves = /^(pre|pre-wrap|pre-line|break-spaces)$/.test(style.whiteSpace);
    const newlines = preserves ? (nodes.map((n) => n.nodeValue).join("").trim().match(/\\n/g) || []).length : 0;
    const contentWidth = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    let brokenWord;
    if (contentWidth / fontSize < 12 && style.hyphens !== "auto") {
      outer: for (const n of nodes) {
        const value = n.nodeValue || "";
        if (value.length > 400) continue;
        let prevMid = null;
        for (let i = 0; i < value.length; i++) {
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          if (r.width < 0.5 && r.height < 0.5) continue;
          const mid = r.top + r.height / 2;
          if (prevMid !== null && Math.abs(mid - prevMid) >= tolerance && i > 0
            && WORD.test(value[i - 1]) && WORD.test(value[i]) && value[i - 1] !== "\\u00AD") {
            let a = i - 1, b = i;
            while (a > 0 && WORD.test(value[a - 1])) a--;
            while (b + 1 < value.length && WORD.test(value[b + 1])) b++;
            brokenWord = value.slice(a, b + 1);
            break outer;
          }
          prevMid = mid;
        }
      }
    }
    out.push({
      selector: stableSelector(el),
      text: text.length > 40 ? text.slice(0, 39) + "…" : text,
      chars,
      lines,
      authoredLines: Math.max(brs, newlines) + 1,
      contentWidth,
      fontSize,
      ...(brokenWord !== undefined ? { brokenWord } : {}),
    });
  }
  return out;
})()`;

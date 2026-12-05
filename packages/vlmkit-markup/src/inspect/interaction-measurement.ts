import { ACCESSIBLE_NAME_JS } from "./accessible-name.ts";

export interface AriaSnapshot {
  expanded: string | null;
  selected: string | null;
  checked: string | null;
  pressed: string | null;
  /** `open` attribute of the owning <details> / <dialog>, if any. */
  open: boolean | null;
  controls: { id: string; exists: boolean; visible: boolean } | null;
  /**
   * Text of the element aria-activedescendant points at (id-agnostic:
   * ids differ between implementations, the referenced TEXT is the
   * comparable fact). null when the attribute is absent.
   */
  activeDescText: string | null;
  /** Text of aria-selected="true" descendants (composite selection). */
  selectedWithin: string | null;
  /** Concatenated text of live regions (aria-live/status/alert/output). */
  liveText: string;
  /** Coarse page-state fingerprint: visible elements : scrollHeight : text length. */
  layoutSignature: string;
}

export interface DiscoveredElement {
  index: number;
  role: string;
  name: string;
  path: string;
  hasAriaExpanded: boolean;
  hasPopup: boolean;
  declaresNoOp: boolean;
  blurredStyle: string;
}

/**
 * Discovery: interactive elements by explicit role or implicit HTML
 * semantics, document order, stamped with data-vlmkit-ix so later
 * evaluate calls (and fresh loads, which re-run this deterministically)
 * can address them by index. Also captures each element's BLURRED
 * focus-adjacent styles for the indicator comparison.
 */
export const DISCOVER_SCRIPT = `
(() => {
  ${ACCESSIBLE_NAME_JS}
  const IMPLICIT = new Map([
    ["button", "button"], ["summary", "button"], ["select", "combobox"], ["textarea", "textbox"],
  ]);
  const INPUT_ROLES = new Map([
    ["checkbox", "checkbox"], ["radio", "radio"], ["button", "button"], ["submit", "button"],
    ["range", "slider"], ["text", "textbox"], ["email", "textbox"], ["search", "searchbox"],
    ["tel", "textbox"], ["url", "textbox"], ["password", "textbox"], ["number", "spinbutton"],
  ]);
  const EXPLICIT = new Set(["button", "tab", "checkbox", "switch", "radio", "menuitem", "combobox", "link", "option", "slider", "spinbutton", "textbox", "searchbox", "listbox", "grid"]);
  const focusStyleFingerprint = (root) => {
    // The focus indicator is often drawn on a DESCENDANT (APG wraps tab
    // text in <span class="focus"> and sets outline:none on the button).
    // Fingerprint the element plus its descendants' focus-relevant
    // styles so a child-borne ring is not read as 'no indicator'.
    const nodes = [root, ...root.querySelectorAll("*")].slice(0, 12);
    return nodes.map((n) => {
      const s = getComputedStyle(n);
      return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.borderWidth, s.backgroundColor].join(",");
    }).join("|");
  };
  const out = [];
  const seen = new Set();
  const els = document.querySelectorAll("*");
  for (const el of els) {
    let role = (el.getAttribute("role") || "").trim();
    if (role && !EXPLICIT.has(role)) continue;
    if (!role) {
      const tag = el.tagName.toLowerCase();
      if (tag === "a" && el.hasAttribute("href")) role = "link";
      else if (tag === "input") role = INPUT_ROLES.get((el.getAttribute("type") || "text").toLowerCase()) || "";
      else role = IMPLICIT.get(tag) || "";
    }
    if (!role) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue; // popup interiors etc. — probed via the popup pattern
    if (role === "option" && el.closest('[role="listbox"], [role="combobox"]')) continue; // captured via the container's selection facts
    if (seen.has(el)) continue;
    seen.add(el);
    const ix = out.length;
    el.setAttribute("data-vlmkit-ix", String(ix));
    const name = accessibleName(el).slice(0, 80);
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && parts.length < 4) {
      let p = cur.tagName.toLowerCase();
      if (cur.id) p += "#" + cur.id;
      else if (typeof cur.className === "string" && cur.className.trim()) p += "." + cur.className.trim().split(/\\s+/)[0];
      parts.unshift(p);
      cur = cur.parentElement;
    }
    out.push({
      index: ix,
      role,
      name,
      path: parts.join(">"),
      hasAriaExpanded: el.hasAttribute("aria-expanded"),
      hasPopup: el.hasAttribute("aria-haspopup"),
      declaresNoOp: el.getAttribute("aria-disabled") === "true"
        || (el.hasAttribute("aria-current") && el.getAttribute("aria-current") !== "false"),
      blurredStyle: focusStyleFingerprint(el),
    });
  }
  return out;
})()
`;

/** Focus-adjacent style + identity of the currently focused element. */
export const FOCUS_SAMPLE_SCRIPT = `
(() => {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const direct = el.hasAttribute("data-vlmkit-ix");
  const owner = direct ? el : el.closest("[data-vlmkit-ix]");
  const fpTarget = owner || el;
  const nodes = [fpTarget, ...fpTarget.querySelectorAll("*")].slice(0, 12);
  const focusedStyle = nodes.map((n) => {
    const s = getComputedStyle(n);
    return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.borderWidth, s.backgroundColor].join(",");
  }).join("|");
  // The focused NODE, stamped the first time it is sampled. This was tag#id:text, so a button that
  // renames itself on activation ("Copy" -> "Copied") read as focus moving to another element.
  let token = el.getAttribute("data-vlmkit-focus");
  if (!token) {
    token = String(document.querySelectorAll("[data-vlmkit-focus]").length + 1);
    el.setAttribute("data-vlmkit-focus", token);
  }
  return {
    ix: owner ? Number(owner.getAttribute("data-vlmkit-ix")) : null,
    direct,
    fingerprint: token,
    focusedStyle,
  };
})()
`;

export function ariaSnapshotScript(index: number): string {
  return `
(() => {
  const el = document.querySelector('[data-vlmkit-ix="${index}"]');
  if (!el) return null;
  const controlsId = (el.getAttribute("aria-controls") || "").split(/\\s+/)[0] || null;
  let controls = null;
  if (controlsId) {
    const target = document.getElementById(controlsId);
    let visible = false;
    if (target) {
      const s = getComputedStyle(target);
      const r = target.getBoundingClientRect();
      visible = s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
    }
    controls = { id: controlsId, exists: !!target, visible };
  }
  const owner = el.closest("details, dialog");
  const adId = el.getAttribute("aria-activedescendant");
  const adEl = adId ? document.getElementById(adId) : null;
  const activeDescText = adEl ? (adEl.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 32) : null;
  const selectedWithin = [...el.querySelectorAll('[aria-selected="true"]')]
    .map((o) => (o.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 24))
    .join(",") || null;
  const liveText = [...document.querySelectorAll('[aria-live], [role="status"], [role="alert"], output')]
    .map((e) => (e.textContent || "").replace(/\\s+/g, " ").trim())
    .join("|").slice(0, 400);
  let visibleCount = 0;
  for (const e of document.querySelectorAll("body *")) {
    const r = e.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) visibleCount++;
  }
  return {
    expanded: el.getAttribute("aria-expanded"),
    selected: el.getAttribute("aria-selected"),
    // A native checkbox or radio carries its state in .checked, not in an attribute: a terms box
    // ticked with Space changed nothing this read, and was reported as a dead control.
    checked: el.hasAttribute("aria-checked") || !(el.type === "checkbox" || el.type === "radio")
      ? el.getAttribute("aria-checked")
      : (el.indeterminate ? "mixed" : String(el.checked)),
    pressed: el.getAttribute("aria-pressed"),
    open: owner ? owner.hasAttribute("open") : null,
    controls,
    activeDescText,
    selectedWithin,
    liveText,
    layoutSignature: visibleCount + ":" + document.documentElement.scrollHeight + ":" + (document.body.innerText || "").length,
  };
})()
`;
}

/** The role's canonical activation key; null = focus-only element. */
export function activationKeyForRole(role: string): string | null {
  switch (role) {
    case "button":
    case "menuitem":
      return "Enter";
    case "checkbox":
    case "switch":
      return " ";
    case "tab":
      return "ArrowRight";
    case "radio":
      return "ArrowDown";
    case "combobox":
    case "listbox":
      return "ArrowDown";
    case "grid":
      return "ArrowRight";
    default:
      return null; // link (navigation), textbox/searchbox (typing), option, slider
  }
}

export function ariaDelta(before: AriaSnapshot, after: AriaSnapshot): Record<string, [string | null, string | null]> {
  const delta: Record<string, [string | null, string | null]> = {};
  for (const attr of ["expanded", "selected", "checked", "pressed"] as const) {
    if (before[attr] !== after[attr]) delta[attr] = [before[attr], after[attr]];
  }
  if (before.open !== after.open) {
    delta["open"] = [String(before.open), String(after.open)];
  }
  if (before.activeDescText !== after.activeDescText) {
    delta["activedescendant"] = [before.activeDescText, after.activeDescText];
  }
  if (before.selectedWithin !== after.selectedWithin) {
    delta["selection"] = [before.selectedWithin, after.selectedWithin];
  }
  return delta;
}

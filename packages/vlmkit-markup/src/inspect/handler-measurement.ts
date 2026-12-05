export function handlerPatchScript(maxRegistrations = Infinity, includeSource = true) {
  return `
(() => {
  window.__vlmkitHandlers = [];
  window.__vlmkitHandlerLimitReached = false;
  const orig = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    try {
      if (window.__vlmkitHandlers.length < ${maxRegistrations}) {
        const src = ${includeSource} ? String(fn).slice(0, 80).replace(/\\s+/g, " ") : undefined;
        window.__vlmkitHandlers.push({ t: this, type: String(type), src });
      } else window.__vlmkitHandlerLimitReached = true;
    } catch {}
    return orig.call(this, type, fn, opts);
  };
})()
`;
}

export const HANDLER_PATCH_SCRIPT = handlerPatchScript();

const COMMON_ON_PROPS = [
  "onclick",
  "ondblclick",
  "onmousedown",
  "onmouseup",
  "onpointerdown",
  "onpointerup",
  "onkeydown",
  "onkeyup",
  "onkeypress",
  "oninput",
  "onchange",
  "onsubmit",
  "onfocus",
  "onblur",
  "onmouseover",
  "onmouseenter",
  "ontouchstart",
  // The HTML5 drag-and-drop family. The `addEventListener` route already recorded these
  // — it is type-agnostic — but this DOM sweep did not, so `el.ondragover = fn` and
  // `<div ondrop="...">` were invisible. Measured on a fixture assigning `ondragover` as a
  // property: the element did not appear in the surface at all.
  //
  // These seven are the whole DOM vocabulary. There is no `dragmove` event: the
  // continuous ones are `drag`, fired on the source, and `dragover`, fired on the target.
  "ondragstart",
  "ondrag",
  "ondragenter",
  "ondragover",
  "ondragleave",
  "ondrop",
  "ondragend",
];

/**
 * `matches()` for the elements whose activation keypress the browser turns into a click.
 *
 * Measured, one element at a time, focusing and pressing the key its role activates with:
 * `button`, `a[href]`, `input[type=submit|button|reset]` on Enter and
 * `input[type=checkbox|radio]`, `summary` on Space/Enter all fire `click`. An `<a>` with no
 * `href`, `input[type=text]`, `<select>` (Space opens the dropdown) and `<textarea>` do not.
 */
const NATIVE_CLICK_ON_ACTIVATION =
  "button, a[href], input[type=submit], input[type=button], input[type=reset]," +
  " input[type=checkbox], input[type=radio], summary";

/**
 * `describe(el)` — the element → path derivation, as one definition for the three places
 * that need it: the surface collector, the drag probe, and the TypeScript-side lookup that
 * turns a reported path back into an element handle.
 *
 * It was copied into all three, and the copies drifted in the one way a copy of a browser
 * script drifts: **`\s` in a plain template literal loses its backslash.** `split(/\s+/)`
 * reached the browser as `split(/s+/)` in the probe's copy — splitting the class list on the
 * letter *s* — so any element (or ancestor) whose first class contains an `s` got a different
 * path from the collector's, the `row.path === e.path` join silently failed, and every
 * probe-derived finding disappeared. Measured on the drag fixture, whose classes happen to
 * contain no `s`: renaming one container class `row` → `rows` took the run from 1
 * `dragover-not-prevented` + 3 `dragstart-transfers-nothing` to **zero findings**, with no
 * behavioural change to the page at all. `sortable`, `list`, `cards`, `items` are ordinary
 * class names, so on real pages this was the normal case rather than the corner one.
 *
 * `String.raw` is what makes the escape survive interpolation, and is the idiom the rest of
 * the repo already uses for browser scripts (`OBSERVE_SCRIPT` in `src/util/markup-loop.ts`).
 */
export const DESCRIBE_PATH_FN = String.raw`
  const describe = (el) => {
    const parts = [];
    let cur = el;
    while (cur && cur !== document.body && cur.tagName && parts.length < 4) {
      let p = cur.tagName.toLowerCase();
      if (cur.id) p += "#" + cur.id;
      else if (typeof cur.className === "string" && cur.className.trim()) p += "." + cur.className.trim().split(/\s+/)[0];
      parts.unshift(p);
      cur = cur.parentElement;
    }
    return parts.join(">");
  };
`;

/**
 * Serialize the recorded registrations + on*-scan into a per-element
 * surface. Runs AFTER DISCOVER_SCRIPT so data-vlmkit-ix stamps exist.
 */
/**
 * The browser-side half. Exported so a consumer with its own `Page` can
 * `evaluate` it and hand the result to `deriveHandlerIssues` — see
 * `@mizchi/vlmkit-markup/rules`. Pair it with `DISCOVER_SCRIPT` from
 * `interaction-map`, which stamps the interactive elements this cross-references.
 */
export function collectHandlerSurfaceScript(maxElements = Infinity, includeSource = true) {
  return `
(() => {
  const ON_PROPS = ${JSON.stringify(COMMON_ON_PROPS)};
  const perElement = new Map();
  const globals = Object.create(null);
  let total = 0;
  ${DESCRIBE_PATH_FN}
  const record = (el, type, src) => {
    total++;
    if (el === window || el === document || el === document.documentElement || el === document.body) {
      const label = el === window ? "window" : el === document ? "document" : el.tagName.toLowerCase();
      const key = label + ":" + type;
      globals[key] = (globals[key] || 0) + 1;
      return;
    }
    if (!el || !el.tagName) return;
    let entry = perElement.get(el);
    if (!entry) {
      entry = { el, types: Object.create(null), samples: [] };
      perElement.set(el, entry);
    }
    entry.types[type] = (entry.types[type] || 0) + 1;
    if (${includeSource} && src && entry.samples.length < 3) entry.samples.push(src);
  };
  for (const h of (window.__vlmkitHandlers || [])) record(h.t, h.type, h.src);
  for (const el of document.querySelectorAll("*")) {
    for (const name of el.getAttributeNames ? el.getAttributeNames() : []) {
      if (name.startsWith("on")) record(el, name.slice(2), (el.getAttribute(name) || "").slice(0, 80));
    }
    for (const prop of ON_PROPS) {
      if (typeof el[prop] === "function" && !el.hasAttribute(prop)) {
        record(el, prop.slice(2), String(el[prop]).slice(0, 80).replace(/\\s+/g, " "));
      }
    }
  }
  const handledEls = [...perElement.keys()];
  const out = [];
  for (const { el, types, samples } of perElement.values()) {
    if (out.length >= ${maxElements}) break;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const ancestorTypes = Object.create(null);
    for (const other of handledEls) {
      if (other !== el && other.contains && other.contains(el)) {
        for (const t of Object.keys(perElement.get(other).types)) ancestorTypes[t] = true;
      }
    }
    out.push({
      ancestorTypes: Object.keys(ancestorTypes),
      ix: el.hasAttribute("data-vlmkit-ix") ? Number(el.getAttribute("data-vlmkit-ix")) : null,
      path: describe(el),
      // Accessible name when there is no text, because an icon-only button has neither.
      //
      // Found against a real SVG editor: eight rows read "div>div>div>button" with an empty
      // label, one per toolbar icon, and nothing told them apart -- these elements carry no
      // id and no class, so describe() cannot disambiguate either. Their aria-labels say
      // "Zoom Out", "Zoom In", "Fit to Canvas". A finding is only actionable if the reader
      // can tell which element it is about, and both of this gate's identity signals were
      // blank at once.
      //
      // Order approximates what a screen reader announces: aria-label, then title, then an
      // image's alt, then a control's placeholder or value.
      text: (() => {
        const own = (el.textContent || "").replace(/\\s+/g, " ").trim();
        if (own) return own.slice(0, 40);
        const img = el.querySelector ? el.querySelector("img[alt]") : null;
        const named = [
          el.getAttribute && el.getAttribute("aria-label"),
          el.getAttribute && el.getAttribute("title"),
          img && img.getAttribute("alt"),
          el.getAttribute && el.getAttribute("placeholder"),
          el.getAttribute && el.getAttribute("value"),
        ].find((v) => v && String(v).trim());
        return named ? String(named).replace(/\\s+/g, " ").trim().slice(0, 40) : "";
      })(),
      types,
      samples,
      visible: style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0,
      containsInteractive: !!el.querySelector("[data-vlmkit-ix]"),
      insideInteractive: !!(el.parentElement && el.parentElement.closest("[data-vlmkit-ix]")),
      // The DOM property, not the attribute: it reflects EFFECTIVE draggability, so an
      // anchor with href and an img -- draggable by default -- read true with no attribute,
      // and draggable="false" on them reads false. Deriving this from the attribute alone
      // would get both wrong.
      //
      // (No backticks in here: this comment lives inside COLLECT_SURFACE_SCRIPT's template
      // literal, and a backtick closes the string. That is what broke the build once.)
      draggable: el.draggable === true,
      // Draggable descendants, which is how a delegation container is told apart from a source
      // whose handler can never fire. Counted rather than boolean so the message can say how
      // many the container serves.
      draggableDescendants: el.querySelectorAll('[draggable="true"]').length,
      // Whether an activation keypress becomes a click here. Measured list; a role-only
      // element is NOT in it, which is why the probe never fires its click handler.
      nativeActivation: el.matches(${JSON.stringify(NATIVE_CLICK_ON_ACTIVATION)}),
    });
  }
  // How many controls the page PRESENTS, whether or not any handler was found.
  //
  // Without this, a page of three inert buttons reported "registrations: 0 across
  // 0 element(s)" and "status: ok" — v7's agent-l: "zero listeners on a 3-button
  // page is the finding." The gate could not say it, because it only ever
  // inventoried elements that already had a handler; a page with no controls and a
  // page whose controls are all dead produced identical output.
  //
  // Native controls plus anything carrying an interactive ARIA role, which is the
  // same population "check interactions" discovers.
  const CONTROL_SELECTOR = 'button, a[href], input:not([type="hidden"]), select, textarea,'
    + ' summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"],'
    + ' [role="checkbox"], [role="radio"], [role="switch"], [tabindex]:not([tabindex="-1"])';
  let controls = 0;
  for (const el of document.querySelectorAll(CONTROL_SELECTOR)) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    controls++;
  }
  return { elements: out, globals, total, controls,
    initialized: Array.isArray(window.__vlmkitHandlers),
    truncated: window.__vlmkitHandlerLimitReached === true || out.length < perElement.size,
  };
})()
`;
}

export const COLLECT_SURFACE_SCRIPT = collectHandlerSurfaceScript();

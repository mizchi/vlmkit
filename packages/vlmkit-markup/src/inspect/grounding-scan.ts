#!/usr/bin/env node
/**
 * Visual grounding scan — can an agent that sees only a screenshot act on this page?
 *
 * Every other gate in this repo measures the page for a *human* reader or for a
 * *DOM-driven* test: `check a11y touch` asks whether a finger can hit a control,
 * `check interactions` drives the keyboard, `scan handlers` enumerates listeners
 * a selector can reach. A computer-use agent is neither. It receives a PNG,
 * names a target in words, emits a pixel coordinate, and finds out what happened
 * by looking at the next PNG. Three things it depends on are invisible to every
 * gate above:
 *
 *   1. **The coordinate it emits is the one the browser routes.** A control can
 *      be painted, focusable and keyboard-operable while `elementFromPoint` at
 *      its own centre returns a cookie banner. Selector-driven tooling never
 *      notices — Playwright's `click()` scrolls, waits for actionability and
 *      would report the interception; a screenshot-driven agent just sends the
 *      click and reads someone else's dialog back.
 *   2. **The words it uses resolve to one target.** "Click Edit" is unanswerable
 *      when six rows each paint `Edit`, and the accessible names are the same
 *      six. A DOM test picks `nth(3)`; an agent looking at pixels cannot.
 *   3. **The screenshot it is given still resolves the target.** The PNG is
 *      downscaled before the model sees it (`image-resize.ts` is where this
 *      toolkit does it), so a 9px close button is a smear of four pixels at the
 *      resolution the decision is actually made at.
 *
 * So this gate measures in the agent's coordinate space, not the page's, and its
 * positive output is the thing such an agent needs and no tool here produced: an
 * **action map** — role, visible label, and the click point in screenshot
 * pixels, for every target in the frame. `--json` emits it; `--mark` draws it
 * onto the screenshot (numbered boxes — the "set-of-mark" prompt that a vision
 * model grounds against far more reliably than raw pixels).
 *
 * Deterministic: Playwright hit testing, computed style, and pixel arithmetic.
 * No VLM, no API key. The judgement calls a VLM would make here ("is this the
 * Submit button?") are exactly the ones it gets wrong; the ones it cannot make
 * ("which element receives a click at 613,284?") are the ones that decide
 * whether the agent's turn succeeds.
 *
 * What it deliberately does NOT cover:
 *   - Text painted over by a `pointer-events: none` layer. That layer does not
 *     intercept the click, so hit testing calls it clean, and it IS clean for
 *     routing — but the agent cannot read what is under it. `check integrity`
 *     measures painted-over text; this gate measures where clicks land.
 *   - Whether the action had an effect. That is the other half of the loop and
 *     `vlmkit inspect explore` already measures it (pixel delta + DOM mutations
 *     per action, with the dead-action verdict).
 *   - Controls discovered only from wired listeners. `scan handlers` patches
 *     `addEventListener` to find those; this gate reads roles and `[onclick]`.
 *
 * Usage:
 *   vlmkit check grounding <html-or-url>
 *   vlmkit check grounding <url> --resolution 1024x768 --json
 *   vlmkit check grounding <url> --mark marked.png
 */
import { resolve } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { STABLE_SELECTOR_JS } from "@mizchi/vlmkit-core/stable-selector.ts";
import { withAuthState } from "@mizchi/vlmkit-core/auth-state.ts";
import { describeRedirect } from "@mizchi/vlmkit-core/navigation-redirect.ts";
import { navigatePage, navigationOptions } from "@mizchi/vlmkit-core/page-load.ts";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { retuneNote, tierIssues } from "@mizchi/vlmkit-core/plugin/rule-prose.ts";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { UsageError } from "@mizchi/vlmkit-core/cli-error.ts";
import { SCREEN_STATE_JS, type ScreenState, diffScreens, formatScreenChange } from "./grounding-change.ts";
import { isUrlSource, sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { drawText, fitText, measureText, textHeight } from "@mizchi/vlmkit-core/bitmap-font.ts";

import {
  analyzeGroundingSamples,
  COLLECT_GROUNDING_SCRIPT,
  distinctLabels,
  resolveAgentFrame,
  type AgentFrame,
  type Box,
  type GroundingAction,
  type GroundingProbe,
  type GroundingScanInput,
  type GroundingScanOptions,
  type GroundingScanReport,
  type GroundingTarget,
  type GroundingTargetSample,
} from "./grounding-measurement.ts";
export * from "./grounding-measurement.ts";

export async function runGroundingScan(options: GroundingScanOptions): Promise<GroundingScanReport> {
  const viewport = options.viewport ?? { width: 1280, height: 720 };
  return await withBrowser(async (browser) => {
    const page = await browser.newPage(withAuthState({ viewport }, options.storageState));
    if (options.html !== undefined) {
      await page.setContent(options.html, navigationOptions(options));
    } else {
      const url = sourceToUrl(options.source);
      await navigatePage(page, url, options);
    }
    // Before the actions: a click that follows a link is the caller's doing, not a
    // redirect of the source.
    const redirectNote = isUrlSource(options.source) ? describeRedirect(options.source, page.url()) : null;
    const loadedAt = page.url();
    // The screen before the LAST action is read on the way through, so the
    // report can say what that action changed — the replay has both screens,
    // and a map of the second one alone cannot answer "did it work".
    let before: ScreenState | undefined;
    let landed: { hit: string | null; wouldReach: string | null } | undefined;
    if (options.after && options.after.length > 0) {
      const frame = resolveAgentFrame(viewport, options.resolution);
      await replayActions(page, options.after.slice(0, -1), frame);
      before = await readScreenState(page);
      // What the last click will land on, asked of the screen it lands on —
      // the one question "nothing changed" cannot answer by itself: whether
      // the click missed, or reached a control that shows nothing.
      const last = options.after[options.after.length - 1]!;
      if (last.kind === "click") {
        landed = await hitTest(page, {
          x: Math.round(last.at.x / frame.scale),
          y: Math.round(last.at.y / frame.scale),
        });
      }
      await replayActions(page, options.after.slice(-1), frame);
    }
    const collected = (await page.evaluate(COLLECT_GROUNDING_SCRIPT)) as Omit<GroundingScanInput, "source">;
    const report = analyzeGroundingSamples({ source: options.source, ...collected }, options);
    if (options.after && options.after.length > 0) {
      report.after = options.after.map((a) => ({ ...a, at: { ...a.at } }));
      if (page.url() !== loadedAt) report.navigatedTo = page.url();
      if (before) {
        const now = await readScreenState(page, collected.targets);
        const idOf = new Map(report.targets.map((t) => [t.selector, t.id]));
        // Where the pointer was and is, so a change that is only `:hover` can
        // say so: every action leaves the pointer where it acted.
        const frame = resolveAgentFrame(viewport, options.resolution);
        const css = (a: GroundingAction) => ({
          x: Math.round(a.at.x / frame.scale),
          y: Math.round(a.at.y / frame.scale),
        });
        const last = options.after[options.after.length - 1]!;
        const prev = options.after[options.after.length - 2];
        report.changed = diffScreens(before, now, last, (sel) => idOf.get(sel), {
          ...(prev ? { before: css(prev) } : {}),
          after: css(last),
        });
        if (landed) {
          // Resolved against the screen the click landed on: a row the click
          // removed is still the row it reached.
          const reached =
            before.targets.find((t) => t.selector === landed.hit) ??
            before.targets.find((t) => t.selector === landed.wouldReach);
          const targetId = reached ? idOf.get(reached.selector) : undefined;
          report.changed.landedOn = reached
            ? { selector: reached.selector, label: reached.label, ...(targetId ? { targetId } : {}) }
            : {
                selector: landed.hit ?? "nothing",
                label: "",
                ...(landed.wouldReach ? { wouldReach: landed.wouldReach } : {}),
              };
        }
      }
    }
    if (options.at && options.at.length > 0) {
      report.probes = await probePoints(page, options.at, report);
    }
    if (options.markPath) {
      // The screenshot is taken AFTER the hit testing, from the same page state,
      // so the coordinates drawn on it are the coordinates that were measured.
      const shot = await page.screenshot({ type: "png" });
      await writeMarkedScreenshot(options.markPath, shot, report);
    }
    await page.close();
    if (redirectNote) {
      report.issues.unshift({ kind: "redirected", severity: "suspect", message: redirectNote });
    }
    return report;
  });
}

/**
 * Read one screen for `diffScreens`: the map's own rows (collected afresh when
 * the caller has none), their ARIA states and look, and the painted text.
 */
async function readScreenState(
  page: import("playwright").Page,
  samples?: readonly GroundingTargetSample[],
): Promise<ScreenState> {
  const targets =
    samples ?? ((await page.evaluate(COLLECT_GROUNDING_SCRIPT)) as Omit<GroundingScanInput, "source">).targets;
  const labels = distinctLabels(targets.map((t) => t.visibleText || t.name));
  const selectors = targets.map((t) => t.selector);
  const rest = (await page.evaluate(
    // eslint-disable-next-line no-eval
    ([src, sels]) => (0, eval)(`(${src})`)(sels),
    [SCREEN_STATE_JS, selectors] as const,
  )) as Omit<ScreenState, "targets">;
  return {
    targets: targets.map((t, i) => ({ selector: t.selector, label: labels[i]!, onScreen: t.inFrame, box: t.bbox })),
    ...rest,
  };
}

/** `click (85,123)` / `wheel (85,150) dy 89` — how an action is quoted back. */
export function describeAction(action: GroundingAction): string {
  return `${action.kind} (${action.at.x},${action.at.y})${action.kind === "wheel" ? ` dy ${action.dy}` : ""}`;
}

/**
 * Replay `--after` on the live page: screenshot px -> CSS px, one divide, then
 * the same mouse calls a computer-use harness makes.
 *
 * The settle is a fixed 120ms, not a network or DOM condition, for the same
 * reason the scenario's harness uses one: a scripted page repaints within a
 * frame, a wheel scroll is applied asynchronously, and a fixed wait makes the
 * replay give the same screen every time.
 */
async function replayActions(
  page: import("playwright").Page,
  actions: readonly GroundingAction[],
  frame: AgentFrame,
): Promise<void> {
  for (const action of actions) {
    const { x, y } = action.at;
    if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
      throw new UsageError(
        `--after ${describeAction(action)}: outside the ${frame.width}x${frame.height} frame` +
          " — coordinates are screenshot px, like the map's.",
      );
    }
    const css = { x: Math.round(x / frame.scale), y: Math.round(y / frame.scale) };
    if (action.kind === "click") await page.mouse.click(css.x, css.y);
    else if (action.kind === "move") await page.mouse.move(css.x, css.y);
    else {
      await page.mouse.move(css.x, css.y);
      await page.mouse.wheel(0, Math.round(action.dy / frame.scale));
    }
    await page.waitForTimeout(120);
  }
}

/**
 * What takes a click at a CSS-px point: the element `elementFromPoint` returns,
 * and the nearest element from it up to `<body>` that declares itself
 * interactive. Shared by `--at` and by the report of what the last `--after`
 * click reached.
 */
async function hitTest(
  page: import("playwright").Page,
  cssPoint: { x: number; y: number },
): Promise<{ hit: string | null; wouldReach: string | null }> {
  return (await page.evaluate(
    ([x, y, selectorJs]) => {
      // eslint-disable-next-line no-eval
      const stableSelector = (0, eval)(`(function(){${selectorJs};return stableSelector})()`) as (
        el: Element,
      ) => string;
      const el = document.elementFromPoint(x, y);
      if (!el) return { hit: null, wouldReach: null };
      let node: Element | null = el;
      let wouldReach: string | null = null;
      while (node && node.tagName !== "BODY") {
        const tabindex = node.getAttribute("tabindex");
        if (
          node.getAttribute("role") ||
          node.hasAttribute("onclick") ||
          (tabindex !== null && Number(tabindex) >= 0) ||
          /^(a|area|button|input|select|textarea|summary)$/i.test(node.tagName)
        ) {
          wouldReach = stableSelector(node);
          break;
        }
        node = node.parentElement;
      }
      return { hit: stableSelector(el), wouldReach };
    },
    [cssPoint.x, cssPoint.y, STABLE_SELECTOR_JS] as const,
  )) as { hit: string | null; wouldReach: string | null };
}

/**
 * Answer `--at`: dispatch each point at the live page and say what takes it.
 *
 * The points arrive in SCREENSHOT px, because that is the space the caller has
 * a coordinate in — the map's, the marked PNG's, and its own answer's. One
 * divide by the frame's scale is the whole conversion, and doing it here rather
 * than asking the caller to is the point: a caller that could do the arithmetic
 * reliably would not need the check.
 */
async function probePoints(
  page: import("playwright").Page,
  points: readonly { x: number; y: number }[],
  report: GroundingScanReport,
): Promise<GroundingProbe[]> {
  const { scale, width, height } = report.frame;
  const out: GroundingProbe[] = [];
  for (const point of points) {
    const cssPoint = { x: Math.round(point.x / scale), y: Math.round(point.y / scale) };
    if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
      out.push({ point, cssPoint, hit: null, offFrame: true });
      continue;
    }
    const probed = await hitTest(page, cssPoint);
    const find = (selector: string | null) =>
      selector ? report.targets.find((t) => t.selector === selector) : undefined;
    // A hit on a button's own icon is a hit on the button: `elementFromPoint`
    // returns the innermost element, which is often a child the map does not
    // list. Resolving the enclosing control back to its row is what stops that
    // reading as "not in this map" when the click does exactly what was wanted.
    const row = find(probed.hit) ?? find(probed.wouldReach);
    out.push({
      point,
      cssPoint,
      hit: probed.hit,
      ...(row ? { targetId: row.id } : {}),
      ...(!row && probed.wouldReach ? { wouldReach: probed.wouldReach } : {}),
    });
  }
  return out;
}

/**
 * Set-of-mark overlay: the action map drawn onto the screenshot the agent reads.
 *
 * Numbered boxes rather than raw pixels because that is the one prompt-side
 * change measured to move grounding accuracy on this class of task — the model
 * answers "which mark" instead of "which coordinate", and the coordinate comes
 * back out of the map. Marks are drawn at the SCALED resolution, so a mark's
 * position in the file is the click point in the JSON, byte for byte.
 *
 * The glyphs are this repo's own 5x7 bitmap font (`bitmap-font.ts`), so the
 * output has no fontconfig dependency and is identical on every platform.
 */
export async function writeMarkedScreenshot(
  path: string,
  screenshot: Buffer,
  report: GroundingScanReport,
): Promise<void> {
  const { PNG } = await import("pngjs");
  const src = PNG.sync.read(screenshot);
  const { width, height } = report.frame;
  const dst = new PNG({ width, height });
  // Nearest-neighbour, matching `resizePngBuffer` exactly: a mark drawn over a
  // differently-resampled image would sit a pixel off from where the coordinate
  // in the JSON points.
  const xRatio = src.width / width;
  const yRatio = src.height / height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si =
        (Math.min(Math.floor(y * yRatio), src.height - 1) * src.width +
          Math.min(Math.floor(x * xRatio), src.width - 1)) *
        4;
      const di = (y * width + x) * 4;
      dst.data[di] = src.data[si]!;
      dst.data[di + 1] = src.data[si + 1]!;
      dst.data[di + 2] = src.data[si + 2]!;
      dst.data[di + 3] = 255;
    }
  }
  drawActionMarks({ width, height, data: dst.data }, report.targets);
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(resolve(path), PNG.sync.write(dst));
}

const MARK_CLEAN: readonly [number, number, number] = [0, 132, 255];
const MARK_RISK: readonly [number, number, number] = [220, 38, 38];
const MARK_INK: readonly [number, number, number] = [255, 255, 255];

/** Pure pixel writer, so the overlay is testable without a browser or a PNG file. */
export function drawActionMarks(
  target: { width: number; height: number; data: Uint8Array },
  targets: readonly GroundingTarget[],
): void {
  for (const t of targets) {
    if (!t.inFrame || t.disabled) continue;
    const colour = t.risks.length > 0 ? MARK_RISK : MARK_CLEAN;
    strokeRect(target, t.box, colour);
    const label = t.id.replace(/^t/, "");
    const chipW = measureText(label) + 4;
    const chipH = textHeight() + 4;
    // Inside the top-left corner when the box has room, immediately above it when
    // it does not. A 4x4 target is smaller than its own mark, and a chip drawn
    // inside it hides the very element the reader is being pointed at — which is
    // the case this gate reports most often, since a target that small is already
    // an `imprecise-target`.
    const fits = t.box.width >= chipW && t.box.height >= chipH;
    // Pushed back in when the box starts off the edge: a chip drawn at a negative
    // origin is silently clipped to nothing, losing the mark entirely.
    const chipX = Math.max(0, Math.min(t.box.x, target.width - chipW));
    const chipY = fits
      ? Math.max(0, Math.min(t.box.y, target.height - chipH))
      : Math.max(0, Math.min(t.box.y - chipH, target.height - chipH));
    fillRect(target, { x: chipX, y: chipY, width: chipW, height: chipH }, colour);
    drawText(target, fitText(label, chipW - 4), chipX + 2, chipY + 2, MARK_INK);
  }
}

function fillRect(
  target: { width: number; height: number; data: Uint8Array },
  box: Box,
  rgb: readonly [number, number, number],
): void {
  for (let y = Math.max(0, box.y); y < Math.min(target.height, box.y + box.height); y++) {
    for (let x = Math.max(0, box.x); x < Math.min(target.width, box.x + box.width); x++) {
      const i = (y * target.width + x) * 4;
      target.data[i] = rgb[0];
      target.data[i + 1] = rgb[1];
      target.data[i + 2] = rgb[2];
      target.data[i + 3] = 255;
    }
  }
}

function strokeRect(
  target: { width: number; height: number; data: Uint8Array },
  box: Box,
  rgb: readonly [number, number, number],
): void {
  fillRect(target, { x: box.x, y: box.y, width: box.width, height: 1 }, rgb);
  fillRect(target, { x: box.x, y: box.y + box.height - 1, width: box.width, height: 1 }, rgb);
  fillRect(target, { x: box.x, y: box.y, width: 1, height: box.height }, rgb);
  fillRect(target, { x: box.x + box.width - 1, y: box.y, width: 1, height: box.height }, rgb);
}

export function formatGroundingReport(report: GroundingScanReport, rules?: RuleView): string {
  const lines: string[] = [];
  const { shown, status, note } = tierIssues(report.issues, rules);
  const inFrame = report.targets.filter((t) => t.inFrame && !t.disabled);
  lines.push(`${BOLD}${CYAN}vlmkit check grounding${RESET}`);
  lines.push(`${DIM}source: ${report.source} (${report.frame.viewportWidth}x${report.frame.viewportHeight})${RESET}`);
  lines.push("");
  lines.push(`status: ${status}`);
  lines.push(
    `frame: ${report.frame.width}x${report.frame.height} screenshot px` +
      ` — ${report.frame.resolution}, scale ${report.frame.scale.toFixed(2)}` +
      ` (every coordinate below is in these ${report.frame.width}x${report.frame.height} pixels)`,
  );
  // Which screen this is. A map of the first load read as a map of the screen an
  // agent is looking at after three actions is the v3 failure, so it is stated
  // either way — and the plain case names the flag that measures the other.
  lines.push(
    report.after && report.after.length > 0
      ? `screen: after ${report.after.map(describeAction).join(", then ")}` +
          (report.navigatedTo ? ` (now at ${report.navigatedTo})` : "")
      : `screen: as first loaded — --after "click x,y" measures the screen an action leaves`,
  );
  lines.push(
    `targets: ${inFrame.length} actionable in frame` +
      ` (${report.targets.length - inFrame.length} disabled or out of the frame` +
      (report.capped > 0 ? `, ${report.capped} dropped by the cap` : "") +
      `)`,
  );
  // First after the header: after acting, "did it work" is the question a
  // caller has, and it is the one a map of the new screen cannot answer.
  if (report.changed) {
    lines.push("");
    lines.push(...formatScreenChange(report.changed, describeAction));
  }
  // Out of the frame but in the page, with what to do about it. Listed as its own
  // block rather than dropped: a caller that cannot see these cannot plan the
  // scroll that reveals them, and the round that added it had every agent infer
  // the list's existence from a row clipped at a panel border.
  const offscreen = report.targets.filter((t) => !t.inFrame && !t.disabled && t.clippedBy);
  if (offscreen.length > 0) {
    lines.push("");
    lines.push(`Out of the frame (${offscreen.length}) — scroll, then re-run with the scroll as --after:`);
    const byContainer = new Map<string, typeof offscreen>();
    for (const t of offscreen) {
      const key = t.clippedBy!.selector;
      byContainer.set(key, [...(byContainer.get(key) ?? []), t]);
    }
    for (const [selector, rows] of byContainer) {
      const nearest = rows.map((r) => r.clippedBy!.dy).reduce((a, b) => (Math.abs(a) < Math.abs(b) ? a : b));
      const wheel = rows[0]!.clippedBy!.wheelAt;
      const how = rows[0]!.clippedBy!.scrollable
        ? `scroll it (nearest needs ${nearest}px: --after "wheel ${wheel.x},${wheel.y} ${nearest}")`
        : `it does not scroll — this content cannot be reached by scrolling`;
      lines.push(`  ${selector}: hides ${rows.length} target(s) — ${how}`);
      for (const t of rows.slice(0, 6)) {
        lines.push(`    ${DIM}${t.id} ${t.role} "${t.label}" (dy ${t.clippedBy!.dy}px)${RESET}`);
      }
      if (rows.length > 6) lines.push(`    ${DIM}… ${rows.length - 6} more${RESET}`);
    }
  }
  if (inFrame.length > 0) {
    lines.push("");
    lines.push("Action map (click point in screenshot px):");
    for (const t of inFrame.slice(0, 20)) {
      // The row's risk tags go through the same rule view the issue list does.
      // A tag for a rule the project turned off is the failure the contract's
      // `RuleView` note is about — "the noise I re-tuned away is still in every
      // CI log" — and the map is the half a reader scans first.
      const shownRisks = [...new Set(t.risks)].filter((risk) => rules?.effective(risk) !== "off");
      const risk = shownRisks.length > 0 ? ` ${RED}[${shownRisks.join(",")}]${RESET}` : "";
      const label = t.label ? ` "${t.label}"` : ` ${DIM}(no visible label)${RESET}`;
      // The painted size when something cuts the box: "149x28" on a row showing
      // one pixel of itself is the number v4's smaller model aimed by.
      const size =
        t.visibleBox.width !== t.box.width || t.visibleBox.height !== t.box.height
          ? `${t.visibleBox.width}x${t.visibleBox.height} painted of ${t.box.width}x${t.box.height}`
          : `${t.box.width}x${t.box.height}`;
      lines.push(
        `  ${t.id} ${t.role}${label} @ (${t.point.x},${t.point.y}) ${size} ${DIM}${t.selector}${RESET}${risk}`,
      );
    }
    if (inFrame.length > 20) {
      lines.push(`  ${DIM}… ${inFrame.length - 20} more — --json emits the full map${RESET}`);
    }
  }
  if (report.probes && report.probes.length > 0) {
    lines.push("");
    lines.push("Probes (--at, screenshot px):");
    for (const probe of report.probes) {
      const where = probe.offFrame
        ? `${RED}outside the ${report.frame.width}x${report.frame.height} frame${RESET}`
        : probe.hit
          ? `${probe.hit}${
              probe.targetId
                ? ` ${DIM}(${probe.targetId})${RESET}`
                : probe.wouldReach
                  ? ` ${YELLOW}(not in this map, and the click would set off ${probe.wouldReach})${RESET}`
                  : ` ${DIM}(not in this map; nothing up to <body> declares itself interactive)${RESET}`
            }`
          : `${YELLOW}nothing${RESET}`;
      lines.push(
        `  (${probe.point.x},${probe.point.y}) ${DIM}= css (${probe.cssPoint.x},${probe.cssPoint.y})${RESET} -> ${where}`,
      );
    }
  }
  if (shown.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const entry of shown) {
      const issue = entry.row;
      const icon = entry.tier === "suspect" ? `${RED}x${RESET}` : `${YELLOW}!${RESET}`;
      lines.push(
        `  ${icon} ${issue.targetId ? `${issue.targetId} ` : ""}${issue.kind}: ${issue.message}${retuneNote(entry)}`,
      );
    }
  } else if (note === undefined) {
    lines.push("");
    lines.push(`${GREEN}Every target in the frame is resolvable and routes its own clicks.${RESET}`);
  }
  if (note) {
    lines.push("");
    lines.push(`${DIM}${note}${RESET}`);
  }
  return lines.join("\n");
}

/**
 * CLI entry lives in `../gates/grounding.gate.ts`, driven by the core runner —
 * this module is measurement code, like every other `inspect/` sibling.
 */

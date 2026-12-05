#!/usr/bin/env node
/**
 * A11y focus-order check.
 *
 * Drives `Tab` through the page and records the focused element at
 * each step. Detects two classes of bug:
 *
 *   1. **Visual mismatch** — focus jumps around the page instead of
 *      reading top-to-bottom, left-to-right. Common cause: rearranging
 *      elements with `order:` (flexbox), `grid-area`, or `position`
 *      without setting matching `tabindex`. Keyboard users get
 *      disoriented.
 *
 *   2. **Trap or skipped** — `Tab` lands on the same element twice in
 *      a row (focus trap) or skips an element with `tabindex="-1"`
 *      that should be reachable (e.g., custom button without
 *      `role="button"` + `tabindex="0"`).
 *
 * Pairs well with `vlmkit check a11y touch` (size) and `vlmkit check a11y contrast`
 * (contrast) — those check static rendering, this checks the
 * keyboard journey.
 *
 * Usage:
 *   vlmkit check a11y focus <html-or-url>
 */
import { writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Page } from "playwright";
import { withBrowser } from "@mizchi/vlmkit-core/browser-launch.ts";
import { type PageLoadOptions, navigatePage } from "@mizchi/vlmkit-core/page-load.ts";
import { sourceToUrl } from "@mizchi/vlmkit-core/page-open.ts";
import { DIM, RESET, GREEN, RED, YELLOW, BOLD, CYAN } from "@mizchi/vlmkit-core/terminal-colors.ts";
import type { RuleView } from "@mizchi/vlmkit-core/plugin/contract.ts";
import { applyRuleTiers, hiddenByRuleNote } from "@mizchi/vlmkit-core/plugin/rule-tier.ts";
import {
  analyzeFocusOrderSteps as analyzeSteps,
  collectFocusSteps,
  focusFindingSeverity,
  A11Y_FOCUS_ORDER_SAMPLE_SCRIPT,
  FOCUS_ORDER_MAX_STEPS,
  FOCUS_ORDER_STATIC_STYLES,
  FOCUS_ORDER_VIEWPORT,
  type FocusStep,
  type FocusOrderEvidence,
  type FocusOrderFinding,
  type FocusOrderSample,
} from "./a11y-focus-order-measurement.ts";

import { classifyFocusOrderStep } from "./markup-core-a11y-focus-order.ts";
import { playwrightKeyboardDriver } from "./inspect/keyboard-driver.ts";

export { A11Y_FOCUS_ORDER_SAMPLE_SCRIPT } from "./a11y-focus-order-measurement.ts";
export type { FocusStep, FocusOrderFinding } from "./a11y-focus-order-measurement.ts";

export interface FocusOrderOptions extends PageLoadOptions {
  /**
   * Suppress the human-readable console block. Set by `--json`: the console
   * output caps its list at five rows, so mixing it into stdout ahead of the
   * JSON left `--json` unparseable — while the truncation notice pointed the
   * reader at exactly that stream. Shipped broken in 0.9.0-dev; caught by
   * running the built CLI rather than the run function.
   */
  quiet?: boolean;
  source: string;
  outputDir: string;
  reportPath?: string;
  viewport?: { width: number; height: number };
  /** Maximum Tab presses (avoids infinite focus loops). Default 64. */
  maxSteps?: number;
}

export interface FocusOrderReport extends FocusOrderEvidence {
  screenshot: string;
  reportPath: string;
}

/** Walk focus on an already-navigated page, leaving it at the last stop. */
export async function collectFocusStepsOnPage(page: Page, maxSteps = FOCUS_ORDER_MAX_STEPS): Promise<FocusStep[]> {
  return collectFocusSteps(
    {
      ...playwrightKeyboardDriver(page),
      sampleFocus: () => page.evaluate<FocusOrderSample | null>(A11Y_FOCUS_ORDER_SAMPLE_SCRIPT),
    },
    maxSteps,
  );
}

export function analyzeFocusOrderSteps(steps: FocusStep[]): FocusOrderFinding[] {
  return analyzeSteps(steps, classifyFocusOrderStep);
}

export async function runFocusOrder(options: FocusOrderOptions): Promise<FocusOrderReport> {
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const viewport = options.viewport ?? FOCUS_ORDER_VIEWPORT;
  const maxSteps = options.maxSteps ?? FOCUS_ORDER_MAX_STEPS;
  const steps: FocusStep[] = [];
  // `withBrowser`, so a throw anywhere in the sweep below still closes the
  // browser. The `screenshotPath` comes out of the callback rather than an outer
  // `let`, because TypeScript's definite-assignment analysis does not follow an
  // assignment made in a closure.
  const screenshotPath = await withBrowser(async (browser) => {
    const page = await browser.newPage({ viewport });
    // Always navigate — a file gets a `file://` URL, not `setContent`.
    //
    // This gate classifies each focus step by the element's x/y, so an external
    // stylesheet that never loads does not merely degrade the result, it inverts it:
    // with no CSS every element sits in DOM order at the left margin, and the
    // reverse/skip-row classifications have nothing to detect. Measured on a fixture
    // whose layout lives only in `layout.css` (buttons at x=700 / x=20 / x=360, DOM
    // order a,b,c — a textbook `reverse-left`): `setContent` reported **0 findings,
    // exit 0**, and the identical layout with the CSS inlined reported the
    // `reverse` finding and exit 1. An accessibility gate calling a real WCAG
    // violation clean is the worst failure available to it.
    //
    // Same mechanism `page-open.ts` documents for `check a11y contrast` (a 1.92:1
    // contrast failure read as 0 failures), and the same conversion
    // `stress media`'s `loadPage` already made.
    await navigatePage(page, sourceToUrl(options.source), options);
    await page.addStyleTag({
      content: FOCUS_ORDER_STATIC_STYLES,
    });
    const shot = join(outputDir, "page.png");
    await page.screenshot({ path: shot, fullPage: false });

    // Start from the document and Tab until focus cycles or `maxSteps`. This used to be a second
    // copy of `collectFocusStepsOnPage` with the cycle test that function had already outgrown —
    // path alone — so a page whose first stop shares its path with a later one (eight `button`s in
    // eight `p`s) stopped after ONE step and reported a clean order for a page it never walked.
    steps.push(...(await collectFocusStepsOnPage(page, maxSteps)));
    await page.close();
    return shot;
  });

  // Detect findings via the shared MoonBit-backed classifier.
  const findings: FocusOrderFinding[] = analyzeFocusOrderSteps(steps);

  const reportPath = options.reportPath ?? join(outputDir, "report.md");
  const md = renderReport({
    source: options.source,
    viewport,
    screenshot: screenshotPath,
    steps,
    findings,
  });
  await writeFile(reportPath, md);

  return {
    source: options.source,
    viewport,
    screenshot: screenshotPath,
    steps,
    findings,
    reportPath,
  };
}

/**
 * Terminal summary, extracted from the `!options.quiet` block inside the
 * measurement function. A gate's `run` must not print: the core runner owns
 * output, and `--json` is its decision to make, not the measurement's.
 */
export function formatFocusOrderReport(report: FocusOrderReport, rules?: RuleView): string {
  const lines: string[] = [];
  lines.push(`  ${BOLD}${CYAN}vlmkit check a11y focus${RESET}`);
  lines.push(`  ${DIM}source: ${report.source}${RESET}`);
  lines.push(`  ${DIM}captured ${report.steps.length} focus step(s)${RESET}`);
  // Three rules with different declared severities, so the per-row lookup is the finding's
  // own `kind` — which IS the rule id here — and `skip-row` stays a warn unless re-tuned.
  const { shown, hiddenByRule } = applyRuleTiers(
    report.findings,
    (f) => ({ rule: f.kind, emitted: focusFindingSeverity(f) }),
    rules,
  );
  const worst = shown.some((s) => s.tier === "suspect")
    ? "suspect"
    : shown.some((s) => s.tier === "warn")
      ? "warn"
      : shown.length > 0
        ? "info"
        : "none";
  const icon =
    shown.length === 0
      ? `${GREEN}✓${RESET}`
      : worst === "suspect"
        ? `${RED}✗${RESET}`
        : worst === "warn"
          ? `${YELLOW}!${RESET}`
          : `${DIM}i${RESET}`;
  lines.push(`  ${icon} ${shown.length} finding(s)`);
  const note = hiddenByRuleNote(hiddenByRule);
  if (note) lines.push(`    ${DIM}${note}${RESET}`);
  // The policy, stated when it could have applied. A pinned element's `y` is a screen position and
  // an in-flow element's is a document position, so a jump between them says nothing about reading
  // order — but a reader seeing `0 finding(s)` deserves to know a rule was declined, not just that
  // none fired. Measured on Bootstrap's dashboard example: a `position: fixed` theme switcher
  // tabbed first produced `[reverse] Focus moved up by 662px`, the same shape as a skip link.
  const pinnedSteps = report.steps.filter((step) => step.pinned).length;
  if (pinnedSteps > 0) {
    lines.push(
      `    ${DIM}${pinnedSteps} focusable element(s) are viewport-pinned (fixed / sticky);` +
        ` jumps into or out of them are not read as order defects${RESET}`,
    );
  }
  const CONSOLE_ROWS = 5;
  for (const { row: f, tier } of shown.slice(0, CONSOLE_ROWS)) {
    const retuned = tier === (f.kind === "skip-row" ? "warn" : "suspect") ? "" : ` (re-tuned to ${tier})`;
    lines.push(`    ${DIM}[${f.kind}]${retuned} ${f.message}${RESET}`);
  }
  // See a11y-contrast: an undisclosed cut makes a partial list look complete.
  if (shown.length > CONSOLE_ROWS) {
    lines.push(`    ${DIM}… ${shown.length - CONSOLE_ROWS} more (see the report, or --json for all)${RESET}`);
  }
  lines.push(`  ${DIM}report: ${report.reportPath}${RESET}`);
  return lines.join("\n");
}

function renderReport(r: Omit<FocusOrderReport, "reportPath">): string {
  const lines: string[] = [];
  lines.push("# A11y focus-order report");
  lines.push("");
  lines.push(`Source: \`${r.source}\` at ${r.viewport.width}×${r.viewport.height}`);
  lines.push("");
  lines.push(`Captured **${r.steps.length}** focus step(s) by pressing \`Tab\` until focus cycled or step limit hit.`);
  lines.push("");
  lines.push("## Focus sequence");
  lines.push("");
  lines.push("| # | Element | Text | Position (x,y) | tabindex |");
  lines.push("|---|---|---|---|---|");
  for (const s of r.steps) {
    const idx = s.tabindexAttr === null ? "—" : `\`${s.tabindexAttr}\``;
    lines.push(
      `| ${s.tabIndex} | \`${s.path}\` | \`${s.text}\` | ${s.bbox.x.toFixed(0)}, ${s.bbox.y.toFixed(0)} | ${idx} |`,
    );
  }
  lines.push("");

  if (r.findings.length === 0) {
    lines.push("## ✓ No focus-order issues detected");
    lines.push("");
    lines.push(
      "Focus order matches visual order (top-to-bottom, left-to-right within rows). " +
        "No focus traps or large unexplained jumps.",
    );
  } else {
    lines.push(`## ${r.findings.length} finding(s)`);
    lines.push("");
    for (const f of r.findings) {
      const from = r.steps[f.fromIndex];
      const to = r.steps[f.toIndex];
      lines.push(`- **${f.kind}** (step ${f.fromIndex} → ${f.toIndex}): ${f.message}`);
      if (from && to) {
        lines.push(`  - from: \`${from.path}\` at (${from.bbox.x.toFixed(0)}, ${from.bbox.y.toFixed(0)})`);
        lines.push(`  - to:   \`${to.path}\` at (${to.bbox.x.toFixed(0)}, ${to.bbox.y.toFixed(0)})`);
      }
    }
    lines.push("");
    lines.push("## Suggested next step");
    lines.push("");
    lines.push("1. Open the page and step through with `Tab` manually to confirm the report.");
    lines.push(
      "2. For `reverse` findings: check if the divergent element has an explicit " +
        "`tabindex` that overrides DOM order. If so, either remove the `tabindex` or " +
        "reorder the DOM.",
    );
    lines.push(
      "3. For `trap` findings: a custom widget likely captured focus and didn't " +
        "release. Check `onkeydown` handlers or roving-`tabindex` patterns.",
    );
    lines.push(
      "4. For `skip-row` findings: large vertical jumps are sometimes intentional " +
        "(skipping a paragraph between two buttons). Verify the skipped region has no " +
        "intended focusable elements.",
    );
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * CLI entry removed: this module is measurement code now, not a command.
 * `check a11y focus` is declared in `./gates/a11y.gate.ts` and driven by the core runner
 * (`@mizchi/vlmkit-core/plugin/runner.ts`), which owns argument parsing,
 * `--json`, `--advisory`, the run ledger and the exit code.
 */
